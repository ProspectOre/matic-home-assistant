"""Tests for Matic Map saved history views."""

from __future__ import annotations

import asyncio
import json
from dataclasses import replace
from datetime import UTC, datetime
from http import HTTPStatus
from unittest.mock import AsyncMock, MagicMock

import pytest
from homeassistant.config_entries import ConfigEntryState
from homeassistant.exceptions import Unauthorized

from custom_components.matic_robot.client.models import (
    MappedFloor,
)
from custom_components.matic_robot.http import (
    HISTORY_EXPORT_API_URL,
    HISTORY_IMPORT_API_URL,
    HISTORY_MANAGE_API_URL,
    PRIVATE_NO_STORE_HEADERS,
)
from custom_components.matic_robot.slam_history import HistoryReadCapacityError
from custom_components.matic_robot.slam_history_format import HistoryRequestError
from custom_components.matic_robot.slam_history_view import (
    MaticSlamHistoryExportView,
    MaticSlamHistoryImportView,
    MaticSlamHistoryManageView,
    MaticSlamHistorySceneView,
    MaticSlamHistoryView,
    _history_record_metadata,
)
from custom_components.matic_robot.slam_scene import MaticSlamSceneView
from tests import runtime_fakes
from tests.scene_view_fixtures import (
    _entry,
    _hass,
    _json_request,
    _request,
    _runtime,
)


async def test_history_scene_cancellation_propagates_to_store_read() -> None:
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    mission_token = runtime.slam_map.mission_identity.mission_token
    assert mission_token is not None
    snapshot = runtime_fakes.saved_map(
        snapshot_id="0123456789abcdef01234567",
        mission_token=mission_token,
    )
    runtime.slam_history.catalog.return_value = (snapshot,)
    read_started = asyncio.Event()
    read_cancelled = asyncio.Event()

    async def wait_for_scene(*_args, **_kwargs):
        read_started.set()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            read_cancelled.set()
            raise

    runtime.slam_history.async_scene.side_effect = wait_for_scene
    waiting = asyncio.create_task(
        MaticSlamHistorySceneView().get(_request(hass), "entry", snapshot.snapshot_id)
    )
    try:
        await asyncio.wait_for(read_started.wait(), timeout=1)
        waiting.cancel()
        with pytest.raises(asyncio.CancelledError):
            await waiting
    finally:
        if not waiting.done():
            waiting.cancel()
        try:
            await waiting
        except asyncio.CancelledError:
            pass

    assert read_cancelled.is_set()
    runtime.slam_history.async_scene.assert_awaited_once_with(snapshot.snapshot_id)


async def test_history_scene_capacity_returns_retryable_status() -> None:
    runtime = _runtime()
    snapshot = runtime_fakes.saved_map(
        record_id="a" * 32,
        snapshot_id="b" * 64,
        retention="automatic",
    )
    runtime.slam_history.catalog.return_value = (snapshot,)
    runtime.slam_history.async_scene.side_effect = HistoryReadCapacityError("busy")

    response = await MaticSlamHistorySceneView().get(
        _request(_hass(_entry(runtime))), "entry", snapshot.record_id
    )

    assert response.status == HTTPStatus.SERVICE_UNAVAILABLE
    assert response.headers["Retry-After"] == "1"
    assert (
        response.headers["Cache-Control"] == PRIVATE_NO_STORE_HEADERS["Cache-Control"]
    )
    assert json.loads(response.body) == {"error": "history-read-busy"}


