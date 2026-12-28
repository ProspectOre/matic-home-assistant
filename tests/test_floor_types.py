"""Tests for carpet and vent outlines from the robot's semantic map."""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import numpy as np
import pytest
from aiohttp.test_utils import make_mocked_request
from google.protobuf.message import DecodeError
from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers.http import KEY_HASS

from custom_components.matic_robot.client.exceptions import CannotConnectError
from custom_components.matic_robot.client.models import HermesCollectionEntry
from custom_components.matic_robot.client.slam_tiles import (
    SlamSemanticTile,
    decode_slam_semantic_tile,
    mission_token,
)
from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.floor_layers import MaticFloorLayersView
from custom_components.matic_robot.floor_types import (
    MAX_FLOOR_TYPE_POINTS,
    SemanticKind,
    floor_type_layer,
)
from custom_components.matic_robot.slam_decoded_map import SlamMapIdentity

from .test_slam_map import synthetic_semantic_entry

MISSION = mission_token(0x1234ABCD)


def _page(
    cells: np.ndarray,
    *,
    page_x: int = 0,
    page_y: int = 0,
    mission: str = MISSION,
) -> SlamSemanticTile:
    return SlamSemanticTile(page_x, page_y, mission, _wire(cells))


def _wire(cells: np.ndarray) -> bytes:
    """Serialize [y][x] cells the way the robot does, column by column."""
    return cells.astype(np.uint8).T.tobytes()


def _blank() -> np.ndarray:
    return np.full((32, 32), SemanticKind.HARD_FLOOR, dtype=np.uint8)


def _carpet() -> np.ndarray:
    cells = _blank()
    cells[0:8, 0:8] = SemanticKind.CARPET
    return cells


def test_mission_token_matches_a_decoded_page_key() -> None:
    page = decode_slam_semantic_tile(synthetic_semantic_entry())
    assert page.mission_token == MISSION


def test_page_cells_are_read_column_by_column() -> None:
    # Cell x * 32 + y: a carpet run along the first 8 bytes is one column.
    cells = bytearray([SemanticKind.HARD_FLOOR]) * 1024
    cells[0:8] = bytes([SemanticKind.CARPET]) * 8
    cells[32:40] = bytes([SemanticKind.CARPET]) * 8
    layer = floor_type_layer(
        [SlamSemanticTile(0, 0, MISSION, bytes(cells))], mission=MISSION
    )
    (outline,) = layer.layers["carpet"]
    assert {point[0] for point in outline} == {0.0, 0.03}
    assert {point[1] for point in outline} == {0.0, 0.12}


def test_carpet_rectangle_becomes_one_outline_in_map_metres() -> None:
    cells = _blank()
    cells[4:12, 2:10] = SemanticKind.CARPET
    layer = floor_type_layer([_page(cells, page_x=1, page_y=-1)], mission=MISSION)

    assert layer.page_count == 1
    assert not layer.truncated
    assert layer.layers["vent"] == ()
    (outline,) = layer.layers["carpet"]
    xs = {point[0] for point in outline}
    ys = {point[1] for point in outline}
    # Page (1, -1) starts at cell (32, -32); cells are 1.5 cm.
    assert xs == {round((32 + 2) * 0.015, 3), round((32 + 10) * 0.015, 3)}
    assert ys == {round((-32 + 4) * 0.015, 3), round((-32 + 12) * 0.015, 3)}


def test_rug_with_a_hole_keeps_the_hole_as_its_own_outline() -> None:
    cells = _blank()
    cells[0:20, 0:20] = SemanticKind.CARPET
    cells[8:12, 8:12] = SemanticKind.HARD_FLOOR
    layer = floor_type_layer([_page(cells)], mission=MISSION)
    assert len(layer.layers["carpet"]) == 2


def test_vents_are_traced_and_specks_are_dropped() -> None:
    cells = _blank()
    cells[20:24, 20:28] = SemanticKind.VENT
    cells[0, 0] = SemanticKind.CARPET
    layer = floor_type_layer([_page(cells)], mission=MISSION)
    assert layer.layers["carpet"] == ()
    assert len(layer.layers["vent"]) == 1


