"""Tests for Matic Map area workspace views."""

from __future__ import annotations

import asyncio
import json
from dataclasses import replace
from http import HTTPStatus
from time import monotonic
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from homeassistant.exceptions import Unauthorized

from custom_components.matic_robot.area_binding import (
    area_binding_status,
    binding_for_area,
)
from custom_components.matic_robot.area_binding_formats import AREA_SCHEMA_VERSION
from custom_components.matic_robot.area_views import (
    MaticAreaReviewView,
    MaticAreasView,
)
from custom_components.matic_robot.client.commands import CoverageSetting
from custom_components.matic_robot.client.models import (
    MapZone,
)
from custom_components.matic_robot.http import (
    AREAS_API_URL,
    areas_api_url,
)
from custom_components.matic_robot.plan_model import (
    AreaFramePointLimitError,
    AreaInUseError,
    plan_floor_token,
)
from custom_components.matic_robot.plan_repository import MetadataAdmissionClosedError
from tests.plans.fakes import memory_manager, saved_area
from tests.scene_view_fixtures import (
    _area_entry,
    _entry,
    _floor_plan,
    _hass,
    _json_request,
    _request,
    _runtime,
)


async def test_area_workspace_lists_current_and_stale_private_areas() -> None:
    runtime = _runtime()
    circle = {"x": 0.1, "y": 0.1, "radius": 0.2}
    review_circle = {"x": 0.1, "y": 0.1, "radius": 0.1}
    current_binding = binding_for_area(runtime.session.floor.value, [circle])
    runtime.cleaning_plans.catalog.areas.return_value = {
        "table": {
            "name": "Table",
            "circles": [circle],
            "cleaning_mode": "vacuum",
            "coverage_setting": "quick",
            "map_binding": current_binding,
            "schema_version": AREA_SCHEMA_VERSION,
        },
        "review": {
            "name": "Review",
            "circles": [review_circle],
            "cleaning_mode": "vacuum_and_mop",
            "coverage_setting": "standard",
            "map_binding": binding_for_area(
                replace(
                    runtime.session.floor.value,
                    rooms=(
                        replace(
                            runtime.session.floor.value.rooms[0],
                            boundary=(
                                (0.05, 0.0),
                                (0.3, 0.0),
                                (0.3, 0.3),
                                (0.0, 0.3),
                            ),
                        ),
                    ),
                ),
                [review_circle],
            ),
            "schema_version": AREA_SCHEMA_VERSION,
        },
        "legacy": {"name": "Legacy"},
    }
    runtime.cleaning_plans.catalog.selected_area.return_value = "review"
    no_go = ((0.2, 0.2), (0.6, 0.2), (0.6, 0.6), (0.2, 0.6))
    runtime.session.telemetry.value.zones = (
        MapZone(1, "no_go", 1, no_go),
        # A zone from another mission never reaches this map.
        MapZone(2, "unknown", 0, no_go),
    )
    hass = _hass(_entry(runtime))
    view = MaticAreasView()

    with patch(
        "custom_components.matic_robot.area_views.area_binding_status",
        wraps=area_binding_status,
    ) as classify:
        response = await view.get(_request(hass), "entry")

    assert classify.call_count == 3
    # The selection is read directly; snapshot() deep-copies the plan history.
    runtime.cleaning_plans.catalog.selected_area.assert_called_once_with(
        "synthetic-serial"
    )
    runtime.cleaning_plans.history.snapshot.assert_not_called()
    room_geometry = classify.call_args_list[0].kwargs["room_geometry"]
    assert all(
        call.kwargs["room_geometry"] is room_geometry
        for call in classify.call_args_list
    )
    assert room_geometry._query_work_remaining < room_geometry._MAX_QUERY_WORK

    assert json.loads(response.body) == {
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
                "cleaning_mode": "vacuum",
                "coverage_setting": "quick",
                "status": "current",
                "can_rebind": False,
            },
            {
                "id": "review",
                "name": "Review",
                "circles": [{"x": 0.1, "y": 0.1, "radius": 0.1}],
                "cleaning_mode": "vacuum_and_mop",
                "coverage_setting": "standard",
                "status": "geometry_changed",
                "can_rebind": True,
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
        "selected_area": "review",
        "zones": [
            {
                "kind": "no_go",
                "outline": [[0.2, 0.2], [0.6, 0.2], [0.6, 0.6], [0.2, 0.6]],
                "holes": [],
                "room_ids": ["room-1"],
                "area_ids": ["table"],
            }
        ],
    }
    assert areas_api_url("entry") == AREAS_API_URL.format(entry_id="entry")
    with pytest.raises(Unauthorized):
        await view.get(_request(hass, admin=False), "entry")


