"""Pin the bytes the map views send, so the schema types cannot change the wire.

Each expected body was recorded from release/0.6 before the views were built
through `map_schema`; the order of keys is part of what is pinned.
"""

from __future__ import annotations

import json
from dataclasses import replace
from datetime import UTC, datetime
from hashlib import sha256
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from homeassistant.helpers.json import json_bytes

from custom_components.matic_robot.area_binding import binding_for_area
from custom_components.matic_robot.area_binding_formats import AREA_SCHEMA_VERSION
from custom_components.matic_robot.area_views import (
    MaticAreasView,
    _area_review_floor_token,
)
from custom_components.matic_robot.client.models import (
    CleaningSession,
    CleaningSessionRecord,
    MappedFloor,
    MapZone,
)
from custom_components.matic_robot.client.slam_tiles import (
    decode_slam_structure_tile,
    decode_slam_tile,
)
from custom_components.matic_robot.floor_layers import MaticFloorLayersView
from custom_components.matic_robot.run_history import history_entries
from custom_components.matic_robot.scene_encoding import (
    encode_slam_scene,
)
from custom_components.matic_robot.slam_catalog_view import MaticSlamCatalogView
from custom_components.matic_robot.slam_history import SlamHistoryStore
from custom_components.matic_robot.slam_history_format import SlamHistorySnapshot
from custom_components.matic_robot.slam_history_view import (
    MaticSlamHistoryCurrentView,
    MaticSlamHistoryManageView,
    MaticSlamHistoryView,
)
from custom_components.matic_robot.slam_run_history_view import MaticRunHistoryView
from custom_components.matic_robot.slam_view_data import (
    catalog_entry_projection,
    map_session_key,
)
from tests.test_floor_types import _request as _floor_request
from tests.test_floor_types import _runtime as _floor_runtime
from tests.test_run_history_view import _query
from tests.test_slam_history import _scene
from tests.test_slam_map import synthetic_slam_entry, synthetic_structure_entry
from tests.test_slam_scene import _entry, _hass, _json_request, _request, _runtime


async def test_catalog_bytes() -> None:
    runtime = _runtime()
    blocked = _runtime()
    blocked.session.floor.value = None
    blocked.slam_map.health.bootstrap_state = "partial"
    entries = [_entry(runtime), _entry(blocked, entry_id="other")]
    hass = _hass(entries[0])
    hass.config_entries.async_entries.return_value = entries
    hass.config_entries.async_get_entry.side_effect = {
        entry.entry_id: entry for entry in entries
    }.get

    response = await MaticSlamCatalogView().get(_request(hass))

    projection = json_bytes(catalog_entry_projection("entry", runtime))

    key = runtime_key(runtime)
    assert response.body.replace(key, b"KEY") == json_bytes(CATALOG)
    assert projection.replace(key, b"KEY") == json_bytes(PROJECTION)


