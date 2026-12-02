"""Tests for the authenticated private WebGL scene endpoints."""

from __future__ import annotations

import asyncio
import json
from dataclasses import replace
from http import HTTPStatus
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from google.protobuf.message import DecodeError
from homeassistant.config_entries import ConfigEntryState
from homeassistant.exceptions import Unauthorized

from custom_components.matic_robot.area_views import (
    MaticAreasView,
)
from custom_components.matic_robot.client.models import (
    FloorPlan,
    Room,
)
from custom_components.matic_robot.frontend import DATA_SLAM_SCENE_VIEW
from custom_components.matic_robot.http import (
    CATALOG_API_URL,
    HISTORY_API_URL,
    HISTORY_SCENE_API_URL,
    PRIVATE_NO_STORE_HEADERS,
    SCENE_API_URL,
    history_api_url,
    history_scene_api_url,
    scene_api_url,
)
from custom_components.matic_robot.slam_catalog_view import MaticSlamCatalogView
from custom_components.matic_robot.slam_decoded_map import SlamMapIdentity
from custom_components.matic_robot.slam_scene import MaticSlamSceneView
from custom_components.matic_robot.slam_view_data import (
    map_session_key,
    pose_projection,
)
from custom_components.matic_robot.workspace_socket import WorkspaceSocket
from tests.scene_view_fixtures import (
    _browser_session_key,
    _entry,
    _floor_plan,
    _hass,
    _json_request,
    _request,
    _runtime,
    _scene_metadata,
    _set_map_mission,
)


def test_map_session_key_tracks_floor_partition_not_stream_token() -> None:
    runtime = _runtime()
    original = map_session_key(runtime)
    identity = runtime.slam_map.mission_identity
    assert original is not None
    assert identity is not None

    runtime.slam_map.mission_identity = SlamMapIdentity(
        "replacement-stream-token",
        identity.mission_id,
    )
    assert map_session_key(runtime) == original

    floor_plan = runtime.session.floor.value
    assert floor_plan is not None
    runtime.session.floor.value = replace(
        floor_plan,
        partition_id_wire=b"replacement-partition",
    )
    assert map_session_key(runtime) != original

    runtime.session.floor.value = replace(
        floor_plan,
        mission_id=floor_plan.mission_id + 1,
    )
    assert map_session_key(runtime) is None


async def test_scene_view_serves_and_etag_caches_compact_private_payload() -> None:
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    view = MaticSlamSceneView()

    response = await view.get(_request(hass), "entry")

    assert response.status == HTTPStatus.OK
    assert response.content_type == "application/vnd.matic.slam-manifest"
    assert response.body.startswith(b"MATICMF\x00")
    assert response.headers["Cache-Control"] == "private, no-store, max-age=0"
    assert response.headers["Pragma"] == "no-cache"
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    etag = response.headers["ETag"]

    cached = await view.get(_request(hass, etag=etag), "entry")

    assert cached.status == HTTPStatus.NOT_MODIFIED
    assert cached.headers["ETag"] == etag
    assert cached.headers["Cache-Control"] == PRIVATE_NO_STORE_HEADERS["Cache-Control"]
    hass.async_add_executor_job.assert_awaited_once()

    runtime.slam_map.revision = 8
    refreshed = await view.get(_request(hass), "entry")
    assert refreshed.status == HTTPStatus.OK
    assert hass.async_add_executor_job.await_count == 2


