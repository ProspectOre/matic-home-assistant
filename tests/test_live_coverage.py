"""Live pass geometry and ownership boundaries."""

import asyncio
import json
import struct
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from google.protobuf.internal.encoder import _VarintBytes

from custom_components.matic_robot.client import MaticError
from custom_components.matic_robot.client.coverage_tiles import (
    _position,
    apply_coverage_tile,
)
from custom_components.matic_robot.client.models import HermesCollectionEntry
from custom_components.matic_robot.live_coverage import (
    LiveCoverage,
    _layers,
)
from custom_components.matic_robot.slam_run_history_view import MaticRunHistoryView
from custom_components.matic_robot.stores import Store
from tests.test_run_history_view import _query
from tests.test_slam_scene import _entry, _hass, _runtime


def _field(n, data):
    return bytes([n * 8 + 2]) + _VarintBytes(len(data)) + data


def _page(data, mission=1, *, x=-1):
    frame = b"\x15" + struct.pack("<I", mission)
    index = _VarintBytes(-(x * 2) - 1 if x < 0 else x * 2)
    origin = _VarintBytes(-(x * 64) - 1 if x < 0 else x * 64)
    key = _field(1, b"\x18" + index) + _field(2, frame)
    image = _field(4, b"\x08\x01\x10\x01\x18\x20\x20\x20") + _field(5, _field(1, data))
    return HermesCollectionEntry(
        key, _field(1, image) + _field(4, b"\x20" + origin) + _field(8, frame)
    )


def test_live_cells_are_column_major_and_mode_specific():
    cells = bytearray(1024)
    cells[32:35] = bytes([1, 16, 17])
    page = _page(bytes(cells))
    tiles = {}
    apply_coverage_tile(tiles, _page(bytes(1024), 2), 1)
    apply_coverage_tile(tiles, page, 1)
    result = _layers(tiles, {})
    for i, name in enumerate(("vacuum", "mop", "both")):
        (ring,) = result[name]
        assert min(ring) == pytest.approx((-31 * 0.015, i * 0.015))
    assert _layers(tiles, tiles) == {"vacuum": [], "mop": [], "both": []}
    assert _layers(tiles, {(-1, 0): bytes(cells)}) == {
        "vacuum": [],
        "mop": [],
        "both": [],
    }


def test_invalid_pages_are_not_partial_coverage():
    page = _page(bytes(1024))
    pages = {(-1, 0): bytes(1024)}
    for entry in (
        _page(b""),
        HermesCollectionEntry(page.key, page.value.replace(b"\x20\x3f", b"\x20\x40")),
        HermesCollectionEntry(b"", page.value),
    ):
        with pytest.raises(ValueError):
            apply_coverage_tile(pages, entry, 1)
        assert pages == {(-1, 0): bytes(1024)}
    apply_coverage_tile(pages, HermesCollectionEntry(page.key, b""), 1)
    assert not pages
    for raw in [b"\x08\x02", b"\x18\x80\x80\x20"]:
        with pytest.raises(ValueError):
            _position(raw, 3)
    with pytest.raises(ValueError):
        _layers({(0, 0): bytes(1024), (5000, 0): bytes(1024)}, {})
    with pytest.raises(ValueError):
        _layers({(x, 0): bytes([0, 1]) * 512 for x in range(50)}, {})


@pytest.fixture
def setup_stream(monkeypatch):
    monkeypatch.setattr(
        "custom_components.matic_robot.coverage_stream._BATCH_SECONDS", 0.02
    )
    runtime = _runtime()
    runtime.session.state = Store(SimpleNamespace(session_active=True))
    runtime.session.floor = Store(runtime.session.floor.value)
    listeners = Store(None)
    runtime.slam_map.async_add_listener = listeners.subscribe
    runtime.live_coverage = LiveCoverage()
    entries = asyncio.Queue()
    closed = asyncio.Event()
    reads = []

    async def collect(name):
        reads.append(name)
        try:
            while True:
                yield await entries.get()
        finally:
            closed.set()

    runtime.client = SimpleNamespace(
        connected=True,
        add_connection_listener=listeners.subscribe,
        async_get_cleaning_session_identity=AsyncMock(return_value=b"private-healthy"),
        async_subscribe_collection_entries=collect,
    )
    hass = _hass(_entry(runtime))
    hass.async_add_executor_job = AsyncMock(side_effect=lambda fn, *args: fn(*args))
    return runtime, hass, entries, closed, reads