def test_pages_from_other_floors_are_ignored() -> None:
    cells = np.full((32, 32), SemanticKind.CARPET, dtype=np.uint8)
    other = mission_token(7)
    layer = floor_type_layer(
        [_page(cells, mission=other)], [_page(cells, mission=other)], mission=MISSION
    )
    assert layer.page_count == 0
    assert layer.layers == {"carpet": (), "vent": ()}


def test_override_cells_replace_the_robot_classification() -> None:
    base = _blank()
    base[0:16, 0:16] = SemanticKind.CARPET
    override = np.zeros((32, 32), dtype=np.uint8)
    override[0:16, 0:16] = SemanticKind.HARD_FLOOR
    override[16:32, 16:32] = SemanticKind.CARPET
    added = np.zeros((32, 32), dtype=np.uint8)
    added[0:4, 0:4] = SemanticKind.VENT

    layer = floor_type_layer(
        [_page(base)],
        [_page(override), _page(added, page_x=1)],
        mission=MISSION,
    )

    assert layer.page_count == 2
    (carpet,) = layer.layers["carpet"]
    assert {point[0] for point in carpet} == {0.24, 0.48}
    assert len(layer.layers["vent"]) == 1


def test_outlines_stop_at_the_point_budget_largest_first() -> None:
    cells = _blank()
    cells[0:20, 0:20] = SemanticKind.CARPET
    cells[24:28, 24:28] = SemanticKind.CARPET
    with patch("custom_components.matic_robot.floor_types.MAX_FLOOR_TYPE_POINTS", 5):
        layer = floor_type_layer([_page(cells)], mission=MISSION)
    assert layer.truncated
    assert len(layer.layers["carpet"]) == 1
    assert MAX_FLOOR_TYPE_POINTS > 5


def test_a_class_with_too_many_edges_is_skipped() -> None:
    cells = _blank()
    cells[::4, ::4] = SemanticKind.CARPET
    cells[0:8, 0:8] = SemanticKind.VENT
    with patch("custom_components.matic_robot.floor_types.MAX_FLOOR_TYPE_EDGES", 100):
        layer = floor_type_layer([_page(cells)], mission=MISSION)
    assert layer.truncated
    assert layer.layers["carpet"] == ()
    assert len(layer.layers["vent"]) == 1


def test_page_and_raster_bounds_are_enforced() -> None:
    cells = _blank()
    with (
        patch("custom_components.matic_robot.floor_types.MAX_SLAM_TILES", 1),
        pytest.raises(DecodeError, match="too many"),
    ):
        floor_type_layer([_page(cells), _page(cells, page_x=1)], mission=MISSION)
    with pytest.raises(DecodeError, match="too large"):
        floor_type_layer(
            [_page(cells), _page(cells, page_x=4000, page_y=4000)], mission=MISSION
        )


def _semantic_entry(cells: np.ndarray) -> HermesCollectionEntry:
    entry = synthetic_semantic_entry(page_x=0, page_y=0)
    template = bytes(index % 7 for index in range(32 * 32))
    return HermesCollectionEntry(entry.key, entry.value.replace(template, _wire(cells)))


def _runtime(
    *, mission_id: int | None = 0x1234ABCD, read: AsyncMock | None = None
) -> SimpleNamespace:
    cells = _blank()
    cells[0:8, 0:8] = SemanticKind.CARPET
    pages = (_semantic_entry(cells), HermesCollectionEntry(b"bad", b"bad"))
    identity = None if mission_id is None else SlamMapIdentity(MISSION, mission_id)
    floor = SimpleNamespace(mission_id=mission_id, partition_id_wire=b"partition")
    runtime = SimpleNamespace()
    listeners = set()

    def add_listener(listener):
        listeners.add(listener)
        return lambda: listeners.discard(listener)

    def current_floor_plan(floor_plan):
        current = runtime.slam_map.mission_identity
        return current is not None and floor_plan.mission_id == current.mission_id

    runtime.slam_map = SimpleNamespace(
        mission_identity=identity,
        async_add_listener=add_listener,
        floor_plan_is_current=current_floor_plan,
    )
    runtime.session = SimpleNamespace(
        floor=SimpleNamespace(value=floor, subscribe=add_listener),
        state=SimpleNamespace(
            value=SimpleNamespace(
                operational=SimpleNamespace(cleaning=False, returning=False)
            ),
            subscribe=add_listener,
        ),
        telemetry=SimpleNamespace(value=SimpleNamespace(floor_zones=())),
    )
    runtime.hazards = SimpleNamespace(async_observe=AsyncMock())
    runtime._listeners = listeners
    runtime._floor = floor
    runtime.client = SimpleNamespace(
        async_get_tracked_collection_entries=read
        or AsyncMock(
            side_effect=lambda name, limit, **kwargs: (
                pages if name == "map_semantics" else ()
            )
        )
    )
    return runtime