async def test_area_workspace_does_not_index_geometry_without_saved_areas() -> None:
    runtime = _runtime()
    runtime.cleaning_plans.catalog.areas.return_value = {}
    hass = _hass(_entry(runtime))
    view = MaticAreasView()

    with patch("custom_components.matic_robot.area_views.RoomGeometryIndex") as index:
        response = await view.get(_request(hass), "entry")

    assert response.status == HTTPStatus.OK
    assert json.loads(response.body)["areas"] == []
    index.assert_not_called()


async def test_area_workspace_distinguishes_revalidation_from_an_empty_floor() -> None:
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    view = MaticAreasView()
    runtime.session.floor.value = None
    response = await view.get(_request(hass), "entry")
    assert response.status == HTTPStatus.CONFLICT
    assert response.headers["X-Matic-Areas-Conflict"] == "map-rechecking"

    runtime.session.floor.value = _floor_plan()
    runtime.slam_map.floor_plan_is_current.side_effect = None
    runtime.slam_map.floor_plan_is_current.return_value = False
    response = await view.get(_request(hass), "entry")
    assert response.status == HTTPStatus.CONFLICT
    assert response.headers["X-Matic-Areas-Conflict"] == "map-rechecking"

    runtime.session.floor.value = replace(_floor_plan(), rooms=())
    runtime.slam_map.floor_plan_is_current.return_value = True
    response = await view.get(_request(hass), "entry")
    assert response.status == HTTPStatus.CONFLICT
    assert response.headers["X-Matic-Areas-Conflict"] == "no-rooms"


async def test_area_workspace_saves_updates_and_deletes_validated_areas() -> None:
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    view = MaticAreasView()
    values = {
        "name": "Under table",
        "circles": [{"x": 0.1, "y": 0.1, "radius": 0.2}],
        "cleaning_mode": "vacuum_and_mop",
        "coverage_setting": "standard",
    }

    created = await view.post(_json_request(hass, "POST", values), "entry")

    assert json.loads(created.body) == {"id": "under_table"}
    runtime.cleaning_plans.catalog.async_save_area.assert_awaited_once()
    saved_args = runtime.cleaning_plans.catalog.async_save_area.await_args
    assert saved_args.args == (
        "synthetic-serial",
        "under_table",
        {
            "schema_version": AREA_SCHEMA_VERSION,
            "name": "Under table",
            "circles": [{"x": 0.1, "y": 0.1, "radius": 0.2}],
            "cleaning_mode": "vacuum_and_mop",
            "coverage_setting": "standard",
            "map_binding": binding_for_area(
                runtime.session.floor.value, values["circles"]
            ),
        },
    )
    assert callable(saved_args.kwargs["precondition"])

    runtime.cleaning_plans.catalog.areas.return_value = {
        "under_table": {"name": "Under table"}
    }
    updated = await view.post(
        _json_request(hass, "POST", {**values, "area_id": "under_table"}),
        "entry",
    )
    assert updated.status == HTTPStatus.OK

    deleted = await view.delete(_request(hass, path="/?area_id=under_table"), "entry")
    assert deleted.status == HTTPStatus.NO_CONTENT
    runtime.cleaning_plans.catalog.async_delete_area.assert_awaited_once_with(
        "synthetic-serial", "under_table"
    )