async def test_history_bytes() -> None:
    runtime = _runtime()
    current = runtime.slam_map.mission_identity.mission_token
    frame = {
        "format_version": 1,
        "coordinate_version": 1,
        "origin_cells": [-32, 0],
        "meters_per_cell": 0.01,
        "span_cells": [64, 32],
        "coverage": {
            "status": "verified",
            "observed_cells": 12,
            "mask_sha256": "e" * 64,
            "diff_eligible": True,
        },
        "diff_eligible": True,
    }
    snapshot = SlamHistorySnapshot(
        compressed=b"",
        record_id="f" * 32,
        snapshot_id="0123456789abcdef01234567",
        created_at=datetime(2026, 7, 26, 12, 0, tzinfo=UTC),
        revision=5,
        point_count=1025,
        mission_token=current,
        name="Before",
        retention="kept",
        comparison_group="b" * 64,
        frame=frame,
    )
    saved = SlamHistorySnapshot(
        compressed=b"",
        record_id="89abcdef0123456701234567",
        snapshot_id="89abcdef0123456701234567",
        created_at=datetime(2026, 7, 25, 12, 0, tzinfo=UTC),
        revision=3,
        point_count=512,
        mission_token="1" * 64,
    )
    imported = SlamHistorySnapshot(
        compressed=b"",
        record_id="a" * 32,
        snapshot_id="c" * 64,
        created_at=datetime(2026, 7, 24, 12, 0, tzinfo=UTC),
        revision=1,
        point_count=256,
        mission_token=None,
        imported=True,
        retention="kept",
        name="Imported",
        comparison_group=None,
        frame={"diff_eligible": False},
    )
    runtime.slam_history.public_group = MagicMock(
        side_effect={current: "b" * 64, "1" * 64: "a" * 64}.get
    )
    runtime.session.floor.value = replace(
        runtime.session.floor.value,
        floor_label="Main",
        mapped_floors=(
            MappedFloor(1, "Main", current),
            MappedFloor(2, "Upper", "1" * 64),
            MappedFloor(3, "Lower", "2" * 64),
        ),
    )
    runtime.slam_history.catalog_for_mission.return_value = (snapshot,)
    runtime.slam_history.catalog.return_value = (snapshot, saved, imported)
    runtime.slam_history.catalogs_by_mission.return_value = (
        (current, (snapshot,)),
        ("1" * 64, (saved,)),
    )

    response = await MaticSlamHistoryView().get(_request(_hass(_entry(runtime))), "e")

    assert response.body == json_bytes(HISTORY)


async def test_current_capture_returns_committed_metadata(
    monkeypatch,
) -> None:
    runtime = _runtime()
    runtime.slam_map.map_complete = True
    runtime.slam_map.floor_plan_is_current = MagicMock(return_value=True)
    snapshot = SlamHistorySnapshot(
        compressed=b"private-scene-bytes",
        record_id="f" * 32,
        snapshot_id="0123456789abcdef01234567",
        created_at=datetime(2026, 7, 26, 12, 0, tzinfo=UTC),
        revision=5,
        point_count=1025,
        mission_token=runtime.slam_map.mission_identity.mission_token,
        comparison_group="b" * 64,
        frame=None,
    )
    capture = AsyncMock(return_value=(snapshot, True))
    monkeypatch.setattr(
        "custom_components.matic_robot.slam_history_view.async_capture_current_slam_history",
        capture,
    )
    response = await MaticSlamHistoryCurrentView().post(
        _json_request(_hass(_entry(runtime)), "POST", {}), "entry"
    )
    payload = json.loads(response.body)
    assert response.status == 200
    assert payload["created"] is True
    assert payload["snapshot"]["id"] == snapshot.record_id
    assert payload["snapshot"]["created_at"] == snapshot.created_at.isoformat()
    assert payload["snapshot"]["scene_url"].endswith(snapshot.record_id)
    assert "private-scene-bytes" not in response.text
    capture.assert_awaited_once()


@pytest.mark.parametrize(
    ("case", "status"),
    [
        ("unknown-entry", 404),
        ("bad-body", 400),
        ("incomplete", 409),
        ("changed-floor", 409),
        ("stale", 409),
        ("full", 507),
        ("disk-error", 503),
    ],
)
async def test_capture_failure_never_returns_a_comparison_record(
    monkeypatch, case, status
):
    runtime = _runtime()
    runtime.slam_map.map_complete = case != "incomplete"
    runtime.slam_map.floor_plan_is_current = MagicMock(
        return_value=case != "changed-floor"
    )
    runtime.slam_history.capacity_blocked = case == "full"
    capture = AsyncMock(
        return_value=None,
        side_effect=OSError("private path") if case == "disk-error" else None,
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.slam_history_view.async_capture_current_slam_history",
        capture,
    )
    hass = _hass(None if case == "unknown-entry" else _entry(runtime))
    body = {"unknown": True} if case == "bad-body" else {}
    response = await MaticSlamHistoryCurrentView().post(
        _json_request(hass, "POST", body), "entry"
    )
    assert response.status == status
    assert "no-store" in response.headers["Cache-Control"]
    assert "snapshot" not in (response.text or "")
    assert "private path" not in (response.text or "")