def _request(runtime, *, state=ConfigEntryState.LOADED):
    entry = SimpleNamespace(
        entry_id="entry", domain=DOMAIN, state=state, runtime_data=runtime
    )
    entry.async_on_unload = lambda remove: None
    entry._state_listeners = []

    def on_state_change(listener):
        entry._state_listeners.append(listener)
        return lambda: entry._state_listeners.remove(listener)

    entry.async_on_state_change = on_state_change
    entry.async_create_background_task = lambda hass, coro, name, eager_start=False: (
        asyncio.create_task(coro, name=name)
    )
    hass = SimpleNamespace(
        config_entries=SimpleNamespace(async_get_entry=MagicMock(return_value=entry)),
        async_create_background_task=lambda coro, name, eager_start=True: (
            asyncio.create_task(coro, name=name)
        ),
        async_add_executor_job=AsyncMock(
            side_effect=lambda target, *args: target(*args)
        ),
    )
    request = make_mocked_request("GET", "/", app={KEY_HASS: hass})
    request["hass_user"] = SimpleNamespace(is_admin=True)
    return request


async def test_view_serves_outlines_and_caches_them_per_floor() -> None:
    runtime = _runtime()
    view = MaticFloorLayersView()

    response = await view.get(_request(runtime), "entry")
    assert response.status == 200
    assert response.headers["Cache-Control"].startswith("private, no-store")
    body = json.loads(response.body)
    assert body["entry_id"] == "entry"
    assert body["page_count"] == 1
    assert body["truncated"] is False
    assert len(body["layers"]["carpet"]) == 1
    assert body["layers"]["vent"] == []

    await view.get(_request(runtime), "entry")
    assert runtime.client.async_get_tracked_collection_entries.await_count == 2

    runtime.slam_map.mission_identity = SlamMapIdentity("other", 7)
    runtime.session.floor.value.mission_id = 7
    body = json.loads((await view.get(_request(runtime), "entry")).body)
    assert body["page_count"] == 0
    assert runtime.client.async_get_tracked_collection_entries.await_count == 4

    with patch(
        "custom_components.matic_robot.floor_layers.monotonic", return_value=1e12
    ):
        await view.get(_request(runtime), "entry")
        await view._refreshes["entry"].task
    assert runtime.client.async_get_tracked_collection_entries.await_count == 6

    view.clear_entry("entry")
    await view.get(_request(runtime), "entry")
    if view._refreshes["entry"].task is not None:
        await view._refreshes["entry"].task
    assert runtime.client.async_get_tracked_collection_entries.await_count == 8


@pytest.mark.parametrize("known_floor", [False, True], ids=["unloaded", "no_floor"])
async def test_view_needs_a_loaded_entry_with_a_known_floor(known_floor) -> None:
    runtime = _runtime(mission_id=None) if known_floor else None
    response = await MaticFloorLayersView().get(_request(runtime), "entry")
    assert response.status == 404


async def test_view_rejects_an_entry_runtime_swap_during_lookup() -> None:
    runtime = _runtime()
    request = _request(runtime)
    hass = request.app[KEY_HASS]
    first = hass.config_entries.async_get_entry.return_value
    replacement = (
        _request(_runtime()).app[KEY_HASS].config_entries.async_get_entry.return_value
    )
    hass.config_entries.async_get_entry.side_effect = (first, replacement)
    assert (await MaticFloorLayersView().get(request, "entry")).status == 409


async def test_view_reports_unavailable_when_the_read_fails() -> None:
    for error in (CannotConnectError("down"), TimeoutError()):
        runtime = _runtime(read=AsyncMock(side_effect=error))
        response = await MaticFloorLayersView().get(_request(runtime), "entry")
        assert response.status == 503