async def test_scene_withholds_floor_overlays_until_mission_identity_matches() -> None:
    runtime = _runtime()
    runtime.session.floor.value = replace(runtime.session.floor.value, mission_id=2)
    hass = _hass(_entry(runtime))

    response = await MaticSlamSceneView().get(_request(hass), "entry")
    pose = pose_projection("entry", runtime)
    areas_get = await MaticAreasView().get(_request(hass), "entry")
    areas_post = await MaticAreasView().post(
        _json_request(
            hass,
            "POST",
            {
                "name": "Synthetic area",
                "circles": [{"x": 0.1, "y": 0.1, "radius": 0.1}],
                "cleaning_mode": "vacuum",
                "coverage_setting": "standard",
            },
        ),
        "entry",
    )

    assert response.status == HTTPStatus.OK
    assert response.headers["X-Matic-Floor-Coherent"] == "0"
    assert _scene_metadata(response.body)["rooms"] == []
    assert pose["position"] is None
    assert pose["map_floor_coherent"] is False
    assert areas_get.status == HTTPStatus.CONFLICT
    assert areas_post.status == HTTPStatus.CONFLICT
    runtime.cleaning_plans.catalog.async_save_area.assert_not_awaited()


@pytest.mark.parametrize("first_change", ["floor", "slam"])
async def test_scene_generation_covers_both_multi_floor_transition_orders(
    first_change: str,
) -> None:
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    scene_view = MaticSlamSceneView()
    catalog_view = MaticSlamCatalogView(scene_view)

    initial = json.loads((await catalog_view.get(_request(hass))).body)["entries"][0]
    assert initial["map_revision"] == 7
    assert isinstance(initial["map_scene_epoch"], str)
    assert initial["map_floor_coherent"] is True

    if first_change == "floor":
        runtime.session.floor.value = replace(runtime.session.floor.value, mission_id=2)
    else:
        _set_map_mission(runtime, 2, 8)
    transition = json.loads((await catalog_view.get(_request(hass))).body)["entries"][0]
    assert transition["map_revision"] > initial["map_revision"]
    assert transition["map_floor_coherent"] is False

    if first_change == "floor":
        _set_map_mission(runtime, 2, 8)
    else:
        runtime.session.floor.value = replace(runtime.session.floor.value, mission_id=2)
    settled = json.loads((await catalog_view.get(_request(hass))).body)["entries"][0]
    assert settled["map_revision"] > transition["map_revision"]
    assert settled["map_scene_epoch"] == initial["map_scene_epoch"]
    assert settled["map_floor_coherent"] is True

    response = await scene_view.get(_request(hass), "entry")
    assert response.headers["X-Matic-Floor-Coherent"] == "1"
    assert len(_scene_metadata(response.body)["rooms"]) == 1


async def test_scene_publishes_captured_snapshot_during_same_mission_churn() -> None:
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    view = MaticSlamSceneView()

    async def mutate_during_encode(target):
        encoded = target()
        runtime.slam_map.revision = 8
        return encoded

    hass.async_add_executor_job.side_effect = mutate_during_encode

    response = await view.get(_request(hass), "entry")

    assert response.status == HTTPStatus.OK
    assert hass.async_add_executor_job.await_count == 1
    assert view._cache["entry"].key == (
        7,
        runtime.slam_map.mission_identity,
        runtime.session.floor.value,
    )
    assert response.headers["X-Matic-Revision"] == "7"
    assert view.current_revision("entry", runtime) == 8


async def test_scene_retries_when_floor_changes_during_encoding() -> None:
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    view = MaticSlamSceneView()
    calls = 0

    async def mutate_during_first_encode(target):
        nonlocal calls
        encoded = target()
        calls += 1
        if calls == 1:
            runtime.session.floor.value = replace(_floor_plan(), mission_id=2)
        return encoded

    hass.async_add_executor_job.side_effect = mutate_during_first_encode

    response = await view.get(_request(hass), "entry")

    assert response.status == HTTPStatus.OK
    assert calls == 2
    assert view._cache["entry"].key == (
        runtime.slam_map.revision,
        runtime.slam_map.mission_identity,
        runtime.session.floor.value,
    )


async def test_scene_fails_closed_during_continuous_floor_updates() -> None:
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    view = MaticSlamSceneView()

    async def mutate_every_encode(target):
        encoded = target()
        runtime.session.floor.value = replace(
            runtime.session.floor.value,
            mission_id=runtime.session.floor.value.mission_id + 1,
        )
        return encoded

    hass.async_add_executor_job.side_effect = mutate_every_encode

    first = await view.get(_request(hass), "entry")
    second = await view.get(_request(hass), "entry")

    assert first.status == HTTPStatus.CONFLICT
    assert second.status == HTTPStatus.CONFLICT
    assert hass.async_add_executor_job.await_count == 4
    assert view._cache == {}
    assert runtime.session.floor.value.mission_id == 5