async def test_transient_area_review_issues_user_bound_ref_without_saving() -> None:
    runtime = _runtime()
    runtime.cleaning_plans.transient_area_reviews = {}
    hass = _hass(_entry(runtime))
    request = _json_request(
        hass,
        "POST",
        {
            "name": "Desk",
            "circles": [{"x": 0.1, "y": 0.1, "radius": 0.2}],
            "cleaning_mode": "vacuum",
            "coverage_setting": "standard",
        },
    )
    request["hass_user"].id = "alice"

    response = await MaticAreaReviewView().post(request, "entry")

    result = json.loads(response.body)
    review = runtime.cleaning_plans.transient_area_reviews[result["area_ref"]]
    assert response.status == HTTPStatus.OK
    assert result == {"area_ref": result["area_ref"], "name": "Desk", "expires_in": 300}
    assert review["user_id"] == "alice"
    assert review["entry_id"] == "entry"
    assert review["floor_token"] == plan_floor_token(runtime.session.floor.value)
    assert review["consumed"] is False
    runtime.cleaning_plans.catalog.async_save_area.assert_not_awaited()


async def test_transient_area_review_defaults_a_name_for_clean_once() -> None:
    runtime = _runtime()
    runtime.cleaning_plans.transient_area_reviews = {}
    request = _json_request(
        _hass(_entry(runtime)),
        "POST",
        {
            "circles": [{"x": 0.1, "y": 0.1, "radius": 0.2}],
            "cleaning_mode": "vacuum",
            "coverage_setting": "standard",
        },
    )
    request["hass_user"].id = "alice"

    response = await MaticAreaReviewView().post(request, "entry")

    result = json.loads(response.body)
    review = runtime.cleaning_plans.transient_area_reviews[result["area_ref"]]
    assert response.status == HTTPStatus.OK
    assert result["name"] == "One-time area"
    assert review["name"] == "One-time area"
    runtime.cleaning_plans.catalog.async_save_area.assert_not_awaited()


@pytest.mark.parametrize("operation", ("save", "delete"))
async def test_area_workspace_reports_metadata_admission_closed(operation) -> None:
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    view = MaticAreasView()
    runtime.cleaning_plans.catalog.areas.return_value = (
        {"under_table": {"name": "Under table"}} if operation == "delete" else {}
    )
    runtime.cleaning_plans.catalog.async_save_area.side_effect = (
        MetadataAdmissionClosedError("Matic metadata is unavailable during unload")
    )
    runtime.cleaning_plans.catalog.async_delete_area.side_effect = (
        MetadataAdmissionClosedError("Matic metadata is unavailable during unload")
    )
    values = {
        "name": "Under table",
        "circles": [{"x": 0.1, "y": 0.1, "radius": 0.2}],
        "cleaning_mode": "vacuum_and_mop",
        "coverage_setting": "standard",
    }

    if operation == "save":
        response = await view.post(_json_request(hass, "POST", values), "entry")
        runtime.cleaning_plans.catalog.async_save_area.assert_awaited_once()
        runtime.cleaning_plans.catalog.async_delete_area.assert_not_awaited()
    else:
        response = await view.delete(
            _request(hass, path="/?area_id=under_table"), "entry"
        )
        runtime.cleaning_plans.catalog.async_delete_area.assert_awaited_once_with(
            "synthetic-serial", "under_table"
        )
        runtime.cleaning_plans.catalog.async_save_area.assert_not_awaited()

    assert response.status == HTTPStatus.SERVICE_UNAVAILABLE
    assert response.headers["Cache-Control"] == "private, no-store, max-age=0"


async def test_area_workspace_reports_room_frame_capacity_to_client() -> None:
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    view = MaticAreasView()
    runtime.cleaning_plans.catalog.async_save_area.side_effect = (
        AreaFramePointLimitError("aggregate room frame boundary point limit exceeded")
    )
    values = {
        "name": "Under table",
        "circles": [{"x": 0.1, "y": 0.1, "radius": 0.2}],
        "cleaning_mode": "vacuum_and_mop",
        "coverage_setting": "standard",
    }

    response = await view.post(_json_request(hass, "POST", values), "entry")

    assert response.status == HTTPStatus.REQUEST_ENTITY_TOO_LARGE
    assert json.loads(response.body) == {"error": "area_boundary_point_limit"}
    assert response.headers["Cache-Control"] == "private, no-store, max-age=0"
    runtime.cleaning_plans.catalog.async_save_area.assert_awaited_once()