async def test_failed_read_has_a_short_retry_cooldown() -> None:
    runtime = _runtime(
        read=AsyncMock(
            side_effect=[
                CannotConnectError("down"),
                (),
                (_semantic_entry(_carpet()),),
                (_semantic_entry(_carpet()),),
                (),
            ]
        )
    )
    view = MaticFloorLayersView()
    request = _request(runtime)
    with patch("custom_components.matic_robot.floor_layers.monotonic", return_value=0):
        assert (await view.get(request, "entry")).status == 503
        assert (await view.get(request, "entry")).status == 503
        assert runtime.client.async_get_tracked_collection_entries.await_count == 1
    with patch("custom_components.matic_robot.floor_layers.monotonic", return_value=30):
        assert (await view.get(request, "entry")).status == 200
    assert runtime.client.async_get_tracked_collection_entries.await_count == 5
    entry = request.app[KEY_HASS].config_entries.async_get_entry.return_value
    assert (
        view._start_refresh(request.app[KEY_HASS], entry, runtime, "stale-key") is None
    )


async def test_view_discards_a_layer_read_across_a_floor_change() -> None:
    runtime = _runtime()
    view = MaticFloorLayersView()
    request = _request(runtime)
    reads = runtime.client.async_get_tracked_collection_entries.side_effect

    async def change_floor(name, limit, **kwargs):
        runtime.slam_map.mission_identity = SlamMapIdentity("other", 7)
        return reads(name, limit)

    runtime.client.async_get_tracked_collection_entries.side_effect = change_floor
    assert (await view.get(request, "entry")).status == 409

    runtime.slam_map.mission_identity = SlamMapIdentity(MISSION, 0x1234ABCD)
    assert view._cache == {}


async def test_view_rechecks_the_floor_after_waiting_for_the_read() -> None:
    entered = asyncio.Event()
    release = asyncio.Event()
    runtime = _runtime()

    async def read(name, limit, **kwargs):
        entered.set()
        await release.wait()
        return ()

    runtime.client.async_get_tracked_collection_entries = AsyncMock(side_effect=read)
    view = MaticFloorLayersView()
    waiter = asyncio.create_task(view.get(_request(runtime), "entry"))
    await entered.wait()
    runtime.slam_map.mission_identity = SlamMapIdentity("other", 7)
    release.set()
    assert (await waiter).status == 409
    assert view._cache == {}


async def test_view_reads_again_once_a_floor_zone_changed() -> None:
    marked = _blank()
    marked[0:8, 0:8] = SemanticKind.CARPET
    base, override = _semantic_entry(_blank()), _semantic_entry(marked)
    # The robot drops the page of a removed zone, and replays no base page.
    reads = iter(((base,), (override,), (), ()))
    runtime = _runtime(
        read=AsyncMock(side_effect=lambda name, limit, **kwargs: next(reads))
    )
    runtime.session.telemetry.value.floor_zones = ("one", "other")
    view = MaticFloorLayersView()
    body = json.loads((await view.get(_request(runtime), "entry")).body)
    assert len(body["layers"]["carpet"]) == 1

    # The same zones in another order are no change.
    runtime.session.telemetry.value.floor_zones = ("other", "one")
    body = json.loads((await view.get(_request(runtime), "entry")).body)
    assert len(body["layers"]["carpet"]) == 1

    runtime.session.telemetry.value.floor_zones = ("changed",)
    body = json.loads((await view.get(_request(runtime), "entry")).body)
    assert (body["page_count"], body["layers"]["carpet"]) == (1, [])


async def test_view_reads_again_when_a_floor_zone_changed_during_the_read() -> None:
    marked = _blank()
    marked[0:8, 0:8] = SemanticKind.CARPET
    reads = iter(((_semantic_entry(_blank()),), (_semantic_entry(marked),), (), ()))
    runtime = _runtime()

    async def read(name, limit, **kwargs):
        # The zone goes while its page is on the way.
        runtime.session.telemetry.value.floor_zones = ("changed",)
        return next(reads)

    runtime.client.async_get_tracked_collection_entries = AsyncMock(side_effect=read)
    view = MaticFloorLayersView()
    body = json.loads((await view.get(_request(runtime), "entry")).body)
    assert (body["page_count"], body["layers"]["carpet"]) == (1, [])