async def test_scene_revision_advances_when_room_metadata_changes() -> None:
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    view = MaticSlamSceneView()
    first = await view.get(_request(hass), "entry")
    original = runtime.session.floor.value
    runtime.session.floor.value = FloorPlan(
        original.mission_id,
        original.partition_protocol_id,
        original.partition_id_wire,
        (
            Room(
                "room-1",
                "Pantry",
                "protocol-1",
                b"room",
                original.rooms[0].boundary,
            ),
        ),
    )

    second = await view.get(_request(hass), "entry")

    assert first.headers["X-Matic-Revision"] == "7"
    assert second.headers["X-Matic-Revision"] == "8"
    assert first.body != second.body
    assert runtime.slam_map.revision == 7


async def test_scene_retries_a_decode_failure_from_an_obsolete_snapshot() -> None:
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    calls = 0

    async def stale_decode_failure(target):
        nonlocal calls
        calls += 1
        if calls == 1:
            runtime.slam_map.revision += 1
            raise DecodeError
        return target()

    hass.async_add_executor_job.side_effect = stale_decode_failure

    response = await MaticSlamSceneView().get(_request(hass), "entry")

    assert response.status == HTTPStatus.OK
    assert calls == 2


async def test_scene_bounds_retries_for_obsolete_decode_failures() -> None:
    runtime = _runtime()
    hass = _hass(_entry(runtime))

    async def changing_decode_failure(_target):
        runtime.slam_map.revision += 1
        raise DecodeError

    hass.async_add_executor_job.side_effect = changing_decode_failure

    response = await MaticSlamSceneView().get(_request(hass), "entry")

    assert response.status == HTTPStatus.CONFLICT
    assert hass.async_add_executor_job.await_count == 2


async def test_scene_view_coalesces_concurrent_encodes_during_revision_churn() -> None:
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    view = MaticSlamSceneView()
    started = asyncio.Event()
    release = asyncio.Event()

    calls = 0

    async def delayed_encode(target):
        nonlocal calls
        started.set()
        await release.wait()
        encoded = target()
        calls += 1
        if calls == 1:
            runtime.slam_map.revision += 1
        return encoded

    hass.async_add_executor_job.side_effect = delayed_encode
    requests = [
        asyncio.create_task(view.get(_request(hass), "entry")) for _index in range(24)
    ]
    await started.wait()
    await asyncio.sleep(0)
    release.set()

    responses = await asyncio.gather(*requests)

    assert [response.status for response in responses] == [HTTPStatus.OK] * 24
    assert hass.async_add_executor_job.await_count == 1
    assert {response.headers["X-Matic-Revision"] for response in responses} == {"7"}
    assert view.current_revision("entry", runtime) == 8


async def test_scene_view_serves_safe_cache_while_new_revision_encodes() -> None:
    """A reopened panel gets the last verified scene while the next one is built."""
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    view = MaticSlamSceneView()
    first = await view.get(_request(hass), "entry")
    assert first.headers["X-Matic-Revision"] == "7"

    started = asyncio.Event()
    release = asyncio.Event()

    async def delayed_encode(target):
        started.set()
        await release.wait()
        return target()

    hass.async_add_executor_job.side_effect = delayed_encode
    runtime.slam_map.revision = 8

    reopened = await view.get(_request(hass, prefer_cached=True), "entry")
    await started.wait()

    assert reopened.status == HTTPStatus.OK
    assert reopened.headers["X-Matic-Revision"] == "7"
    assert view.current_revision("entry", runtime) == 8
    assert view.available_revision("entry", runtime) == 7
    assert "entry" in view._tasks

    task = view._tasks["entry"]
    release.set()
    completed = await task
    await asyncio.sleep(0)

    assert completed is not None
    assert completed.revision == 8
    assert view.current_revision("entry", runtime) == 8
    assert view.available_revision("entry", runtime) == 8
    assert hass.async_add_executor_job.await_count == 2