async def test_history_views_list_serve_hide_and_require_admin() -> None:
    runtime = _runtime()
    current_token = runtime.slam_map.mission_identity.mission_token
    snapshot = runtime_fakes.saved_map(
        snapshot_id="0123456789abcdef01234567",
        created_at=datetime(2026, 7, 26, 12, 0, tzinfo=UTC),
        revision=5,
        point_count=1025,
        mission_token=current_token,
    )
    saved_snapshot = runtime_fakes.saved_map(
        snapshot_id="89abcdef0123456701234567",
        created_at=datetime(2026, 7, 25, 12, 0, tzinfo=UTC),
        revision=3,
        point_count=512,
        mission_token="1" * 64,
    )
    archive_snapshot = runtime_fakes.saved_map(
        record_id="a" * 32,
        snapshot_id="c" * 64,
        created_at=datetime(2026, 7, 24, 12, 0, tzinfo=UTC),
        revision=1,
        point_count=256,
        mission_token=None,
        imported=True,
        retention="kept",
        name="Imported kitchen",
        comparison_group=None,
        frame={"diff_eligible": False},
    )
    runtime.slam_history.public_group = MagicMock(
        side_effect=lambda token: {
            current_token: "b" * 64,
            saved_snapshot.mission_token: "a" * 64,
            "2" * 64: "d" * 64,
        }.get(token)
    )
    runtime.session.floor.value = replace(
        runtime.session.floor.value,
        floor_label="Main",
        mapped_floors=(
            MappedFloor(1, "Main", current_token),
            MappedFloor(2, "Workshop", saved_snapshot.mission_token),
            MappedFloor(3, "Annex", "2" * 64),
        ),
    )
    runtime.slam_history.catalog_for_mission.return_value = (snapshot,)
    runtime.slam_history.catalog.return_value = (
        snapshot,
        saved_snapshot,
        archive_snapshot,
    )
    runtime.slam_history.catalogs_by_mission.return_value = (
        (current_token, (snapshot,)),
        (saved_snapshot.mission_token, (saved_snapshot,)),
    )
    scene = (
        await MaticSlamSceneView().get(_request(_hass(_entry(runtime))), "entry")
    ).body
    runtime.slam_history.async_scene.side_effect = lambda snapshot_id, **_kwargs: (
        scene
        if snapshot_id
        in {
            snapshot.snapshot_id,
            saved_snapshot.snapshot_id,
            archive_snapshot.record_id,
        }
        else None
    )
    hass = _hass(_entry(runtime))

    catalog = await MaticSlamHistoryView().get(_request(hass), "entry")
    payload = json.loads(catalog.body)
    assert payload["entry_id"] == "entry"
    assert payload["live_available"] is True
    assert [floor["id"] for floor in payload["floors"]] == [
        "saved-" + "b" * 64,
        "saved-" + "a" * 64,
        "saved-" + "d" * 64,
        "archive",
    ]
    record = payload["snapshots"][0]
    assert record == {
        "id": snapshot.snapshot_id,
        "content_id": snapshot.snapshot_id,
        "created_at": "2026-07-26T12:00:00+00:00",
        "revision": 5,
        "point_count": 1025,
        "scene_url": (
            "/api/matic_robot/slam_history_scene/entry/0123456789abcdef01234567"
        ),
        "name": None,
        "retention": "automatic",
        "deleted_until": None,
        "imported": False,
        "comparison_group": None,
        "frame": None,
    }
    assert payload["floors"][0]["snapshots"] == [record]
    assert payload["floors"][1]["snapshots"][0]["id"] == saved_snapshot.snapshot_id
    assert payload["floors"][2]["snapshots"] == []
    assert payload["floors"][3]["label"] == "Imported maps"
    assert payload["floors"][3]["active"] is False
    assert payload["floors"][3]["read_only"] is True
    assert payload["floors"][3]["live_available"] is False
    assert payload["floors"][3]["snapshots"][0]["id"] == archive_snapshot.record_id
    stable_saved_floor_id = payload["floors"][1]["id"]
    runtime.session.floor.value = replace(
        runtime.session.floor.value,
        mapped_floors=(
            MappedFloor(1, "Main", current_token),
            MappedFloor(2, "Workshop", saved_snapshot.mission_token),
        ),
    )
    after_other_floor_removed = json.loads(
        (await MaticSlamHistoryView().get(_request(hass), "entry")).body
    )
    assert any(
        floor["id"] == stable_saved_floor_id
        and floor["snapshots"][0]["id"] == saved_snapshot.snapshot_id
        for floor in after_other_floor_removed["floors"]
    )
    runtime.session.floor.value = replace(
        runtime.session.floor.value,
        mapped_floors=(
            MappedFloor(1, "Main", current_token),
            MappedFloor(2, "Workshop", saved_snapshot.mission_token),
            MappedFloor(3, "Annex", "2" * 64),
        ),
    )
    response = await MaticSlamHistorySceneView().get(
        _request(hass), "entry", snapshot.snapshot_id
    )
    assert response.status == HTTPStatus.OK
    assert response.body == scene
    assert response.headers["ETag"] == f'"{snapshot.snapshot_id}"'
    saved_response = await MaticSlamHistorySceneView().get(
        _request(hass), "entry", saved_snapshot.snapshot_id
    )
    assert saved_response.status == HTTPStatus.OK
    runtime.slam_history.async_scene.assert_awaited_with(saved_snapshot.snapshot_id)
    archive_response = await MaticSlamHistorySceneView().get(
        _request(hass), "entry", archive_snapshot.record_id
    )
    assert archive_response.status == HTTPStatus.OK
    runtime.slam_history.async_scene.assert_awaited_with(archive_snapshot.record_id)
    runtime.slam_history.async_scene.side_effect = None
    runtime.slam_history.async_scene.return_value = None
    assert (
        await MaticSlamHistorySceneView().get(
            _request(hass), "entry", snapshot.snapshot_id
        )
    ).status == HTTPStatus.NOT_FOUND
    assert (
        await MaticSlamHistorySceneView().get(_request(hass), "entry", "missing")
    ).status == HTTPStatus.NOT_FOUND

    runtime.slam_map.mission_identity = None
    no_active_floor = await MaticSlamHistoryView().get(_request(hass), "entry")
    no_active_payload = json.loads(no_active_floor.body)
    assert no_active_payload["live_available"] is False
    assert no_active_payload["snapshots"] == []
    assert no_active_payload["floors"][0] == {
        "id": "current",
        "active": True,
        "read_only": False,
        "live_available": False,
        "label": None,
        "snapshots": [],
    }
    assert [floor["id"] for floor in no_active_payload["floors"][1:]] == [
        "saved-" + "b" * 64,
        "saved-" + "a" * 64,
        "saved-" + "d" * 64,
        "archive",
    ]

    with pytest.raises(Unauthorized):
        await MaticSlamHistoryView().get(_request(hass, admin=False), "entry")
    with pytest.raises(Unauthorized):
        await MaticSlamHistorySceneView().get(
            _request(hass, admin=False), "entry", snapshot.snapshot_id
        )

    hass.config_entries.async_get_entry.return_value = None
    assert (
        await MaticSlamHistoryView().get(_request(hass), "entry")
    ).status == HTTPStatus.NOT_FOUND
    assert (
        await MaticSlamHistorySceneView().get(
            _request(hass), "entry", snapshot.snapshot_id
        )
    ).status == HTTPStatus.NOT_FOUND