async def test_compare_with_now_returns_the_protected_pair_and_its_catalog(
    hass, monkeypatch
):
    runtime = _runtime()
    history = runtime.slam_history = SlamHistoryStore(hass, "compare-readback")
    await history.async_load()
    monkeypatch.setattr(
        "custom_components.matic_robot.slam_history_view.runtime_for_entry",
        lambda *_: runtime,
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.slam_history_format.MAX_HISTORY_ITEMS", 2
    )

    async def capture(source):
        return await MaticSlamHistoryCurrentView().post(
            _json_request(hass, "POST", {"compare_record_id": source}), "entry"
        )

    for page in (1, 2):
        assert await history.async_add(_scene(page_x=page), page, explicit=True)
    selected, oldest_alternative = history.catalog()
    monkeypatch.setattr(
        "custom_components.matic_robot.slam_history_collector._async_history_scene",
        AsyncMock(return_value=_scene(page_x=3)),
    )
    response = await capture(selected.record_id)
    assert response.status == 200
    result = json.loads(response.body)
    assert result["created"] is True
    ids = [row["id"] for row in result["catalog"]["records"]]
    assert ids == [selected.record_id, result["snapshot"]["id"]]
    canonical = await MaticSlamHistoryManageView().get(_request(hass), "entry")
    assert result["catalog"] == json.loads(canonical.body)
    assert (await capture(oldest_alternative.record_id)).status == 404
    for invalid in (None, 123, "?", "z" * 32):
        assert (await capture(invalid)).status == 400
    assert [row.record_id for row in history.catalog()] == ids
    await history.async_shutdown()


def _robot() -> dict[str, object]:
    return {
        "run_history": [
            {
                "run_id": "run-1",
                "plan_id": "plan",
                "plan_name": "Weekday",
                "started_at": "2026-07-26T08:00:00+00:00",
                "ended_at": "2026-07-26T08:30:00+00:00",
                "outcome": "stopped_docked",
                "stop_intent": "after_room",
                "rooms": [
                    {"name": "Hall", "result": "completed"},
                    {"name": "Study", "result": "not_started"},
                ],
                "areas": [{"name": "Rug", "result": "completed"}],
            }
        ],
    }


async def test_run_history_bytes() -> None:
    runtime = _runtime()
    trails = SimpleNamespace(
        references=MagicMock(
            side_effect=lambda key, run_id=None, window=None, native_active=False: (
                [
                    {
                        "id": run_id,
                        "map_session_key": key,
                        "started_at": "2026-07-26T08:00:00+00:00",
                    }
                ]
                if run_id
                else []
            )
        ),
        archived_map_key=MagicMock(return_value=map_session_key(runtime)),
        segments=MagicMock(return_value=[[(0.0, 0.5), (1.25, 0.5, 1785000000)]]),
        headings=MagicMock(return_value=None),
    )
    runtime.run_trails = trails
    session = CleaningSession(
        started_at="2026-07-27T09:00:00+00:00",
        ended_at="2026-07-27T09:20:00+00:00",
        duration_seconds=None,
        rooms=("Hall",),
        room_durations=(),
        completed=False,
        stop_reason="robot_problem",
    )
    native = (CleaningSessionRecord(b"robot", session),)
    runtime.client.async_get_cleaning_session_records = AsyncMock(return_value=native)
    runtime.cleaning_plans.history.run_history = MagicMock(
        side_effect=lambda _serial, records: history_entries(
            _robot(), records, manual=lambda _plan: False
        )
    )
    stub = _hass(_entry(runtime))

    runs = await MaticRunHistoryView().get(_request(stub), "entry")
    trail = await MaticRunHistoryView().get(_query(stub, "?trail=run-1"), "entry")

    assert runs.body.replace(runtime_key(runtime), b"KEY") == json_bytes(RUNS)
    assert trail.body.replace(runtime_key(runtime), b"KEY") == json_bytes(TRAIL)


def runtime_key(runtime: SimpleNamespace) -> bytes:
    key = map_session_key(runtime)
    assert key is not None
    return key.encode()