async def test_view_gives_up_when_floor_zones_change_during_each_read() -> None:
    runtime = _runtime()
    changes = iter(range(100))

    async def read(name, limit, **kwargs):
        runtime.session.telemetry.value.floor_zones = (next(changes),)
        return (_semantic_entry(_blank()),)

    runtime.client.async_get_tracked_collection_entries = AsyncMock(side_effect=read)
    response = await MaticFloorLayersView().get(_request(runtime), "entry")
    assert response.status == 503


async def test_view_keeps_pages_a_later_read_did_not_replay() -> None:
    first = _blank()
    first[0:8, 0:8] = SemanticKind.CARPET
    second = _blank()
    second[0:8, 0:8] = SemanticKind.VENT
    later = HermesCollectionEntry(
        synthetic_semantic_entry(page_x=1, page_y=0).key,
        _semantic_entry(second).value,
    )
    reads = iter(((_semantic_entry(first),), (), (), (), (later,), ()))
    runtime = _runtime(
        read=AsyncMock(side_effect=lambda name, limit, **kwargs: next(reads))
    )
    view = MaticFloorLayersView()

    body = json.loads((await view.get(_request(runtime), "entry")).body)
    assert body["page_count"] == 1
    with patch(
        "custom_components.matic_robot.floor_layers.monotonic", return_value=1e12
    ):
        body = json.loads((await view.get(_request(runtime), "entry")).body)
        await view._refreshes["entry"].task
    # The second read replayed nothing; the first page is kept.
    assert body["page_count"] == 1
    assert len(body["layers"]["carpet"]) == 1
    with patch(
        "custom_components.matic_robot.floor_layers.monotonic", return_value=1e12 + 601
    ):
        body = json.loads((await view.get(_request(runtime), "entry")).body)
        await view._refreshes["entry"].task
        body = json.loads((await view.get(_request(runtime), "entry")).body)
    assert body["page_count"] == 2
    assert len(body["layers"]["vent"]) == 1


async def test_view_retries_an_empty_floor_sooner() -> None:
    runtime = _runtime(read=AsyncMock(return_value=()))
    view = MaticFloorLayersView()
    with patch(
        "custom_components.matic_robot.floor_layers.monotonic", return_value=0.0
    ):
        await view.get(_request(runtime), "entry")
    assert view._cache["entry"].expires_at == 30.0


async def test_view_rejects_too_many_pages() -> None:
    runtime = _runtime()
    with patch("custom_components.matic_robot.floor_layers.MAX_SLAM_TILES", 0):
        response = await MaticFloorLayersView().get(_request(runtime), "entry")
    assert response.status == 503


async def test_concurrent_requests_share_one_read() -> None:
    runtime = _runtime()
    view = MaticFloorLayersView()
    await asyncio.gather(
        view.get(_request(runtime), "entry"), view.get(_request(runtime), "entry")
    )
    assert runtime.client.async_get_tracked_collection_entries.await_count == 2


async def test_warming_waits_for_entry_loaded_and_only_runs_once() -> None:
    runtime = _runtime()
    request = _request(runtime, state=ConfigEntryState.SETUP_IN_PROGRESS)
    hass = request.app[KEY_HASS]
    entry = hass.config_entries.async_get_entry.return_value
    view = MaticFloorLayersView()

    view.async_track_entry(hass, entry)
    assert runtime.client.async_get_tracked_collection_entries.await_count == 0
    entry.state = ConfigEntryState.LOADED
    for listener in entry._state_listeners:
        listener()
    await view._refreshes["entry"].task
    for listener in tuple(runtime._listeners):
        listener()
    assert runtime.client.async_get_tracked_collection_entries.await_count == 2
    assert "entry" in view._cache


async def test_empty_background_warm_confirms_with_a_second_tracked_snapshot() -> None:
    base = _semantic_entry(_blank())
    override_cells = np.zeros((32, 32), dtype=np.uint8)
    override_cells[0:8, 0:8] = SemanticKind.CARPET
    override = _semantic_entry(override_cells)
    runtime = _runtime(read=AsyncMock(side_effect=((base,), (), (), (override,))))
    request = _request(runtime)
    hass = request.app[KEY_HASS]
    entry = hass.config_entries.async_get_entry.return_value
    view = MaticFloorLayersView()

    view._async_selected_map_changed(hass, entry)
    await view._refreshes["entry"].task

    assert runtime.client.async_get_tracked_collection_entries.await_count == 4
    assert view._cache["entry"].layer.page_count == 1
    assert len(view._cache["entry"].layer.layers["carpet"]) == 1