async def test_scene_build_survives_a_cancelled_http_waiter() -> None:
    """A browser timeout must not discard a large shared scene build."""
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    view = MaticSlamSceneView()
    started = asyncio.Event()
    release = asyncio.Event()

    async def delayed_encode(target):
        started.set()
        await release.wait()
        return target()

    hass.async_add_executor_job.side_effect = delayed_encode
    timed_out = asyncio.create_task(view.get(_request(hass), "entry"))
    await started.wait()

    timed_out.cancel()
    with pytest.raises(asyncio.CancelledError):
        await timed_out

    replacement = asyncio.create_task(view.get(_request(hass), "entry"))
    await asyncio.sleep(0)
    assert hass.async_add_executor_job.await_count == 1
    assert "entry" in view._tasks

    release.set()
    response = await replacement
    await asyncio.sleep(0)

    assert response.status == HTTPStatus.OK
    assert hass.async_add_executor_job.await_count == 1
    assert "entry" in view._cache
    assert view._tasks == {}


async def test_scene_waiter_reuses_cache_if_revision_returns() -> None:
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    view = MaticSlamSceneView()
    assert (await view.get(_request(hass), "entry")).status == HTTPStatus.OK
    runtime.slam_map.revision = 8
    lock = view._locks["entry"]
    await lock.acquire()
    waiting = asyncio.create_task(view.get(_request(hass), "entry"))
    await asyncio.sleep(0)

    runtime.slam_map.revision = 7
    lock.release()
    response = await waiting

    assert response.status == HTTPStatus.OK
    hass.async_add_executor_job.assert_awaited_once()


async def test_scene_view_returns_conflict_until_photo_pages_exist() -> None:
    hass = _hass(_entry(_runtime(entries=())))

    response = await MaticSlamSceneView().get(_request(hass), "entry")

    assert response.status == HTTPStatus.CONFLICT
    assert (
        response.headers["Cache-Control"] == PRIVATE_NO_STORE_HEADERS["Cache-Control"]
    )


async def test_scene_view_withholds_a_cached_scene_until_map_is_live_again() -> None:
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    view = MaticSlamSceneView()

    assert (await view.get(_request(hass), "entry")).status == HTTPStatus.OK
    runtime.slam_map.live_session_verified = False

    response = await view.get(_request(hass), "entry")

    assert response.status == HTTPStatus.NOT_FOUND
    assert not view._cache
    assert not view._versions
    assert hass.async_add_executor_job.await_count == 1


async def test_scene_view_rechecks_live_session_after_waiting_for_the_encode_lock() -> (
    None
):
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    view = MaticSlamSceneView()
    lock = asyncio.Lock()
    view._locks["entry"] = lock
    await lock.acquire()

    task = asyncio.create_task(view.get(_request(hass), "entry"))
    await asyncio.sleep(0)
    runtime.slam_map.live_session_verified = False
    lock.release()

    response = await task

    assert response.status == HTTPStatus.NOT_FOUND
    assert not view._cache
    hass.async_add_executor_job.assert_not_awaited()


async def test_scene_view_rechecks_runtime_after_waiting_for_the_encode_lock() -> None:
    runtime = _runtime()
    entry = _entry(runtime)
    hass = _hass(entry)
    view = MaticSlamSceneView()
    lock = asyncio.Lock()
    view._locks["entry"] = lock
    await lock.acquire()

    task = asyncio.create_task(view.get(_request(hass), "entry"))
    await asyncio.sleep(0)
    entry.runtime_data = _runtime()
    lock.release()

    response = await task

    assert response.status == HTTPStatus.NOT_FOUND
    assert not view._cache
    hass.async_add_executor_job.assert_not_awaited()