async def test_area_mutations_require_admin_before_body_or_store_access() -> None:
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    view = MaticAreasView()
    request = _json_request(hass, "POST", {})
    request["hass_user"] = SimpleNamespace(is_admin=False)
    request.json = AsyncMock()

    with pytest.raises(Unauthorized):
        await view.post(request, "entry")

    request.json.assert_not_awaited()
    runtime.cleaning_plans.catalog.areas.assert_not_called()
    runtime.cleaning_plans.catalog.async_save_area.assert_not_awaited()

    with pytest.raises(Unauthorized):
        await view.delete(
            _request(hass, admin=False, path="/?area_id=under_table"), "entry"
        )

    runtime.cleaning_plans.catalog.areas.assert_not_called()
    runtime.cleaning_plans.catalog.async_delete_area.assert_not_awaited()


async def test_area_post_cancellation_during_body_read_does_not_reach_store() -> None:
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    request = _json_request(
        hass,
        "POST",
        {
            "name": "Under table",
            "circles": [{"x": 0.1, "y": 0.1, "radius": 0.2}],
            "cleaning_mode": "vacuum",
            "coverage_setting": CoverageSetting.OPTIMAL.value,
        },
    )
    body_started = asyncio.Event()
    body_cancelled = asyncio.Event()

    async def wait_for_body(**_kwargs):
        body_started.set()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            body_cancelled.set()
            raise

    request.json = AsyncMock(side_effect=wait_for_body)
    waiting = asyncio.create_task(MaticAreasView().post(request, "entry"))
    try:
        await asyncio.wait_for(body_started.wait(), timeout=1)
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

    assert body_cancelled.is_set()
    request.json.assert_awaited_once_with(loads=json.loads)
    runtime.cleaning_plans.catalog.areas.assert_not_called()
    runtime.cleaning_plans.catalog.async_save_area.assert_not_awaited()


async def test_area_workspace_rejects_floor_change_during_request_body_read() -> None:
    """A body authored for one floor cannot be rebound to a later selection."""
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    request = _json_request(
        hass,
        "POST",
        {
            "name": "Under table",
            "circles": [{"x": 0.1, "y": 0.1, "radius": 0.2}],
            "cleaning_mode": "vacuum",
            "coverage_setting": "standard",
        },
    )
    original_floor = runtime.session.floor.value

    async def read_body_after_floor_change(**_kwargs):
        runtime.session.floor.value = replace(
            original_floor,
            partition_protocol_id="synthetic-replacement-partition",
            partition_id_wire=b"synthetic-replacement-partition",
        )
        return {
            "name": "Under table",
            "circles": [{"x": 0.1, "y": 0.1, "radius": 0.2}],
            "cleaning_mode": "vacuum",
            "coverage_setting": "standard",
        }

    request.json = AsyncMock(side_effect=read_body_after_floor_change)

    response = await MaticAreasView().post(request, "entry")

    assert response.status == HTTPStatus.CONFLICT
    runtime.cleaning_plans.catalog.async_save_area.assert_not_awaited()


async def test_area_workspace_rejects_runtime_replacement_during_body_read() -> None:
    """A request cannot mutate a detached runtime after entry reload."""
    runtime = _runtime()
    entry = _entry(runtime)
    hass = _hass(entry)
    request = _json_request(
        hass,
        "POST",
        {
            "name": "Under table",
            "circles": [{"x": 0.1, "y": 0.1, "radius": 0.2}],
            "cleaning_mode": "vacuum",
            "coverage_setting": "standard",
        },
    )

    async def read_body_after_entry_reload(**_kwargs):
        entry.runtime_data = _runtime()
        return {
            "name": "Under table",
            "circles": [{"x": 0.1, "y": 0.1, "radius": 0.2}],
            "cleaning_mode": "vacuum",
            "coverage_setting": "standard",
        }

    request.json = AsyncMock(side_effect=read_body_after_entry_reload)

    response = await MaticAreasView().post(request, "entry")

    assert response.status == HTTPStatus.CONFLICT
    runtime.cleaning_plans.catalog.async_save_area.assert_not_awaited()
    entry.runtime_data.cleaning_plans.catalog.async_save_area.assert_not_awaited()