async def test_confirmed_empty_warm_retries_soon_without_repeated_warming() -> None:
    runtime = _runtime(read=AsyncMock(return_value=(_semantic_entry(_blank()),)))
    request = _request(runtime)
    hass = request.app[KEY_HASS]
    entry = hass.config_entries.async_get_entry.return_value
    view = MaticFloorLayersView()
    with patch("custom_components.matic_robot.floor_layers.monotonic", return_value=50):
        view._async_selected_map_changed(hass, entry)
        await view._refreshes["entry"].task

    assert runtime.client.async_get_tracked_collection_entries.await_count == 4
    assert view._cache["entry"].layer.page_count == 1
    assert not any(view._cache["entry"].layer.layers.values())
    assert view._cache["entry"].expires_at == 80
    view._async_selected_map_changed(hass, entry)
    assert runtime.client.async_get_tracked_collection_entries.await_count == 4


async def test_nonempty_warm_and_on_demand_empty_read_use_one_snapshot() -> None:
    runtime = _runtime()
    request = _request(runtime)
    entry = request.app[KEY_HASS].config_entries.async_get_entry.return_value
    view = MaticFloorLayersView()
    view._async_selected_map_changed(request.app[KEY_HASS], entry)
    await view._refreshes["entry"].task
    assert runtime.client.async_get_tracked_collection_entries.await_count == 2

    empty_runtime = _runtime(read=AsyncMock(return_value=(_semantic_entry(_blank()),)))
    empty_view = MaticFloorLayersView()
    empty_request = _request(empty_runtime)
    response = await empty_view.get(empty_request, "entry")
    assert response.status == 200
    assert empty_runtime.client.async_get_tracked_collection_entries.await_count == 2
    empty_entry = empty_request.app[
        KEY_HASS
    ].config_entries.async_get_entry.return_value
    empty_view.async_track_entry(empty_request.app[KEY_HASS], empty_entry)
    assert empty_runtime.client.async_get_tracked_collection_entries.await_count == 2


@pytest.mark.parametrize(("change_after_merge", "expected_reads"), [(1, 2), (2, 4)])
async def test_frame_change_before_publish_discards_confirmation(
    change_after_merge, expected_reads
) -> None:
    runtime = _runtime(
        read=AsyncMock(
            side_effect=lambda name, limit, **kwargs: (
                (_semantic_entry(_blank()),) if name == "map_semantics" else ()
            )
        )
    )
    request = _request(runtime)
    hass = request.app[KEY_HASS]
    entry = hass.config_entries.async_get_entry.return_value
    merge_count = 0

    async def remap_after_merge(target, *args):
        nonlocal merge_count
        merged = target(*args)
        merge_count += 1
        if merge_count == change_after_merge:
            runtime.session.floor.value.partition_id_wire = b"changed-frame"
        return merged

    hass.async_add_executor_job = AsyncMock(side_effect=remap_after_merge)
    view = MaticFloorLayersView()
    view._async_selected_map_changed(hass, entry)
    await view._refreshes["entry"].task

    assert (
        runtime.client.async_get_tracked_collection_entries.await_count
        == expected_reads
    )
    assert view._cache == {}


async def test_stale_requests_share_refresh_and_return_cached_layers() -> None:
    runtime = _runtime()
    view = MaticFloorLayersView()
    request = _request(runtime)
    with patch("custom_components.matic_robot.floor_layers.monotonic", return_value=0):
        await view.get(request, "entry")
    entered = asyncio.Event()
    release = asyncio.Event()
    original_read = runtime.client.async_get_tracked_collection_entries.side_effect

    async def slow_read(name, limit, **kwargs):
        entered.set()
        await release.wait()
        return original_read(name, limit)

    runtime.client.async_get_tracked_collection_entries.side_effect = slow_read
    with patch(
        "custom_components.matic_robot.floor_layers.monotonic", return_value=601
    ):
        first = await view.get(request, "entry")
        await entered.wait()
        second = await view.get(request, "entry")
    assert first.status == second.status == 200
    assert json.loads(first.body)["page_count"] == 1
    assert json.loads(second.body)["page_count"] == 1
    assert runtime.client.async_get_tracked_collection_entries.await_count == 3
    refresh = view._refreshes["entry"].task
    release.set()
    await refresh
    assert view._cache["entry"].layer.page_count == 1