async def test_scene_waiter_returns_cache_published_while_waiting_for_lock() -> None:
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    view = MaticSlamSceneView()
    assert (await view.get(_request(hass), "entry")).status == HTTPStatus.OK
    completed_scene = view._cache.pop("entry")
    lock = view._locks["entry"]
    await lock.acquire()

    task = asyncio.create_task(view.get(_request(hass), "entry"))
    await asyncio.sleep(0)
    view._cache["entry"] = completed_scene
    lock.release()

    response = await task

    assert response.status == HTTPStatus.OK
    hass.async_add_executor_job.assert_awaited_once()


async def test_scene_view_rechecks_live_session_before_returning_waiter_cache() -> None:
    """A cache completed by another waiter cannot outlive map verification."""
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    view = MaticSlamSceneView()

    assert (await view.get(_request(hass), "entry")).status == HTTPStatus.OK
    completed_scene = view._cache.pop("entry")
    lock = view._locks["entry"]
    await lock.acquire()

    task = asyncio.create_task(view.get(_request(hass), "entry"))
    await asyncio.sleep(0)
    # Simulate the lock holder completing an encode while this request waits.
    view._cache["entry"] = completed_scene
    runtime.slam_map.live_session_verified = False
    lock.release()

    response = await task

    assert response.status == HTTPStatus.NOT_FOUND
    assert not view._cache


async def test_scene_view_rechecks_live_session_before_encoding() -> None:
    """A session change after lock acquisition prevents a new scene encode."""
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    view = MaticSlamSceneView()
    original_map = runtime.slam_map

    class _SessionVerificationFlip:
        """Expose a transition between the pre-lock and pre-encode checks."""

        def __init__(self) -> None:
            self.checks = 0

        @property
        def live_session_verified(self) -> bool:
            self.checks += 1
            return self.checks < 3

        def __getattr__(self, name: str):
            return getattr(original_map, name)

    runtime.slam_map = _SessionVerificationFlip()

    response = await view.get(_request(hass), "entry")

    assert response.status == HTTPStatus.NOT_FOUND
    assert runtime.slam_map.checks == 3
    assert not view._cache
    hass.async_add_executor_job.assert_not_awaited()


@pytest.mark.parametrize(
    "entry",
    [
        None,
        _entry(_runtime(), domain="other"),
        _entry(_runtime(), state=ConfigEntryState.NOT_LOADED),
    ],
)
async def test_scene_view_hides_missing_wrong_or_unloaded_entries(entry) -> None:
    hass = _hass(entry)

    response = await MaticSlamSceneView().get(_request(hass), "entry")

    assert response.status == HTTPStatus.NOT_FOUND
    assert (
        response.headers["Cache-Control"] == PRIVATE_NO_STORE_HEADERS["Cache-Control"]
    )