async def _wait_snapshot(coverage, runtime, ready):
    for _ in range(150):
        snapshot = coverage.snapshot(runtime)
        if ready(snapshot):
            return snapshot
        await asyncio.sleep(0.01)
    pytest.fail("verified coverage did not arrive")


async def test_live_coverage_views_do_not_own_the_subscription(setup_stream):
    runtime, hass, entries, closed, reads = setup_stream
    coverage = runtime.live_coverage
    published = []
    remove = coverage.subscribe(lambda: published.append(coverage.snapshot(runtime)))
    task = asyncio.create_task(coverage.async_collect(hass, runtime))
    try:
        entries.put_nowait(_page(bytes(1024)))
        baseline = await _wait_snapshot(coverage, runtime, bool)
        assert not any(baseline["layers"].values())
        entries.put_nowait(_page(bytes([1]) * 1024))
        swept = await _wait_snapshot(
            coverage, runtime, lambda value: bool(value.get("layers", {}).get("vacuum"))
        )
        entries.put_nowait(_page(bytes([16]) * 1024))
        mixed = await _wait_snapshot(
            coverage, runtime, lambda value: bool(value.get("layers", {}).get("both"))
        )
        assert mixed["layers"]["both"] == swept["layers"]["vacuum"]
        assert published == [baseline, swept, mixed]
        assert reads == ["map_combined_coverage"]
        payload = await MaticRunHistoryView().get(
            _query(hass, "?coverage=live"), "entry"
        )
        assert "no-store" in payload.headers["Cache-Control"]
        assert b"private" not in payload.body
        assert (
            json.loads(payload.body)["map_session_key"] == baseline["map_session_key"]
        )
        runtime.session.state.set(SimpleNamespace(session_active=False))
        assert coverage.snapshot(runtime) == {}
        assert published[-1] == {}
        remove()
        async with asyncio.timeout(2):
            await closed.wait()
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task


@pytest.mark.parametrize("error", [MaticError, TimeoutError])
async def test_stream_diagnostics_classify_initial_identity_failure(
    setup_stream, error
):
    runtime, hass, _entries, _closed, reads = setup_stream
    coverage = runtime.live_coverage
    runtime.client.async_get_cleaning_session_identity.side_effect = error(
        "private details"
    )
    task = asyncio.create_task(coverage.async_collect(hass, runtime))
    try:
        for _ in range(100):
            if coverage.evidence():
                break
            await asyncio.sleep(0.01)
        assert coverage.evidence() == [
            {
                "status": "timed_out" if error is TimeoutError else "robot_read_failed",
                "stage": "verify_start",
            }
        ]
        assert coverage.snapshot(runtime) == {}
        assert not reads
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task


async def test_stream_fences_each_bounded_batch_and_retires_at_eof(monkeypatch):
    from custom_components.matic_robot.coverage_stream import async_track_tiles

    monkeypatch.setattr(
        "custom_components.matic_robot.coverage_stream._BATCH_ENTRIES", 1
    )
    first = bytes(1024)
    next_page = bytes([17]) * 1024
    accepted = []

    async def source():
        yield _page(first)
        yield _page(next_page)

    async def accept(first_seen, pages, maxima, deleted):
        assert first_seen == pages == maxima  # One event per batch.
        assert not deleted
        accepted.append(pages)
        return True

    await async_track_tiles(source(), 1, accept)
    assert accepted == [{(-1, 0): first}, {(-1, 0): next_page}, {}]