async def test_map_change_cancels_the_http_refresh_as_a_conflict() -> None:
    entered = asyncio.Event()
    runtime = _runtime()

    async def read(name, limit, **kwargs):
        entered.set()
        await asyncio.Event().wait()

    runtime.client.async_get_tracked_collection_entries = AsyncMock(side_effect=read)
    view = MaticFloorLayersView()
    request = _request(runtime)
    hass = request.app[KEY_HASS]
    entry = hass.config_entries.async_get_entry.return_value
    view.async_track_entry(hass, entry)
    waiter = asyncio.create_task(view.get(request, "entry"))
    await asyncio.wait_for(entered.wait(), timeout=1)
    runtime.session.floor.value.partition_id_wire = b"remapped"
    for listener in tuple(runtime._listeners):
        listener()
    assert (await waiter).status == 409
    assert view._cache == {}
    view.clear_entry("entry")


async def test_caller_cancellation_does_not_cancel_shared_refresh() -> None:
    entered = asyncio.Event()
    runtime = _runtime()

    async def read(name, limit, **kwargs):
        entered.set()
        await asyncio.Event().wait()

    runtime.client.async_get_tracked_collection_entries = AsyncMock(side_effect=read)
    view = MaticFloorLayersView()
    request = _request(runtime)
    waiter = asyncio.create_task(view.get(request, "entry"))
    await asyncio.wait_for(entered.wait(), timeout=1)
    refresh = view._refreshes["entry"].task
    waiter.cancel()
    result = (await asyncio.gather(waiter, return_exceptions=True))[0]
    assert isinstance(result, asyncio.CancelledError)
    assert refresh is not None and not refresh.cancelled()
    view.clear_entry("entry")
    await asyncio.gather(refresh, return_exceptions=True)


async def test_refresh_cancellation_on_unload_and_invalid_identity_are_safe() -> None:
    runtime = _runtime()
    request = _request(runtime)
    hass = request.app[KEY_HASS]
    entry = hass.config_entries.async_get_entry.return_value
    view = MaticFloorLayersView()
    view._async_selected_map_changed(hass, entry)
    task = view._refreshes["entry"].task
    runtime.slam_map.mission_identity = None
    await task
    assert runtime.client.async_get_tracked_collection_entries.await_count == 0

    runtime.slam_map.mission_identity = SlamMapIdentity(MISSION, 0x1234ABCD)
    entered = asyncio.Event()

    async def blocked_read(name, limit, **kwargs):
        entered.set()
        await asyncio.Event().wait()

    runtime.client.async_get_tracked_collection_entries = AsyncMock(
        side_effect=blocked_read
    )
    view = MaticFloorLayersView()
    view._async_selected_map_changed(hass, entry)
    task = view._refreshes["entry"].task
    await asyncio.wait_for(entered.wait(), timeout=1)
    view.clear_entry("entry")
    result = (await asyncio.gather(task, return_exceptions=True))[0]
    assert isinstance(result, asyncio.CancelledError)


async def test_unready_same_floor_keeps_the_warmed_cache() -> None:
    runtime = _runtime()
    view = MaticFloorLayersView()
    request = _request(runtime)
    hass = request.app[KEY_HASS]
    entry = hass.config_entries.async_get_entry.return_value
    view._async_selected_map_changed(hass, entry)
    await view._refreshes["entry"].task
    cache = view._cache["entry"]
    runtime.slam_map.floor_plan_is_current = lambda floor_plan: False
    view._async_selected_map_changed(hass, entry)
    assert view._cache["entry"] is cache
    assert view._refreshes["entry"].warm_attempted


