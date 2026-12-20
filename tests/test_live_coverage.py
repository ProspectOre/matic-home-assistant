"""Live pass geometry and ownership boundaries."""

import asyncio
import json
import struct
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from google.protobuf.internal.encoder import _VarintBytes

from custom_components.matic_robot.client import MaticError
from custom_components.matic_robot.client.coverage_tiles import _position
from custom_components.matic_robot.client.coverage_tiles import (
    decode_coverage_tiles as _tiles,
)
from custom_components.matic_robot.client.models import HermesCollectionEntry
from custom_components.matic_robot.live_coverage import (
    LiveCoverage,
    _layers,
)
from custom_components.matic_robot.slam_run_history_view import MaticRunHistoryView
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
    tiles = _tiles((_page(bytes(1024), 2), page), 1)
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
    for entries in [
        (),
        (_page(b""),),
        (page, HermesCollectionEntry(page.key, b"")),
        (
            HermesCollectionEntry(
                page.key, page.value.replace(b"\x20\x3f", b"\x20\x40")
            ),
        ),
        (HermesCollectionEntry(b"", page.value),),
    ]:
        with pytest.raises(ValueError):
            _tiles(entries, 1)
    for raw in [b"\x08\x02", b"\x18\x80\x80\x20"]:
        with pytest.raises(ValueError):
            _position(raw, 3)
    with pytest.raises(ValueError):
        _layers({(0, 0): bytes(1024), (5000, 0): bytes(1024)}, {})
    with pytest.raises(ValueError):
        _layers({(x, 0): bytes([0, 1]) * 512 for x in range(50)}, {})


async def test_private_coverage_discards_run_and_floor_changes():
    runtime = _runtime()
    runtime.run_trails = None
    runtime.session.state.value = SimpleNamespace(session_active=True)
    runtime.live_coverage = LiveCoverage()
    client = runtime.client = SimpleNamespace(
        async_get_cleaning_session_identity=AsyncMock(return_value=b"private"),
        async_get_tracked_collection_entries=AsyncMock(
            return_value=(_page(bytes(1024)),)
        ),
    )
    hass = _hass(_entry(runtime))
    hass.async_add_executor_job = AsyncMock(side_effect=lambda fn, *args: fn(*args))

    async def read():
        response = await MaticRunHistoryView().get(
            _query(hass, "?coverage=live"), "entry"
        )
        assert "no-store" in response.headers["Cache-Control"]
        assert b"private" not in response.body
        return json.loads(response.body)

    assert not any((await read())["layers"].values())
    client.async_get_tracked_collection_entries.return_value = (
        _page(bytes([1]) * 1024),
    )
    assert (await read())["layers"]["vacuum"]
    # A page missed by the initial response cannot prove new activity.
    runtime.live_coverage._baseline.clear()
    assert not any((await read())["layers"].values())
    assert not any((await read())["layers"].values())
    runtime.live_coverage._baseline = dict.fromkeys(
        ((i, 0) for i in range(4096)), bytes(1024)
    )
    assert await read() == {}
    client.async_get_cleaning_session_identity.return_value = b"second"
    assert not any((await read())["layers"].values())
    client.async_get_cleaning_session_identity.side_effect = [
        b"second",
        b"third",
        None,
        TimeoutError(),
    ]
    assert await read() == {}
    assert await read() == {}
    assert await read() == {}
    client.async_get_cleaning_session_identity.side_effect = MaticError(
        "private details"
    )
    assert await read() == {}
    runtime.session.state.value.session_active = False
    assert await read() == {}
    runtime.session.state.value.session_active = True
    runtime.slam_map.floor_plan_is_current = lambda _: False
    assert await read() == {}
    failures = {row["status"] for row in runtime.live_coverage.evidence()}
    assert {
        "tile_limit",
        "scope_changed",
        "no_active_run",
        "timed_out",
        "robot_read_failed",
        "no_current_frame",
    } <= failures
    assert "private" not in repr(runtime.live_coverage.evidence())


async def test_verified_passes_survive_partial_and_decreasing_coverage_frames():
    runtime = _runtime()
    runtime.session.state.value = SimpleNamespace(session_active=True)
    coverage = LiveCoverage()
    client = runtime.client = SimpleNamespace(
        async_get_cleaning_session_identity=AsyncMock(return_value=b"run-one"),
        async_get_tracked_collection_entries=AsyncMock(),
    )
    hass = _hass(_entry(runtime))
    hass.async_add_executor_job = AsyncMock(side_effect=lambda fn, *args: fn(*args))

    async def read(*pages):
        client.async_get_tracked_collection_entries.return_value = pages
        return await coverage.read(hass, runtime)

    first, second = _page(bytes(1024)), _page(bytes(1024), x=0)
    vacuum = _page(bytes([1]) * 1024)
    mop = _page(bytes([16]) * 1024)
    empty = await read(first, second)
    assert not any(empty["layers"].values())
    swept = await read(vacuum, second)
    assert swept["layers"]["vacuum"]
    assert await read(second) == swept  # The next bounded read omitted a tile.
    assert await read() == {}  # An unverified frame is still not displayed.
    assert await read(first, second) == swept  # Lower counters cannot undo evidence.
    combined = await read(mop, second)
    assert combined["layers"]["both"] == swept["layers"]["vacuum"]
    assert not combined["layers"]["vacuum"] and not combined["layers"]["mop"]
    client.async_get_cleaning_session_identity.return_value = b"run-two"
    assert await read(mop, second) == empty  # Same floor, distinct clean.
    assert await read(_page(b""), second) == {}
    evidence = coverage.evidence()
    assert evidence[-2] == {
        "status": "baseline",
        "decoded_tiles": 2,
        "raw_vacuum_cells": 0,
        "raw_mop_cells": 1024,
        "confirmed_tiles": 0,
        "vacuum_rings": 0,
        "mop_rings": 0,
        "combined_rings": 0,
    }
    assert evidence[-1] == {"status": "invalid_tile_frame"}
    assert {"status": "no_tile_entries"} in evidence
    assert "run-two" not in repr(evidence)
    async_identity = client.async_get_cleaning_session_identity
    async_identity.reset_mock()
    for _ in range(15):
        assert await read() == {}
    assert async_identity.await_count == 15  # No extra reads for diagnostics.
    assert coverage.evidence() == [{"status": "no_tile_entries"}] * 12