async def test_areas_bytes() -> None:
    runtime = _runtime()
    circle = {"x": 0.1, "y": 0.1, "radius": 0.2}
    outline = [
        {"x": 0.0, "y": 0.0},
        {"x": 0.2, "y": 0.0},
        {"x": 0.2, "y": 0.2},
    ]
    runtime.cleaning_plans.catalog.areas.return_value = {
        "table": {
            "name": "Table",
            "circles": [circle],
            "outline": outline,
            "cleaning_mode": "mop",
            "coverage_setting": "heavy_duty",
            "map_binding": binding_for_area(runtime.session.floor.value, [circle]),
            "schema_version": AREA_SCHEMA_VERSION,
        },
        "legacy": {"name": "Legacy"},
    }
    runtime.cleaning_plans.catalog.selected_area.return_value = "table"
    no_go = ((0.2, 0.2), (0.6, 0.2), (0.6, 0.6), (0.2, 0.6))
    hole = ((0.3, 0.3), (0.4, 0.3), (0.4, 0.4))
    runtime.session.telemetry.value.zones = (MapZone(1, "no_go", 1, no_go, (hole,)),)

    response = await MaticAreasView().get(_request(_hass(_entry(runtime))), "entry")

    expected = dict(AREAS)
    expected["floor_token"] = _area_review_floor_token(runtime.session.floor.value)
    expected = {
        "scene_url": expected.pop("scene_url"),
        "floor_token": expected.pop("floor_token"),
        **expected,
    }
    assert response.body == json_bytes(expected)


async def test_floor_layers_bytes() -> None:
    response = await MaticFloorLayersView().get(
        _floor_request(_floor_runtime()), "entry"
    )

    assert response.body == json_bytes(FLOOR_LAYERS)


def test_scene_metadata_bytes() -> None:
    runtime = _runtime()
    tile = decode_slam_tile(synthetic_slam_entry(page_x=0, page_y=0, mission_id=1))
    structure = decode_slam_structure_tile(
        synthetic_structure_entry(page_x=0, page_y=0, mission_id=1)
    )
    scene = encode_slam_scene(
        (tile,),
        floor_plan=runtime.session.floor.value,
        structure_tiles=(structure,),
    )
    unavailable = encode_slam_scene((tile,), structure_tiles=())

    assert _metadata(scene) == _compact(SCENE_METADATA)
    assert _metadata(unavailable) == _compact(UNAVAILABLE_SCENE_METADATA)
    assert _metadata(encode_slam_scene((tile,))) == _compact(BARE_SCENE_METADATA)


def _metadata(scene: bytes) -> bytes:
    return scene[24 : 24 + int.from_bytes(scene[12:16], "little")]


def _compact(value: object) -> bytes:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()


SCENES = "/api/matic_robot/slam_history_scene/e/"
MASK = "9f0d3b5338b61646904db537c97eb99ae1123d310d1e175cec2b85c18231bdaf"