@pytest.mark.parametrize(
    "body",
    [
        [],
        {},
        {
            "name": "",
            "circles": [],
            "cleaning_mode": "vacuum",
            "coverage_setting": "standard",
        },
        {
            "name": "Bad geometry",
            "circles": [{"x": 2, "y": 2, "radius": 0.2}],
            "cleaning_mode": "vacuum",
            "coverage_setting": "standard",
        },
        {
            "name": "Bad mode",
            "circles": [{"x": 0.1, "y": 0.1, "radius": 0.2}],
            "cleaning_mode": "invalid",
            "coverage_setting": "standard",
        },
    ],
)
async def test_area_workspace_rejects_malformed_saves(body) -> None:
    runtime = _runtime()
    response = await MaticAreasView().post(
        _json_request(_hass(_entry(runtime)), "POST", body), "entry"
    )
    assert response.status == HTTPStatus.BAD_REQUEST


async def test_area_workspace_handles_missing_maps_entries_and_conflicts() -> None:
    view = MaticAreasView()
    missing_hass = _hass(None)
    assert (await view.get(_request(missing_hass), "entry")).status == 404
    assert (
        await view.post(_json_request(missing_hass, "POST", {}), "entry")
    ).status == 404
    assert (
        await view.delete(_request(missing_hass, path="/?area_id=x"), "entry")
    ).status == 404

    runtime = _runtime()
    hass = _hass(_entry(runtime))
    runtime.session.floor.value = None
    assert MaticAreasView._rooms(None) == []
    assert (await view.get(_request(hass), "entry")).status == 409
    assert (await view.post(_json_request(hass, "POST", {}), "entry")).status == 409
    runtime.session.floor.value = _floor_plan()

    oversized = _json_request(hass, "POST", {}, content_length=131_073)
    assert (await view.post(oversized, "entry")).status == 413

    values = {
        "name": "Table",
        "circles": [{"x": 0.1, "y": 0.1, "radius": 0.2}],
        "cleaning_mode": "vacuum",
        "coverage_setting": "quick",
    }
    runtime.cleaning_plans.catalog.areas.return_value = {"table": {"name": "Table"}}
    assert (await view.post(_json_request(hass, "POST", values), "entry")).status == 409
    assert (
        await view.post(
            _json_request(hass, "POST", {**values, "area_id": "missing"}),
            "entry",
        )
    ).status == 404
    runtime.cleaning_plans.catalog.areas.return_value = {
        "table": {"name": "Table"},
        "other": {"name": "Other"},
    }
    assert (
        await view.post(
            _json_request(
                hass,
                "POST",
                {**values, "name": "Other", "area_id": "table"},
            ),
            "entry",
        )
    ).status == 409
    assert (
        await view.delete(_request(hass, path="/?area_id=missing"), "entry")
    ).status == 404


async def test_area_workspace_preserves_perimeter_and_rejects_excess_coverage() -> None:
    runtime = _runtime()
    hass = _hass(_entry(runtime))
    view = MaticAreasView()
    outline = [
        {"x": 0, "y": 0},
        {"x": 0.3, "y": 0},
        {"x": 0.3, "y": 0.3},
        {"x": 0, "y": 0.3},
    ]
    body = {
        "name": "Zone",
        "circles": [{"x": 0.15, "y": 0.15, "radius": 0.1}],
        "outline": outline,
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
    }
    response = await view.post(_json_request(hass, "POST", body), "entry")
    assert response.status == HTTPStatus.OK
    saved = runtime.cleaning_plans.catalog.async_save_area.await_args.args[2]
    assert saved["outline"] == outline
    runtime.cleaning_plans.catalog.areas.return_value = {"zone": saved}
    response = await view.get(_request(hass), "entry")
    assert json.loads(response.body)["areas"][0]["outline"] == outline
    # The authenticated read must withhold perimeter coordinates with stale circles.
    runtime.cleaning_plans.catalog.areas.return_value = {
        "zone": {**saved, "map_binding": None}
    }
    response = await view.get(_request(hass), "entry")
    assert "outline" not in json.loads(response.body)["areas"][0]
    runtime.cleaning_plans.catalog.async_save_area.reset_mock()
    response = await view.post(
        _json_request(
            hass, "POST", {**body, "circles": [{"x": 0.15, "y": 0.15, "radius": 0.2}]}
        ),
        "entry",
    )
    assert response.status == HTTPStatus.BAD_REQUEST
    runtime.cleaning_plans.catalog.async_save_area.assert_not_awaited()