@pytest.mark.parametrize(
    "stage", ["verify_start", "read_tiles", "decode_tiles", "verify_end"]
)
@pytest.mark.parametrize("failure", [TimeoutError, MaticError])
async def test_live_coverage_diagnostics_identify_failed_stage(stage, failure):
    runtime = _runtime()
    runtime.session.state.value = SimpleNamespace(session_active=True)
    coverage = LiveCoverage()
    runtime.client = SimpleNamespace(
        async_get_cleaning_session_identity=AsyncMock(return_value=b"private-run"),
        async_get_tracked_collection_entries=AsyncMock(
            return_value=(_page(bytes(1024)),)
        ),
    )
    client = runtime.client
    hass = _hass(_entry(runtime))

    def execute(fn, *args):
        if stage == "decode_tiles":
            raise failure("private details")
        return fn(*args)

    hass.async_add_executor_job = AsyncMock(side_effect=execute)
    if stage == "verify_start":
        client.async_get_cleaning_session_identity.side_effect = failure(
            "private details"
        )
    elif stage == "verify_end":
        client.async_get_cleaning_session_identity.side_effect = [
            b"private-run",
            failure("private details"),
        ]
    elif stage == "read_tiles":
        client.async_get_tracked_collection_entries.side_effect = failure(
            "private details"
        )

    assert await coverage.read(hass, runtime) == {}
    (result,) = coverage.evidence()
    assert result == {
        "status": "timed_out" if failure is TimeoutError else "robot_read_failed",
        "stage": stage,
    }


async def test_overlapping_waiters_never_cancel_or_reuse_unverified_coverage(
    monkeypatch,
):
    runtime = _runtime()
    runtime.session.state.value = SimpleNamespace(session_active=True)
    coverage = LiveCoverage()
    read_started = asyncio.Event()
    finish = asyncio.Event()
    entered = asyncio.Event()
    frame = "initial"
    monkeypatch.setattr(
        "custom_components.matic_robot.live_coverage.map_session_key", lambda _: frame
    )

    async def tiles(*args, **kwargs):
        read_started.set()
        await finish.wait()
        return (_page(bytes(1024)),)

    runtime.client = SimpleNamespace(
        async_get_cleaning_session_identity=AsyncMock(return_value=b"private-run"),
        async_get_tracked_collection_entries=AsyncMock(side_effect=tiles),
    )
    hass = _hass(_entry(runtime))
    hass.async_add_executor_job = AsyncMock(side_effect=lambda fn, *args: fn(*args))

    async def wait_for_coverage():
        entered.set()
        return await coverage.read(hass, runtime)

    async with asyncio.TaskGroup() as group:
        owner = group.create_task(coverage.read(hass, runtime))
        await read_started.wait()
        follower = group.create_task(wait_for_coverage())
        await entered.wait()
        follower.cancel()
        with pytest.raises(asyncio.CancelledError):
            await follower
        assert not owner.done()
        entered.clear()
        still_waiting = group.create_task(wait_for_coverage())
        await entered.wait()
        frame = "changed"
        assert await coverage.read(hass, runtime) == {}
        finish.set()
    assert owner.result() == still_waiting.result() == {}
    assert runtime.client.async_get_tracked_collection_entries.await_count == 1
    assert (await coverage.read(hass, runtime))["layers"] == {
        "vacuum": [],
        "mop": [],
        "both": [],
    }


async def test_a_cancelled_coverage_owner_releases_waiters_without_replaying():
    runtime = _runtime()
    runtime.session.state.value = SimpleNamespace(session_active=True)
    coverage = LiveCoverage()
    read_started = asyncio.Event()
    entered = asyncio.Event()

    async def tiles(*args, **kwargs):
        read_started.set()
        await asyncio.Event().wait()

    runtime.client = SimpleNamespace(
        async_get_cleaning_session_identity=AsyncMock(return_value=b"private-run"),
        async_get_tracked_collection_entries=AsyncMock(side_effect=tiles),
    )

    async def wait_for_coverage():
        entered.set()
        return await coverage.read(None, runtime)

    async with asyncio.TaskGroup() as group:
        owner = group.create_task(coverage.read(None, runtime))
        await read_started.wait()
        follower = group.create_task(wait_for_coverage())
        await entered.wait()
        owner.cancel()
        with pytest.raises(asyncio.CancelledError):
            await owner
    assert follower.result() == {}
    assert runtime.client.async_get_tracked_collection_entries.await_count == 1