CATALOG = {
    "entries": [
        {
            "entry_id": "entry",
            "scene_url": "/api/matic_robot/slam_scene/entry",
            "history_url": "/api/matic_robot/slam_history/entry",
            "areas_url": "/api/matic_robot/areas/entry",
            "plans_url": "/api/matic_robot/plans/entry",
            "queue_url": "/api/matic_robot/queue/entry",
            "wifi_heatmap_url": "/api/matic_robot/wifi_heatmap/entry",
            "floor_layers_url": "/api/matic_robot/floor_layers/entry",
            "history_count": 0,
            "history_floor_count": 2,
            "map_revision": 7,
            "scene_revision": None,
            "map_scene_epoch": None,
            "map_floor_coherent": True,
            "selected_floor_ordinal": 1,
            "map_floor_ordinal": 1,
            "map_session_verified": True,
            "map_session_key": "KEY",
            "map_block_reason": None,
            "runner_locked": False,
            "stop_settle_pending": False,
            "plan_running": False,
            "native_reconciliation_pending": False,
            "native_session_active": False,
            "map_health": "ready",
            "map_complete": True,
            "map_truncated": False,
            "stream_failures": 0,
            "bootstrap_state": "complete",
            "bootstrap_photo_seen": True,
            "bootstrap_structure_seen": True,
            "bootstrap_failures": 0,
            "cached_tiles": 2,
            "structural_tiles": 1,
            "overlapping_tiles": 1,
            "layer_overlap": 0.5,
            "dropped_photo_tiles": 0,
            "dropped_structure_tiles": 0,
            "invalid_tiles": 0,
            "stream_state": "connected",
        },
        {
            "entry_id": "other",
            "scene_url": "/api/matic_robot/slam_scene/other",
            "history_url": "/api/matic_robot/slam_history/other",
            "areas_url": "/api/matic_robot/areas/other",
            "plans_url": "/api/matic_robot/plans/other",
            "queue_url": "/api/matic_robot/queue/other",
            "wifi_heatmap_url": "/api/matic_robot/wifi_heatmap/other",
            "floor_layers_url": "/api/matic_robot/floor_layers/other",
            "history_count": 0,
            "history_floor_count": 1,
            "map_revision": 7,
            "scene_revision": None,
            "map_scene_epoch": None,
            "map_floor_coherent": False,
            "selected_floor_ordinal": None,
            "map_floor_ordinal": None,
            "map_session_verified": True,
            "map_session_key": None,
            "map_block_reason": "floor_plan_unavailable",
            "runner_locked": False,
            "stop_settle_pending": False,
            "plan_running": False,
            "native_reconciliation_pending": False,
            "native_session_active": False,
            "map_health": "ready",
            "map_complete": True,
            "map_truncated": False,
            "stream_failures": 0,
            "bootstrap_state": "partial",
            "bootstrap_photo_seen": True,
            "bootstrap_structure_seen": True,
            "bootstrap_failures": 0,
            "cached_tiles": 2,
            "structural_tiles": 1,
            "overlapping_tiles": 1,
            "layer_overlap": 0.5,
            "dropped_photo_tiles": 0,
            "dropped_structure_tiles": 0,
            "invalid_tiles": 0,
            "stream_state": "connected",
        },
    ]
}

PROJECTION = {
    "entry_id": "entry",
    "scene_url": "/api/matic_robot/slam_scene/entry",
    "history_url": "/api/matic_robot/slam_history/entry",
    "areas_url": "/api/matic_robot/areas/entry",
    "plans_url": "/api/matic_robot/plans/entry",
    "queue_url": "/api/matic_robot/queue/entry",
    "wifi_heatmap_url": "/api/matic_robot/wifi_heatmap/entry",
    "floor_layers_url": "/api/matic_robot/floor_layers/entry",
    "history_count": 0,
    "history_floor_count": 2,
    "map_revision": 7,
    "scene_revision": None,
    "map_scene_epoch": None,
    "map_floor_coherent": True,
    "selected_floor_ordinal": 1,
    "map_floor_ordinal": 1,
    "map_session_verified": True,
    "map_session_key": "KEY",
    "map_block_reason": None,
    "runner_locked": False,
    "stop_settle_pending": False,
    "plan_running": False,
    "native_reconciliation_pending": False,
    "native_session_active": False,
    "map_health": "ready",
    "map_complete": True,
    "map_truncated": False,
    "stream_failures": 0,
    "bootstrap_state": "complete",
    "bootstrap_photo_seen": True,
    "bootstrap_structure_seen": True,
    "bootstrap_failures": 0,
}