async def test_history_management_views_use_bounded_contracts() -> None:
    runtime = _runtime()
    record = runtime_fakes.saved_map(
        record_id="a" * 32,
        snapshot_id="b" * 64,
        created_at=datetime(2026, 7, 26, 12, 0, tzinfo=UTC),
        revision=3,
        point_count=20,
        mission_token=None,
        name="Saved floor",
        retention="kept",
        deleted_until=None,
        imported=True,
        comparison_group=None,
        frame={"diff_eligible": False},
        compressed=b"compressed",
    )
    runtime.slam_history.generation = 7
    runtime.slam_history.capture_paused = True
    runtime.slam_history.capacity_blocked = False
    runtime.slam_history.usage = MagicMock(
        return_value={"record_count": 1, "compressed_bytes": 100}
    )
    runtime.slam_history.catalog.return_value = (record,)
    runtime.slam_history.async_mutate = AsyncMock(
        return_value={"generation": 8, "request_id": "rename-1"}
    )
    runtime.slam_history.async_export = AsyncMock(
        return_value={"format": "matic-map-archive", "version": 1, "records": []}
    )
    runtime.slam_history.async_import = AsyncMock(
        return_value={
            "generation": 9,
            "request_id": "import-1",
            "record_ids": ["c" * 32],
        }
    )
    hass = _hass(_entry(runtime))

    managed = await MaticSlamHistoryManageView().get(_request(hass), "entry")
    managed_payload = json.loads(managed.body)
    assert managed_payload["generation"] == 7
    assert managed_payload["capture_paused"] is True
    assert managed_payload["usage"] == {"record_count": 1, "compressed_bytes": 100}
    assert managed_payload["records"][0]["id"] == "a" * 32
    assert managed_payload["records"][0]["content_id"] == "b" * 64
    assert managed_payload["records"][0]["compressed_bytes"] == len(b"compressed")
    assert managed_payload["records"][0]["scene_url"].endswith("/" + "a" * 32)
    assert managed.headers["Cache-Control"] == PRIVATE_NO_STORE_HEADERS["Cache-Control"]

    mutation = {
        "action": "rename",
        "record_ids": ["a" * 32],
        "expected_generation": 7,
        "request_id": "rename-1",
        "name": "Renamed floor",
    }
    changed = await MaticSlamHistoryManageView().post(
        _json_request(hass, "POST", mutation, HISTORY_MANAGE_API_URL), "entry"
    )
    assert changed.status == HTTPStatus.OK
    runtime.slam_history.async_mutate.assert_awaited_with(
        "rename",
        ["a" * 32],
        expected_generation=7,
        request_id="rename-1",
        name="Renamed floor",
        allow_kept=False,
    )
    malformed = await MaticSlamHistoryManageView().post(
        _json_request(hass, "POST", {**mutation, "surprise": True}), "entry"
    )
    assert malformed.status == HTTPStatus.BAD_REQUEST

    exported = await MaticSlamHistoryExportView().post(
        _json_request(
            hass,
            "POST",
            {"record_ids": ["a" * 32], "expected_generation": 7},
            HISTORY_EXPORT_API_URL,
        ),
        "entry",
    )
    assert json.loads(exported.body)["format"] == "matic-map-archive"
    runtime.slam_history.async_export.assert_awaited_with(
        ["a" * 32], expected_generation=7
    )

    archive = {"format": "matic-map-archive", "version": 1, "records": []}
    imported = await MaticSlamHistoryImportView().post(
        _json_request(
            hass,
            "POST",
            {
                "archive": archive,
                "expected_generation": 8,
                "request_id": "import-1",
            },
            HISTORY_IMPORT_API_URL,
        ),
        "entry",
    )
    assert json.loads(imported.body)["record_ids"] == ["c" * 32]
    runtime.slam_history.async_import.assert_awaited_with(
        archive, expected_generation=8, request_id="import-1"
    )