async def test_area_delete_keeps_the_area_and_plans_a_delete_would_empty(
    hass,
) -> None:
    runtime = _runtime()
    floor_plan = runtime.session.floor.value
    manager = memory_manager(hass)
    serial = "synthetic-serial"
    await manager.catalog.async_save_area(serial, "rug", saved_area(floor_plan, "Rug"))
    for plan_id, name in (("spots", "Spots"), ("rug-only", "Rug only")):
        await manager.catalog.async_save_plan(
            serial,
            plan_id,
            {"name": name, "rooms": [], "entries": [_area_entry("rug")]},
            select=False,
        )
    runtime.cleaning_plans = manager
    saves = manager.repository.store.async_save.await_count

    response = await MaticAreasView().delete(
        _request(_hass(_entry(runtime)), path="/?area_id=rug"), "entry"
    )

    assert response.status == HTTPStatus.CONFLICT
    assert response.headers["X-Matic-Areas-Conflict"] == "plan-would-be-empty"
    assert sorted(json.loads(response.body)["plans"]) == ["Rug only", "Spots"]
    assert "rug" in manager.catalog.areas(serial)
    plans = manager.repository.robot(serial)["plans"]
    assert all(plans[plan_id]["entries"] == [_area_entry("rug")] for plan_id in plans)
    assert manager.repository.store.async_save.await_count == saves


async def test_area_delete_reports_the_plans_it_would_empty() -> None:
    runtime = _runtime()
    runtime.cleaning_plans.catalog.areas.return_value = {"rug": {"name": "Rug"}}
    runtime.cleaning_plans.catalog.async_delete_area.side_effect = AreaInUseError(
        ["Rug only"]
    )
    hass = _hass(_entry(runtime))

    response = await MaticAreasView().delete(
        _request(hass, path="/?area_id=rug"), "entry"
    )

    assert response.status == HTTPStatus.CONFLICT
    assert response.headers["X-Matic-Areas-Conflict"] == "plan-would-be-empty"
    assert json.loads(response.body) == {"plans": ["Rug only"]}


def _review_body(name: str = "Desk") -> dict[str, object]:
    return {
        "name": name,
        "circles": [{"x": 0.1, "y": 0.1, "radius": 0.2}],
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
    }


def _review_request(runtime, body: object | None = None):
    runtime.cleaning_plans.transient_area_reviews = {}
    hass = _hass(_entry(runtime))
    request = _json_request(hass, "POST", _review_body() if body is None else body)
    request["hass_user"].id = "alice"
    return hass, request


async def test_area_review_rejects_declared_oversize_before_runtime_lookup(monkeypatch):
    runtime = _runtime()
    hass, request = _review_request(runtime)
    request = _json_request(
        hass,
        "POST",
        _review_body(),
        content_length=131_073,
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.area_views.runtime_for_entry",
        lambda *_: pytest.fail("oversize requests must stop before runtime lookup"),
    )

    response = await MaticAreaReviewView().post(request, "entry")

    assert response.status == HTTPStatus.REQUEST_ENTITY_TOO_LARGE


async def test_area_review_rejects_oversize_body_after_read():
    runtime = _runtime()
    request = _json_request(
        _hass(_entry(runtime)),
        "POST",
        "x" * 131_073,
        content_length=1,
    )
    request["hass_user"].id = "alice"

    response = await MaticAreaReviewView().post(request, "entry")

    assert response.status == HTTPStatus.REQUEST_ENTITY_TOO_LARGE


async def test_area_review_returns_not_found_without_runtime(monkeypatch):
    _hass_value, request = _review_request(_runtime())
    monkeypatch.setattr(
        "custom_components.matic_robot.area_views.runtime_for_entry",
        lambda *_: None,
    )

    response = await MaticAreaReviewView().post(request, "entry")

    assert response.status == HTTPStatus.NOT_FOUND