HISTORY = {
    "entry_id": "e",
    "live_available": True,
    "snapshots": [
        {
            "id": "ffffffffffffffffffffffffffffffff",
            "content_id": "0123456789abcdef01234567",
            "created_at": "2026-07-26T12:00:00+00:00",
            "revision": 5,
            "point_count": 1025,
            "scene_url": SCENES + "f" * 32,
            "name": "Before",
            "retention": "kept",
            "deleted_until": None,
            "imported": False,
            "comparison_group": "b" * 64,
            "frame": {
                "format_version": 1,
                "coordinate_version": 1,
                "origin_cells": [-32, 0],
                "meters_per_cell": 0.01,
                "span_cells": [64, 32],
                "coverage": {
                    "status": "verified",
                    "observed_cells": 12,
                    "mask_sha256": "e" * 64,
                    "diff_eligible": True,
                },
                "diff_eligible": True,
            },
        }
    ],
    "floors": [
        {
            "id": "saved-" + "b" * 64,
            "active": True,
            "read_only": False,
            "live_available": True,
            "label": "Main",
            "snapshots": [
                {
                    "id": "ffffffffffffffffffffffffffffffff",
                    "content_id": "0123456789abcdef01234567",
                    "created_at": "2026-07-26T12:00:00+00:00",
                    "revision": 5,
                    "point_count": 1025,
                    "scene_url": SCENES + "f" * 32,
                    "name": "Before",
                    "retention": "kept",
                    "deleted_until": None,
                    "imported": False,
                    "comparison_group": "b" * 64,
                    "frame": {
                        "format_version": 1,
                        "coordinate_version": 1,
                        "origin_cells": [-32, 0],
                        "meters_per_cell": 0.01,
                        "span_cells": [64, 32],
                        "coverage": {
                            "status": "verified",
                            "observed_cells": 12,
                            "mask_sha256": "e" * 64,
                            "diff_eligible": True,
                        },
                        "diff_eligible": True,
                    },
                }
            ],
        },
        {
            "id": "saved-" + "a" * 64,
            "active": False,
            "read_only": True,
            "ordinal": 1,
            "label": "Upper",
            "snapshots": [
                {
                    "id": "89abcdef0123456701234567",
                    "content_id": "89abcdef0123456701234567",
                    "created_at": "2026-07-25T12:00:00+00:00",
                    "revision": 3,
                    "point_count": 512,
                    "scene_url": SCENES + "89abcdef0123456701234567",
                    "name": None,
                    "retention": "automatic",
                    "deleted_until": None,
                    "imported": False,
                    "comparison_group": None,
                    "frame": None,
                }
            ],
        },
        {
            "id": "saved-" + sha256(b"2" * 64).hexdigest(),
            "active": False,
            "read_only": True,
            "ordinal": 2,
            "label": "Lower",
            "snapshots": [],
        },
        {
            "id": "archive",
            "active": False,
            "read_only": True,
            "live_available": False,
            "ordinal": None,
            "label": "Imported maps",
            "snapshots": [
                {
                    "id": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                    "content_id": "c" * 64,
                    "created_at": "2026-07-24T12:00:00+00:00",
                    "revision": 1,
                    "point_count": 256,
                    "scene_url": SCENES + "a" * 32,
                    "name": "Imported",
                    "retention": "kept",
                    "deleted_until": None,
                    "imported": True,
                    "comparison_group": None,
                    "frame": {"diff_eligible": False},
                }
            ],
        },
    ],
}

RUNS = {
    "entry_id": "entry",
    "map_session_key": "KEY",
    "robot_history": True,
    "repeat_target": {
        "id": "robot-8a4e5efe7e7db43f1b30",
        "ended_at": "2026-07-27T09:20:00+00:00",
        "rooms": ["Hall"],
    },
    "repeat_targets": [
        {
            "id": "robot-8a4e5efe7e7db43f1b30",
            "ended_at": "2026-07-27T09:20:00+00:00",
            "rooms": ["Hall"],
        }
    ],
    "runs": [
        {
            "id": "robot-18d63be10ad544a04a22",
            "source": "robot",
            "started_at": "2026-07-27T09:00:00+00:00",
            "ended_at": "2026-07-27T09:20:00+00:00",
            "plan_name": None,
            "outcome": "not_finished",
            "ending": "robot_problem",
            "rooms": [{"name": "Hall", "result": "unknown"}],
            "areas": [],
            "thumbnail": "robot-18d63be10ad544a04a22",
            "trail": None,
            "trails": [],
        },
        {
            "id": "run-1",
            "source": "home_assistant",
            "started_at": "2026-07-26T08:00:00+00:00",
            "ended_at": "2026-07-26T08:30:00+00:00",
            "plan_name": "Weekday",
            "outcome": "not_finished",
            "ending": "smart_stop",
            "rooms": [
                {"name": "Hall", "result": "completed"},
                {"name": "Study", "result": "not_started"},
            ],
            "areas": [{"name": "Rug", "result": "completed"}],
            "thumbnail": None,
            "trail": "run-1",
            "trails": [
                {
                    "id": "run-1",
                    "map_session_key": "KEY",
                    "started_at": "2026-07-26T08:00:00+00:00",
                }
            ],
        },
    ],
    "coverage_maps": [
        {"id": "robot-18d63be10ad544a04a22", "started_at": "2026-07-27T09:00:00+00:00"}
    ],
}