@pytest.mark.parametrize("invalidation", ["unload", "runtime", "history"])
async def test_history_scene_read_rechecks_entry_runtime_and_store(
    invalidation,
) -> None:
    runtime = _runtime()
    snapshot = runtime_fakes.saved_map(
        snapshot_id="0123456789abcdef01234567",
        mission_token=runtime.slam_map.mission_identity.mission_token,
    )
    runtime.slam_history.catalog.return_value = (snapshot,)
    entry = _entry(runtime)
    hass = _hass(entry)
    started, release = asyncio.Event(), asyncio.Event()

    async def delayed(*args, **kwargs):
        started.set()
        await release.wait()
        return b"synthetic-private-scene"

    runtime.slam_history.async_scene.side_effect = delayed
    task = asyncio.create_task(
        MaticSlamHistorySceneView().get(_request(hass), "entry", snapshot.snapshot_id)
    )
    await started.wait()
    if invalidation == "unload":
        entry.state = ConfigEntryState.NOT_LOADED
    elif invalidation == "runtime":
        entry.runtime_data = _runtime()
    else:
        runtime.slam_history = _runtime().slam_history
    release.set()
    response = await task
    assert response.status == HTTPStatus.NOT_FOUND
    assert (
        response.headers["Cache-Control"] == PRIVATE_NO_STORE_HEADERS["Cache-Control"]
    )
    assert response.body != b"synthetic-private-scene"