async def test_stream_rejects_an_oversized_batch_without_publishing(monkeypatch):
    from custom_components.matic_robot.coverage_stream import async_track_tiles

    monkeypatch.setattr("custom_components.matic_robot.coverage_stream._BATCH_BYTES", 1)

    async def source():
        yield _page(bytes(1024))

    accept = AsyncMock()
    with pytest.raises(ValueError):
        await async_track_tiles(source(), 1, accept)
    accept.assert_not_awaited()


@pytest.mark.parametrize("bad_frame", ["malformed", "tile_limit"])
async def test_collector_hides_invalid_batches(setup_stream, bad_frame):
    runtime, hass, entries, _closed, _reads = setup_stream
    coverage = runtime.live_coverage
    task = asyncio.create_task(coverage.async_collect(hass, runtime))
    try:
        entries.put_nowait(_page(bytes(1024)))
        await _wait_snapshot(coverage, runtime, bool)
        if bad_frame == "tile_limit":
            coverage._baseline = dict.fromkeys(
                ((i, 0) for i in range(4096)), bytes(1024)
            )
        entries.put_nowait(
            _page(b"invalid" if bad_frame == "malformed" else bytes(1024), x=-2)
        )
        async with asyncio.timeout(2):
            for _ in range(100):
                if coverage.evidence()[-1]["status"] == "invalid_tile_frame":
                    break
                await asyncio.sleep(0.01)
            else:
                pytest.fail("invalid stream was not rejected")
        assert coverage.snapshot(runtime) == {}
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task


async def test_quiet_coverage_stream_revalidates_the_run_without_viewers(
    setup_stream, monkeypatch
):
    monkeypatch.setattr(
        "custom_components.matic_robot.live_coverage._QUIET_IDENTITY_CHECK_SECONDS",
        0.06,
    )
    runtime, hass, entries, closed, reads = setup_stream
    coverage = runtime.live_coverage
    identity = runtime.client.async_get_cleaning_session_identity
    task = asyncio.create_task(coverage.async_collect(hass, runtime))
    try:
        entries.put_nowait(_page(bytes(1024)))
        initial = await _wait_snapshot(coverage, runtime, bool)
        before = identity.await_count
        async with asyncio.timeout(2):
            for _ in range(100):
                if identity.await_count > before:
                    break
                await asyncio.sleep(0.01)
            else:
                pytest.fail("quiet stream stopped checking run identity")
        assert coverage.snapshot(runtime) == initial
        assert reads == ["map_combined_coverage"]
        identity.return_value = b"different-native-run"
        async with asyncio.timeout(2):
            await closed.wait()
        assert coverage.snapshot(runtime) == {}
        assert coverage.evidence()[-1] == {"status": "scope_changed"}
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task


@pytest.mark.parametrize("sweep_then_mop", [False, True])
async def test_first_tile_and_its_increase_can_arrive_in_one_batch(
    setup_stream, sweep_then_mop
):
    runtime, hass, entries, _closed, _reads = setup_stream
    coverage = runtime.live_coverage
    # One tile has a verified zero baseline. The other is first observed with
    # positive counters, so its earlier passes must not be credited.
    entries.put_nowait(_page(bytes(1024), x=-1))
    if sweep_then_mop:
        entries.put_nowait(_page(bytes([1]) * 1024, x=-1))
    latest = 16 if sweep_then_mop else 17
    entries.put_nowait(_page(bytes([latest]) * 1024, x=-1))
    entries.put_nowait(_page(bytes([17]) * 1024, x=0))
    task = asyncio.create_task(coverage.async_collect(hass, runtime))
    try:
        snapshot = await _wait_snapshot(coverage, runtime, bool)
        (combined,) = snapshot["layers"]["both"]
        assert max(x for x, _ in combined) == pytest.approx(0)
        assert min(x for x, _ in combined) == pytest.approx(-32 * 0.015)
        assert not snapshot["layers"]["vacuum"] and not snapshot["layers"]["mop"]
        assert coverage.evidence()[-1]["raw_vacuum_cells"] == (
            1024 if sweep_then_mop else 2048
        )
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task