async def test_scene_and_catalog_require_admin_and_loaded_catalog_entries() -> None:
    runtime = _runtime()
    loaded = _entry(runtime)
    unloaded = _entry(
        _runtime(), state=ConfigEntryState.NOT_LOADED, entry_id="unloaded"
    )
    hass = _hass(loaded)
    hass.config_entries.async_entries.return_value = [loaded, unloaded]
    hass.config_entries.async_get_entry.side_effect = {
        "entry": loaded,
        "unloaded": unloaded,
    }.get

    with pytest.raises(Unauthorized):
        await MaticSlamSceneView().get(_request(hass, admin=False), "entry")
    with pytest.raises(Unauthorized):
        await MaticSlamCatalogView().get(_request(hass, admin=False))
    hass.config_entries.async_entries.assert_not_called()

    scene_view = MaticSlamSceneView()
    response = await MaticSlamCatalogView(scene_view).get(_request(hass))

    assert response.status == HTTPStatus.OK
    assert (
        response.headers["Cache-Control"] == PRIVATE_NO_STORE_HEADERS["Cache-Control"]
    )
    payload = json.loads(response.body)
    scene_epoch = payload["entries"][0].pop("map_scene_epoch")
    assert len(scene_epoch) == 32 and set(scene_epoch) <= set("0123456789abcdef")
    assert payload == {
        "entries": [
            {
                "entry_id": loaded.entry_id,
                "scene_url": f"/api/matic_robot/slam_scene/{loaded.entry_id}",
                "history_url": f"/api/matic_robot/slam_history/{loaded.entry_id}",
                "areas_url": f"/api/matic_robot/areas/{loaded.entry_id}",
                "plans_url": f"/api/matic_robot/plans/{loaded.entry_id}",
                "queue_url": f"/api/matic_robot/queue/{loaded.entry_id}",
                "wifi_heatmap_url": f"/api/matic_robot/wifi_heatmap/{loaded.entry_id}",
                "floor_layers_url": f"/api/matic_robot/floor_layers/{loaded.entry_id}",
                "history_count": 0,
                "history_floor_count": 2,
                "map_revision": 7,
                "scene_revision": 7,
                "map_floor_coherent": True,
                "selected_floor_ordinal": 1,
                "map_floor_ordinal": 1,
                "map_session_verified": True,
                "map_session_key": _browser_session_key(runtime),
                "map_block_reason": None,
                "runner_locked": False,
                "stop_settle_pending": False,
                "plan_running": False,
                "native_reconciliation_pending": False,
                "native_session_active": False,
                "map_health": "ready",
                "map_complete": True,
                "map_truncated": False,
                "cached_tiles": 2,
                "structural_tiles": 1,
                "overlapping_tiles": 1,
                "layer_overlap": 0.5,
                "dropped_photo_tiles": 0,
                "dropped_structure_tiles": 0,
                "invalid_tiles": 0,
                "stream_state": "connected",
                "stream_failures": 0,
                "bootstrap_state": "complete",
                "bootstrap_photo_seen": True,
                "bootstrap_structure_seen": True,
                "bootstrap_failures": 0,
            }
        ]
    }

    hass.data = {DATA_SLAM_SCENE_VIEW: scene_view}
    workspace_snapshot = WorkspaceSocket(hass).snapshot(loaded.entry_id)
    rest_entry = json.loads(response.body)["entries"][0]
    snapshot_entry = workspace_snapshot["payload"]["entry"]
    assert snapshot_entry is not None
    assert snapshot_entry == {key: rest_entry[key] for key in snapshot_entry}

    runtime.cleaning_plans.control.lock.return_value.locked.return_value = True
    runtime.cleaning_plans.control.stop_pending.return_value = True
    runtime.cleaning_plans.history.running_run.return_value = SimpleNamespace(
        plan_id="private-plan", plan_name="private-room"
    )
    runtime.cleaning_plans.ledger.pending_native_reconciliation.return_value = {
        "session_id": "private-session"
    }
    runtime.session.state.value.session_active = True
    blocked_response = await MaticSlamCatalogView().get(_request(hass))
    blocked_payload = json.loads(blocked_response.body)
    blocked_entry = blocked_payload["entries"][0]
    assert {
        "runner_locked": blocked_entry["runner_locked"],
        "stop_settle_pending": blocked_entry["stop_settle_pending"],
        "plan_running": blocked_entry["plan_running"],
        "native_reconciliation_pending": blocked_entry["native_reconciliation_pending"],
        "native_session_active": blocked_entry["native_session_active"],
    } == {
        "runner_locked": True,
        "stop_settle_pending": True,
        "plan_running": True,
        "native_reconciliation_pending": True,
        "native_session_active": True,
    }
    assert "private-plan" not in blocked_response.text
    assert "private-room" not in blocked_response.text
    assert "private-session" not in blocked_response.text

    runtime.slam_map.mission_identity = None
    assert map_session_key(runtime) is None
    empty_identity = await MaticSlamCatalogView().get(_request(hass))
    empty_entry = json.loads(empty_identity.body)["entries"][0]
    assert empty_entry["history_count"] == 0
    assert empty_entry["map_floor_coherent"] is False
    assert empty_entry["map_session_key"] is None
    assert empty_entry["map_block_reason"] == "map_session_unverified"
    assert empty_entry["selected_floor_ordinal"] == 1
    assert empty_entry["map_floor_ordinal"] is None

    runtime.session.floor.value = None
    empty_plan = await MaticSlamCatalogView().get(_request(hass))
    empty_plan_entry = json.loads(empty_plan.body)["entries"][0]
    assert empty_plan_entry["selected_floor_ordinal"] is None
    assert empty_plan_entry["map_floor_ordinal"] is None
    assert empty_plan_entry["map_block_reason"] == "floor_plan_unavailable"

    runtime.session.floor.value = _floor_plan()
    runtime.slam_map.health.photo_tiles = 0
    runtime.slam_map.health.structure_tiles = 0
    runtime.slam_map.health.bootstrap_state = "complete"
    empty_bootstrap = await MaticSlamCatalogView().get(_request(hass))
    assert (
        json.loads(empty_bootstrap.body)["entries"][0]["map_block_reason"]
        == "bootstrap_empty"
    )

    runtime.slam_map.health.photo_tiles = 1
    runtime.slam_map.health.structure_tiles = 1
    runtime.slam_map.mission_identity = SlamMapIdentity("synthetic-other", 2)
    runtime.slam_map.live_session_verified = True
    mismatched = await MaticSlamCatalogView().get(_request(hass))
    assert (
        json.loads(mismatched.body)["entries"][0]["map_block_reason"]
        == "floor_plan_mismatch"
    )