async def test_history_management_and_archive_views_report_bounded_input_errors() -> (
    None
):
    runtime = _runtime()
    runtime.slam_history.async_export = AsyncMock(return_value={})
    runtime.slam_history.async_import = AsyncMock(return_value={})
    hass = _hass(_entry(runtime))

    manage = MaticSlamHistoryManageView()
    valid_mutation = {
        "action": "rename",
        "record_ids": ["a" * 32],
        "expected_generation": 1,
        "request_id": "req",
    }
    malformed_mutation = await manage.post(
        _json_request(
            hass,
            "POST",
            {**valid_mutation, "expected_generation": True},
            HISTORY_MANAGE_API_URL,
        ),
        "entry",
    )
    assert malformed_mutation.status == HTTPStatus.BAD_REQUEST
    assert json.loads(malformed_mutation.body) == {"error": "invalid-history-mutation"}

    export = MaticSlamHistoryExportView()
    malformed_export = await export.post(
        _json_request(
            hass,
            "POST",
            {"record_ids": "not-list", "expected_generation": 1},
            HISTORY_EXPORT_API_URL,
        ),
        "entry",
    )
    assert malformed_export.status == HTTPStatus.BAD_REQUEST
    runtime.slam_history.async_export.side_effect = HistoryRequestError(
        "history-generation-conflict"
    )
    conflict = await export.post(
        _json_request(
            hass,
            "POST",
            {"record_ids": ["a" * 32], "expected_generation": 1},
            HISTORY_EXPORT_API_URL,
        ),
        "entry",
    )
    assert conflict.status == HTTPStatus.CONFLICT

    import_view = MaticSlamHistoryImportView()
    malformed_import = await import_view.post(
        _json_request(
            hass,
            "POST",
            {"archive": [], "expected_generation": 1, "request_id": "req"},
            HISTORY_IMPORT_API_URL,
        ),
        "entry",
    )
    assert malformed_import.status == HTTPStatus.BAD_REQUEST
    runtime.slam_history.async_import.side_effect = HistoryRequestError(
        "history-request-too-large"
    )
    too_large = await import_view.post(
        _json_request(
            hass,
            "POST",
            {
                "archive": {},
                "expected_generation": 1,
                "request_id": "req",
            },
            HISTORY_IMPORT_API_URL,
        ),
        "entry",
    )
    assert too_large.status == HTTPStatus.REQUEST_ENTITY_TOO_LARGE

    hass.config_entries.async_get_entry.return_value = None
    assert (await manage.get(_request(hass), "entry")).status == HTTPStatus.NOT_FOUND
    assert (
        await manage.post(
            _json_request(hass, "POST", valid_mutation, HISTORY_MANAGE_API_URL),
            "entry",
        )
    ).status == HTTPStatus.NOT_FOUND
    assert (
        await export.post(
            _json_request(
                hass,
                "POST",
                {"record_ids": ["a" * 32], "expected_generation": 1},
                HISTORY_EXPORT_API_URL,
            ),
            "entry",
        )
    ).status == HTTPStatus.NOT_FOUND
    assert (
        await import_view.post(
            _json_request(
                hass,
                "POST",
                {"archive": {}, "expected_generation": 1, "request_id": "req"},
                HISTORY_IMPORT_API_URL,
            ),
            "entry",
        )
    ).status == HTTPStatus.NOT_FOUND


def test_history_record_trash_metadata_omits_scene_url() -> None:
    record = runtime_fakes.saved_map(
        record_id="a" * 32,
        snapshot_id="b" * 24,
        created_at=datetime(2026, 7, 26, tzinfo=UTC),
        revision=1,
        point_count=1,
        compressed=b"abc",
        retention="trash",
        deleted_until=datetime(2026, 7, 27, tzinfo=UTC),
        imported=False,
    )
    metadata = _history_record_metadata("entry", record)
    assert metadata["scene_url"] is None
    assert metadata["compressed_bytes"] == 3