@pytest.mark.parametrize(
    "unavailable",
    ("no_floor", "no_rooms", "no_identity", "stale_floor"),
)
async def test_area_review_requires_a_current_nonempty_map(unavailable):
    runtime = _runtime()
    _hass_value, request = _review_request(runtime)
    if unavailable == "no_floor":
        runtime.session.floor.value = None
    elif unavailable == "no_rooms":
        runtime.session.floor.value = replace(
            runtime.session.floor.value,
            rooms=(),
        )
    elif unavailable == "no_identity":
        runtime.slam_map.mission_identity = None
    else:
        runtime.slam_map.floor_plan_is_current.side_effect = None
        runtime.slam_map.floor_plan_is_current.return_value = False

    response = await MaticAreaReviewView().post(request, "entry")

    assert response.status == HTTPStatus.CONFLICT


async def test_area_review_returns_bad_request_for_invalid_json():
    runtime = _runtime()
    _hass_value, request = _review_request(runtime)
    request._read_bytes = b"{"

    response = await MaticAreaReviewView().post(request, "entry")

    assert response.status == HTTPStatus.BAD_REQUEST


@pytest.mark.parametrize(
    "body",
    (
        ["not", "an", "object"],
        _review_body("   "),
        _review_body("D" * 129),
        {**_review_body(), "cleaning_mode": "unknown"},
        {key: value for key, value in _review_body().items() if key != "circles"},
    ),
)
async def test_area_review_rejects_invalid_fields(body):
    runtime = _runtime()
    _hass_value, request = _review_request(runtime, body)

    response = await MaticAreaReviewView().post(request, "entry")

    assert response.status == HTTPStatus.BAD_REQUEST
    assert runtime.cleaning_plans.transient_area_reviews == {}


async def test_area_review_rechecks_map_identity_after_geometry_validation():
    runtime = _runtime()
    hass, request = _review_request(runtime)

    def bind_then_change_map(target):
        result = target()
        runtime.slam_map.mission_identity = None
        return result

    hass.async_add_executor_job.side_effect = bind_then_change_map

    response = await MaticAreaReviewView().post(request, "entry")

    assert response.status == HTTPStatus.CONFLICT
    assert runtime.cleaning_plans.transient_area_reviews == {}


async def test_area_review_rechecks_runtime_after_geometry_validation(monkeypatch):
    runtime = _runtime()
    _hass_value, request = _review_request(runtime)
    replacement = _runtime()
    runtimes = iter((runtime, replacement))
    monkeypatch.setattr(
        "custom_components.matic_robot.area_views.runtime_for_entry",
        lambda *_: next(runtimes),
    )

    response = await MaticAreaReviewView().post(request, "entry")

    assert response.status == HTTPStatus.CONFLICT
    assert runtime.cleaning_plans.transient_area_reviews == {}


async def test_area_review_removes_expired_references_before_issuing_a_new_one():
    runtime = _runtime()
    _hass_value, request = _review_request(runtime)
    runtime.cleaning_plans.transient_area_reviews = {
        "expired": {"expires_at": 0.0},
        "active": {"expires_at": float("inf")},
    }

    response = await MaticAreaReviewView().post(request, "entry")
    result = json.loads(response.body)

    assert response.status == HTTPStatus.OK
    assert "expired" not in runtime.cleaning_plans.transient_area_reviews
    assert "active" in runtime.cleaning_plans.transient_area_reviews
    assert result["area_ref"] in runtime.cleaning_plans.transient_area_reviews


async def test_area_review_evicts_the_earliest_expiry_at_capacity():
    runtime = _runtime()
    _hass_value, request = _review_request(runtime)
    now = monotonic() + 60
    runtime.cleaning_plans.transient_area_reviews = {
        f"active-{index}": {"expires_at": now + index} for index in range(256)
    }

    response = await MaticAreaReviewView().post(request, "entry")
    result = json.loads(response.body)
    reviews = runtime.cleaning_plans.transient_area_reviews

    assert response.status == HTTPStatus.OK
    assert len(reviews) == 256
    assert "active-0" not in reviews
    assert result["area_ref"] in reviews