async def test_stream_reseeds_a_removed_tile_within_the_same_batch():
    from custom_components.matic_robot.coverage_stream import async_track_tiles

    initial = _page(bytes(1024))
    later = bytes([16]) * 1024

    async def source():
        yield initial
        yield _page(bytes([1]) * 1024)
        yield _page(bytes([17]) * 1024, mission=2)
        yield HermesCollectionEntry(initial.key, b"")
        yield _page(later)

    accept = AsyncMock(return_value=True)
    await async_track_tiles(source(), 1, accept)
    accept.assert_awaited_once_with(
        {(-1, 0): later}, {(-1, 0): later}, {(-1, 0): later}, {(-1, 0)}
    )


@pytest.mark.parametrize("separate_batches", [False, True])
async def test_deleted_tile_cannot_carry_coverage_into_its_replacement(
    setup_stream, separate_batches
):
    runtime, hass, entries, _closed, _reads = setup_stream
    coverage = runtime.live_coverage
    original = _page(bytes(1024))
    entries.put_nowait(original)
    task = asyncio.create_task(coverage.async_collect(hass, runtime))
    try:
        await _wait_snapshot(coverage, runtime, bool)
        entries.put_nowait(_page(bytes([1]) * 1024))
        await _wait_snapshot(coverage, runtime, lambda r: r["layers"]["vacuum"])
        entries.put_nowait(HermesCollectionEntry(original.key, b""))
        if separate_batches:
            await _wait_snapshot(
                coverage, runtime, lambda r: not any(r["layers"].values())
            )
        before = len(coverage.evidence())
        entries.put_nowait(_page(bytes([16]) * 1024))
        await _wait_snapshot(
            coverage,
            runtime,
            lambda r: (
                len(coverage.evidence()) > before and not any(r["layers"].values())
            ),
        )
        entries.put_nowait(_page(bytes([32]) * 1024))
        result = await _wait_snapshot(coverage, runtime, lambda r: r["layers"]["mop"])
        assert not result["layers"]["vacuum"] and not result["layers"]["both"]
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task


async def test_quiet_coverage_ticks_do_not_open_native_reads_per_batch(
    setup_stream, monkeypatch
):
    runtime, hass, _entries, _closed, _reads = setup_stream
    coverage = runtime.live_coverage
    identity = runtime.client.async_get_cleaning_session_identity
    tick = 40.0
    monkeypatch.setattr(
        "custom_components.matic_robot.live_coverage.monotonic",
        lambda: tick,
    )

    async def staged_batches(source, mission, accept):
        nonlocal tick
        await source.aclose()
        cells = {(0, 0): bytes(1024)}
        assert await accept(cells, cells, cells, set())
        assert identity.await_count == 2
        # Four scheduler ticks already occur before the ownership lease expires.
        for timestamp in (40.25, 40.5, 41.0, 41.5):
            tick = timestamp
            assert await accept({}, {}, {}, set())
        assert identity.await_count == 2

        # New geometry still needs a fresh key, even within the quiet budget.
        cells = {(0, 0): bytes([1]) + bytes(1023)}
        tick = 41.75
        assert await accept(cells, cells, cells, set())
        assert identity.await_count == 3

        # Another run on the same floor with no new tiles is still detected.
        identity.return_value = b"next-private-run"
        tick = 43.74
        assert await accept({}, {}, {}, set())
        assert identity.await_count == 3
        tick = 43.75
        assert not await accept({}, {}, {}, set())
        assert identity.await_count == 4
        assert coverage.snapshot(runtime) == {}

    frame = coverage._current_frame(runtime)
    assert frame is not None
    monkeypatch.setattr(
        "custom_components.matic_robot.live_coverage.async_track_tiles", staged_batches
    )
    await coverage._collect_frame(hass, runtime, frame, lambda: True)
    assert coverage.evidence()[-1] == {"status": "scope_changed"}