TRAIL = {
    "trail": "run-1",
    "map_session_key": "KEY",
    "segments": [[[0.0, 0.5], [1.25, 0.5, 1785000000]]],
}

AREAS = {
    "scene_url": "/api/matic_robot/slam_scene/entry",
    "rooms": [
        {
            "room_id": "room-1",
            "name": "Kitchen",
            "boundary": [[0.0, 0.0], [0.3, 0.0], [0.3, 0.3], [0.0, 0.3]],
        }
    ],
    "areas": [
        {
            "id": "table",
            "name": "Table",
            "circles": [{"x": 0.1, "y": 0.1, "radius": 0.2}],
            "outline": [
                {"x": 0.0, "y": 0.0},
                {"x": 0.2, "y": 0.0},
                {"x": 0.2, "y": 0.2},
            ],
            "cleaning_mode": "mop",
            "coverage_setting": "heavy_duty",
            "status": "current",
            "can_rebind": False,
        },
        {
            "id": "legacy",
            "name": "Legacy",
            "circles": [],
            "cleaning_mode": "vacuum",
            "coverage_setting": "standard",
            "status": "legacy",
            "can_rebind": False,
        },
    ],
    "selected_area": "table",
    "zones": [
        {
            "kind": "no_go",
            "region": "1-1-0-cf3165515fdaaced",
            "outline": [[0.2, 0.2], [0.6, 0.2], [0.6, 0.6], [0.2, 0.6]],
            "holes": [[[0.3, 0.3], [0.4, 0.3], [0.4, 0.4]]],
            "room_ids": ["room-1"],
            "area_ids": ["table"],
        }
    ],
}

FLOOR_LAYERS = {
    "entry_id": "entry",
    "page_count": 1,
    "truncated": False,
    "layers": {
        "carpet": [[[0.0, 0.0], [0.12, 0.0], [0.12, 0.12], [0.0, 0.12]]],
        "vent": [],
    },
}

SCENE_METADATA = {
    "meters_per_cell": 0.015,
    "origin_cells": [0, 0],
    "span_cells": [32, 32],
    "sample_step": 1,
    "rooms": [
        {
            "room_id": "room-1",
            "name": "Kitchen",
            "boundary": [[0, 0], [21, 0], [21, 21], [0, 21]],
            "boundary_closed": True,
            "center": [10.5, 10.5],
        }
    ],
    "room_inventory_complete": True,
    "coverage": {
        "version": 1,
        "status": "verified",
        "encoding": "zlib-bitset-little-v1",
        "origin_cells": [0, 0],
        "meters_per_cell": 0.015,
        "span_cells": [32, 32],
        "observed_cells": 2,
        "mask_sha256": MASK,
        "mask_zlib_base64": "eJxjYBgw0ADCAAOAAQE=",
        "diff_eligible": True,
    },
}

BARE_SCENE_METADATA = {
    "meters_per_cell": 0.015,
    "origin_cells": [0, 0],
    "span_cells": [32, 32],
    "sample_step": 1,
    "rooms": [],
}

UNAVAILABLE_SCENE_METADATA = {
    **BARE_SCENE_METADATA,
    "coverage": {"version": 1, "status": "unavailable", "diff_eligible": False},
}