def test_scene_view_can_purge_one_entries_private_cache() -> None:
    view = MaticSlamSceneView()
    view._cache["entry"] = SimpleNamespace()
    view._locks["entry"] = MagicMock()
    task = MagicMock()
    view._tasks["entry"] = task

    view.clear_entry("entry")
    view.clear_entry("missing")

    assert view._cache == {}
    assert view._locks == {}
    assert view._tasks == {}
    task.cancel.assert_called_once_with()
    assert view._epochs == {"entry": 1, "missing": 1}


async def test_scene_purge_during_encoding_does_not_retain_private_payload() -> None:
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    view = MaticSlamSceneView()

    async def purge_while_encoding(target):
        view.clear_entry("entry")
        return target()

    hass.async_add_executor_job.side_effect = purge_while_encoding

    response = await view.get(_request(hass), "entry")

    assert response.status == HTTPStatus.NOT_FOUND
    assert view._cache == {}
    assert view._tasks == {}


async def test_scene_purge_rejects_waiters_without_duplicate_encoding() -> None:
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    view = MaticSlamSceneView()
    started = asyncio.Event()
    release = asyncio.Event()

    async def delayed_encode(target):
        started.set()
        await release.wait()
        return target()

    hass.async_add_executor_job.side_effect = delayed_encode
    first = asyncio.create_task(view.get(_request(hass), "entry"))
    await started.wait()
    waiting = asyncio.create_task(view.get(_request(hass), "entry"))
    await asyncio.sleep(0)
    view.clear_entry("entry")
    release.set()

    first_response, waiting_response = await asyncio.gather(first, waiting)

    assert first_response.status == HTTPStatus.NOT_FOUND
    assert waiting_response.status == HTTPStatus.NOT_FOUND
    hass.async_add_executor_job.assert_awaited_once()
    assert view._cache == {}
    assert view._locks == {}
    assert view._tasks == {}


def test_scene_endpoint_paths_are_scoped_to_config_entry() -> None:
    assert CATALOG_API_URL == "/api/matic_robot/slam_entries"
    assert scene_api_url("synthetic") == SCENE_API_URL.replace(
        "{entry_id}", "synthetic"
    )
    assert history_api_url("synthetic") == HISTORY_API_URL.replace(
        "{entry_id}", "synthetic"
    )
    assert history_scene_api_url(
        "synthetic", "snapshot"
    ) == HISTORY_SCENE_API_URL.replace("{entry_id}", "synthetic").replace(
        "{snapshot_id}", "snapshot"
    )