async def test_unverified_partition_change_rejects_but_retains_old_cache() -> None:
    runtime = _runtime()
    view = MaticFloorLayersView()
    request = _request(runtime)
    response = await view.get(request, "entry")
    assert response.status == 200
    cache = view._cache["entry"]
    floor_plan_is_current = runtime.slam_map.floor_plan_is_current

    runtime.slam_map.floor_plan_is_current = lambda floor_plan: False
    runtime.session.floor.value.partition_id_wire = b"unverified-partition"
    response = await view.get(request, "entry")
    assert response.status == 409
    assert view._cache["entry"] is cache

    runtime.session.floor.value.partition_id_wire = b"partition"
    runtime.slam_map.floor_plan_is_current = floor_plan_is_current
    view._async_selected_map_changed(
        request.app[KEY_HASS],
        request.app[KEY_HASS].config_entries.async_get_entry.return_value,
    )
    response = await view.get(request, "entry")
    assert response.status == 200
    assert view._cache["entry"] is cache


async def test_remap_away_and_back_cannot_publish_cancelled_refresh() -> None:
    runtime = _runtime()
    request = _request(runtime)
    hass = request.app[KEY_HASS]
    entry = hass.config_entries.async_get_entry.return_value
    view = MaticFloorLayersView()
    entered = asyncio.Event()
    release = asyncio.Event()
    original_read = runtime.client.async_get_tracked_collection_entries.side_effect
    first_call = True

    async def slow_cancel_safe_read(name, limit, **kwargs):
        nonlocal first_call
        if first_call:
            first_call = False
            entered.set()
            try:
                await release.wait()
            except asyncio.CancelledError:
                await release.wait()
            return ()
        return original_read(name, limit)

    runtime.client.async_get_tracked_collection_entries.side_effect = (
        slow_cancel_safe_read
    )
    view._async_selected_map_changed(hass, entry)
    old_task = view._refreshes["entry"].task
    await entered.wait()
    runtime.session.state.value.operational.cleaning = True
    runtime.session.floor.value.partition_id_wire = b"remap-b"
    view._async_selected_map_changed(hass, entry)
    runtime.session.floor.value.partition_id_wire = b"remap-a"
    view._async_selected_map_changed(hass, entry)
    runtime.session.state.value.operational.cleaning = False
    view._async_selected_map_changed(hass, entry)
    new_task = view._refreshes["entry"].task
    await new_task
    assert view._cache["entry"].layer.page_count == 1
    release.set()
    await asyncio.gather(old_task, return_exceptions=True)
    assert view._cache["entry"].layer.page_count == 1


async def test_a_remap_of_the_same_mission_drops_its_old_outlines() -> None:
    reads = iter(((_semantic_entry(_carpet()),), (), (), ()))
    runtime = _runtime(
        read=AsyncMock(side_effect=lambda name, limit, **kwargs: next(reads))
    )
    view = MaticFloorLayersView()
    body = json.loads((await view.get(_request(runtime), "entry")).body)
    assert len(body["layers"]["carpet"]) == 1
    # Same mission, new floor partition: a new map frame, read afresh.
    runtime.session.floor.value = SimpleNamespace(
        mission_id=0x1234ABCD, partition_id_wire=b"remapped"
    )
    body = json.loads((await view.get(_request(runtime), "entry")).body)
    assert runtime.client.async_get_tracked_collection_entries.await_count == 4
    assert body["page_count"] == 0
    assert body["layers"]["carpet"] == []


@pytest.mark.parametrize("recovered", [True, False])
async def test_partial_carpet_snapshot_with_blank_overrides_is_not_complete(
    recovered,
) -> None:
    first = _semantic_entry(_carpet())
    key = synthetic_semantic_entry(page_x=1, page_y=0).key
    blank = HermesCollectionEntry(
        key, _semantic_entry(np.zeros((32, 32), dtype=np.uint8)).value
    )
    vent = _blank()
    vent[0:8, 0:8] = SemanticKind.VENT
    late = HermesCollectionEntry(key, _semantic_entry(vent).value)
    read = AsyncMock(side_effect=[(first,), (blank,), (late,) if recovered else (), ()])
    runtime = _runtime(read=read)
    view = MaticFloorLayersView()
    with patch("custom_components.matic_robot.floor_layers.monotonic", return_value=0):
        body = json.loads((await view.get(_request(runtime), "entry")).body)
    assert read.await_count == 4
    assert all(call.kwargs["idle_timeout"] == 2 for call in read.await_args_list)
    assert len(body["layers"]["carpet"]) == 1
    assert len(body["layers"]["vent"]) == int(recovered)
    assert view._cache["entry"].expires_at == (600 if recovered else 30)
