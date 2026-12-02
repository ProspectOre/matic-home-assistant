"""Matic LLM plan previews and readiness."""

from __future__ import annotations

import json
from dataclasses import replace
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock, patch

import probatio
import pytest
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import llm

from custom_components.matic_robot.area_binding import (
    AreaBindingStatus,
    binding_for_area,
)
from custom_components.matic_robot.area_binding_formats import AREA_SCHEMA_VERSION
from custom_components.matic_robot.client.models import FloorPlan, Room
from custom_components.matic_robot.llm_plan import (
    MaticGetPlanReadinessTool,
    MaticGetPlanTool,
)
from custom_components.matic_robot.plan_model import (
    plan_floor_token,
    room_cadence_identity,
)
from tests.llm_support import (
    _INTERNAL_TERMS,
    _area_entry,
    _area_leg,
    _context,
    _entry,
    _hass,
)
from tests.plans.fakes import memory_manager, saved_area


async def test_plan_tool_projects_the_manager_preview_for_intelligent_and_saved_order(
    hass,
) -> None:
    floor_plan = FloorPlan(
        1,
        "partition",
        b"partition",
        (
            Room("kitchen", "Kitchen", "kitchen", b"kitchen", ()),
            Room("study", "Study", "study", b"study", ()),
            Room("hall", "Hall", "hall", b"hall", ()),
        ),
    )
    manager = memory_manager(hass)
    room_map = {room.id: room.name for room in floor_plan.rooms}
    await manager.catalog.async_save_plan(
        "synthetic-serial",
        "whole-home",
        {
            "name": "Whole home",
            "enabled": True,
            "run_behavior": "intelligent",
            "return_to_base": True,
            "rooms": [
                {
                    "room_id": "kitchen",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "quick",
                },
                {
                    "room_id": "study",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "quick",
                },
                {
                    "room_id": "hall",
                    "cleaning_mode": "vacuum_and_mop",
                    "coverage_setting": "heavy_duty",
                },
            ],
        },
    )
    entry = _entry(floor_plan=floor_plan)
    entry.runtime_data.cleaning_plans = manager
    hass = _hass(entry)
    tool = MaticGetPlanTool()
    result = (
        await tool.async_call(hass, llm.ToolInput(tool.name, {}), _context())
    ).data
    expected = manager.planning.preview(
        "synthetic-serial",
        room_map,
        "whole-home",
        floor_token=plan_floor_token(floor_plan),
        room_identities={
            room.id: room_cadence_identity(floor_plan, room.id)
            for room in floor_plan.rooms
        },
    )
    assert result["preview_scope"] == "next_run"
    assert result["active_run_for_plan"] is False
    assert result["settings_boundary_count"] == 0
    assert [item["id"] for item in result["legs"][0]["rooms"]] == [
        room["room_id"] for room in expected["rooms"]
    ]
    assert result["legs"][0]["rooms"][2]["cleaning_mode"] == "vacuum_and_mop"
    assert result["legs"][0]["cleaning_mode"] == "mixed"
    assert result["legs"][0]["coverage_setting"] == "mixed"
    assert result["rotation"] == expected["rotation"]
    assert (
        result["legs"][0]["dock_between_rooms"]
        == "firmware_resource_servicing_possible"
    )
    assert result["legs"][0]["handoff_after_leg"] == "final_leg"

    await manager.catalog.async_save_plan(
        "synthetic-serial",
        "saved",
        {
            "name": "Saved order",
            "enabled": True,
            "run_behavior": "ordered",
            "return_to_base": False,
            "rooms": [
                {
                    "room_id": "hall",
                    "cleaning_mode": "vacuum_and_mop",
                    "coverage_setting": "heavy_duty",
                },
                {
                    "room_id": "kitchen",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "quick",
                },
            ],
        },
    )
    ordered = (
        await tool.async_call(
            hass, llm.ToolInput(tool.name, {"plan": "saved order"}), _context()
        )
    ).data
    expected_ordered = manager.planning.preview(
        "synthetic-serial",
        room_map,
        "saved",
        floor_token=plan_floor_token(floor_plan),
        room_identities={
            room.id: room_cadence_identity(floor_plan, room.id)
            for room in floor_plan.rooms
        },
    )
    assert ordered["preview_scope"] == "next_run"
    assert ordered["active_run_for_plan"] is False
    assert ordered["plan"]["name"] == "Saved order"
    assert [room["id"] for room in ordered["legs"][0]["rooms"]] == [
        room["room_id"] for room in expected_ordered["rooms"]
    ]
    assert ordered["rotation"] == expected_ordered["rotation"]
    assert ordered["plan"]["return_to_base"] is False

    await manager.catalog.async_save_plan(
        "synthetic-serial",
        "named-id",
        {
            "name": "Unique name",
            "enabled": True,
            "rooms": [
                {
                    "room_id": "kitchen",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "quick",
                },
            ],
        },
    )
    by_name = (
        await tool.async_call(
            hass, llm.ToolInput(tool.name, {"plan": "unique NAME"}), _context()
        )
    ).data
    assert by_name["plan"]["id"] == "named-id"

    await manager.catalog.async_save_plan(
        "synthetic-serial",
        "first-id",
        {
            "name": "Shared name",
            "enabled": True,
            "rooms": [
                {
                    "room_id": "kitchen",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "quick",
                },
            ],
        },
    )
    await manager.catalog.async_save_plan(
        "synthetic-serial",
        "second-id",
        {
            "name": "Shared name",
            "enabled": True,
            "rooms": [
                {
                    "room_id": "study",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "quick",
                },
            ],
        },
    )
    by_id = (
        await tool.async_call(
            hass, llm.ToolInput(tool.name, {"plan": "first-id"}), _context()
        )
    ).data
    assert by_id["plan"]["id"] == "first-id"
    with pytest.raises(HomeAssistantError, match="No plan is named missing"):
        await tool.async_call(
            hass, llm.ToolInput(tool.name, {"plan": "missing"}), _context()
        )

    no_map = _entry()
    no_map_hass = _hass(no_map)
    with pytest.raises(HomeAssistantError, match="room map"):
        await MaticGetPlanTool().async_call(
            no_map_hass, llm.ToolInput(tool.name, {}), _context()
        )

    with pytest.raises(
        HomeAssistantError, match="More than one plan is named Shared name"
    ):
        await tool.async_call(
            hass, llm.ToolInput(tool.name, {"plan": "Shared name"}), _context()
        )

    with pytest.raises(probatio.Invalid):
        await tool.async_call(hass, llm.ToolInput(tool.name, {"plan": ""}), _context())


async def test_plan_tool_projects_real_manager_cadence_preview(hass) -> None:
    floor_plan = FloorPlan(
        3,
        "partition",
        b"partition",
        (Room("kitchen", "Kitchen", "kitchen", b"kitchen", ()),),
    )
    manager = memory_manager(hass)
    await manager.catalog.async_save_plan(
        "synthetic-serial",
        "home",
        {
            "name": "Home",
            "enabled": True,
            "run_behavior": "ordered",
            "rooms": [
                {
                    "room_id": "kitchen",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                    "cadence": {
                        "scope": "plan",
                        "mop_every_n": 3,
                        "coverage_every_n": 2,
                        "periodic_coverage_setting": "heavy_duty",
                    },
                }
            ],
        },
    )
    progress_record = manager.repository.robot("synthetic-serial")["plan_room_cadence"][
        "home"
    ].setdefault("kitchen", {"progress": {"mop": 0, "coverage": 0}})
    progress = progress_record["progress"]
    progress.update(mop=2, coverage=1)
    entry = _entry(floor_plan=floor_plan)
    entry.runtime_data.cleaning_plans = manager

    hass = _hass(entry)
    result = (
        await MaticGetPlanTool().async_call(
            hass, llm.ToolInput("MaticGetPlan", {}), _context()
        )
    ).data

    expected = manager.planning.preview(
        "synthetic-serial",
        {"kitchen": "Kitchen"},
        "home",
        floor_token=plan_floor_token(floor_plan),
        room_identities={"kitchen": room_cadence_identity(floor_plan, "kitchen")},
    )
    projected_room = result["legs"][0]["rooms"][0]
    assert expected["rooms"][0]["cadence"]["mop_due"] is True
    assert expected["rooms"][0]["cadence"]["coverage_due"] is True
    assert projected_room["cleaning_mode"] == "vacuum_and_mop"
    assert projected_room["coverage_setting"] == "heavy_duty"
    assert projected_room["cadence_reasons"] == ["mop_due", "coverage_due"]
    assert projected_room["cadence"] == expected["rooms"][0]["cadence"]

    entry.runtime_data.slam_map.floor_plan_is_current.return_value = False
    with pytest.raises(HomeAssistantError, match="room map is being checked"):
        await MaticGetPlanTool().async_call(
            hass, llm.ToolInput("MaticGetPlan", {}), _context()
        )

    entry.runtime_data.slam_map.floor_plan_is_current.return_value = True

    manager.repository.robot("synthetic-serial")["plans"]["home"]["rooms"][0][
        "cadence"
    ]["mop_every_n"] = True
    with pytest.raises(HomeAssistantError, match="The plan can't be previewed"):
        await MaticGetPlanTool().async_call(
            hass, llm.ToolInput("MaticGetPlan", {}), _context()
        )


@pytest.mark.parametrize(
    ("binding_status", "reviewable", "expected"),
    [
        (AreaBindingStatus.CURRENT, False, "ready"),
        (AreaBindingStatus.GEOMETRY_CHANGED, True, "needs_confirmation"),
        (AreaBindingStatus.GEOMETRY_CHANGED, False, "redraw_required"),
        (AreaBindingStatus.MISSION_CHANGED, False, "redraw_required"),
    ],
)
async def test_plan_readiness_reports_safe_area_state_without_private_binding_data(
    hass, binding_status, reviewable, expected
) -> None:
    floor_plan = FloorPlan(
        1,
        "partition",
        b"partition",
        (Room("kitchen", "Kitchen", "k", b"k", ((0, 0), (1, 0), (0, 1))),),
    )
    entry = _entry(floor_plan=floor_plan)
    manager = entry.runtime_data.cleaning_plans
    manager.catalog.plans.return_value = {
        "saved": {
            "name": "Saved plan",
            "rooms": [],
            "entries": [_area_entry("secret-area-id")],
        }
    }
    manager.catalog.areas.return_value = {
        "secret-area-id": {
            "name": "Rug",
            "circles": [{"x": 0.123, "y": 0.456, "radius": 0.2}],
            "map_binding": {"geometry_sha256": "SECRET_HASH"},
        }
    }
    manager.planning.preview.return_value = {"valid": True}
    robot_hass = _hass(entry)
    with (
        patch(
            "custom_components.matic_robot.llm_plan.area_binding_status",
            return_value=binding_status,
        ),
        patch(
            "custom_components.matic_robot.llm_plan.area_binding_allows_review",
            return_value=reviewable,
        ),
    ):
        result = await MaticGetPlanReadinessTool().async_call(
            robot_hass,
            llm.ToolInput("MaticGetPlanReadiness", {"plan": "saved"}),
            _context(),
        )

    data = result.data
    assert data["status"] == expected
    assert data["areas"] == [{"name": "Rug", "status": expected}]
    assert data["can_preview"] is (expected == "ready")
    assert "can_run" not in data
    assert "secret-area-id" not in json.dumps(data)
    assert "SECRET_HASH" not in json.dumps(data)
    assert "0.123" not in json.dumps(data)
    if expected != "ready":
        manager.planning.preview.assert_not_called()


async def test_plan_readiness_reuses_one_geometry_index_for_reviewable_areas() -> None:
    floor_plan = FloorPlan(
        1,
        "partition",
        b"partition",
        (Room("kitchen", "Kitchen", "k", b"k", ()),),
    )
    entry = _entry(floor_plan=floor_plan)
    manager = entry.runtime_data.cleaning_plans
    manager.catalog.plans.return_value = {
        "saved": {
            "name": "Saved plan",
            "rooms": [],
            "entries": [_area_entry("rug"), _area_entry("mat")],
        }
    }
    manager.catalog.areas.return_value = {
        "rug": {"name": "Rug"},
        "mat": {"name": "Mat"},
    }
    geometry = MagicMock()
    with (
        patch(
            "custom_components.matic_robot.llm_plan.area_binding_needs_geometry_index",
            return_value=True,
        ),
        patch(
            "custom_components.matic_robot.llm_plan.room_geometry_index",
            return_value=geometry,
        ) as build_index,
        patch(
            "custom_components.matic_robot.llm_plan.area_binding_status",
            return_value=AreaBindingStatus.GEOMETRY_CHANGED,
        ) as status,
        patch(
            "custom_components.matic_robot.llm_plan.area_binding_allows_review",
            return_value=True,
        ) as allows_review,
    ):
        result = await MaticGetPlanReadinessTool().async_call(
            _hass(entry),
            llm.ToolInput("MaticGetPlanReadiness", {"plan": "saved"}),
            _context(),
        )

    assert result.data["status"] == "needs_confirmation"
    build_index.assert_called_once_with(floor_plan)
    assert [call.kwargs["room_geometry"] for call in status.call_args_list] == [
        geometry,
        geometry,
    ]
    assert [call.kwargs["room_geometry"] for call in allows_review.call_args_list] == [
        geometry,
        geometry,
    ]


async def test_plan_readiness_fails_closed_when_no_saved_plan_is_selected() -> None:
    entry = _entry(
        floor_plan=FloorPlan(
            1,
            "partition",
            b"partition",
            (Room("kitchen", "Kitchen", "k", b"k", ((0, 0), (1, 0), (0, 1))),),
        )
    )
    manager = entry.runtime_data.cleaning_plans
    manager.history.snapshot.return_value = {"selected_plan": "missing"}
    manager.catalog.plans.return_value = {}

    result = await MaticGetPlanReadinessTool().async_call(
        _hass(entry), llm.ToolInput("MaticGetPlanReadiness", {}), _context()
    )

    assert result.data == {
        "read_only": True,
        "status": "unavailable",
        "map_status": "ready",
        "can_preview": False,
        "plan": {"id": "missing", "name": None},
        "areas": [],
        "message": "No saved plan is selected or available.",
    }


async def test_plan_readiness_fails_closed_for_invalid_plan_entries() -> None:
    entry = _entry(
        floor_plan=FloorPlan(
            1,
            "partition",
            b"partition",
            (Room("kitchen", "Kitchen", "k", b"k", ((0, 0), (1, 0), (0, 1))),),
        )
    )
    manager = entry.runtime_data.cleaning_plans
    manager.catalog.plans.return_value = {"saved": {"name": "Saved"}}
    with patch(
        "custom_components.matic_robot.llm_plan.plan_entries", side_effect=ValueError
    ):
        result = await MaticGetPlanReadinessTool().async_call(
            _hass(entry),
            llm.ToolInput("MaticGetPlanReadiness", {"plan": "saved"}),
            _context(),
        )

    assert result.data["status"] == "unavailable"
    assert result.data["message"] == "The saved plan could not be checked."
    manager.planning.preview.assert_not_called()


async def test_plan_readiness_requires_missing_areas_to_be_redrawn() -> None:
    entry = _entry(
        floor_plan=FloorPlan(
            1,
            "partition",
            b"partition",
            (Room("kitchen", "Kitchen", "k", b"k", ((0, 0), (1, 0), (0, 1))),),
        )
    )
    manager = entry.runtime_data.cleaning_plans
    manager.catalog.plans.return_value = {"saved": {"name": "Saved"}}
    manager.catalog.areas.return_value = {}
    with patch(
        "custom_components.matic_robot.llm_plan.plan_entries",
        return_value=[
            {"kind": "room", "room_id": "kitchen"},
            {"kind": "area", "area_id": "missing"},
        ],
    ):
        result = await MaticGetPlanReadinessTool().async_call(
            _hass(entry),
            llm.ToolInput("MaticGetPlanReadiness", {"plan": "saved"}),
            _context(),
        )

    assert result.data["status"] == "redraw_required"
    assert result.data["areas"] == [
        {"name": "Custom area", "status": "redraw_required"}
    ]
    manager.planning.preview.assert_not_called()


async def test_plan_readiness_reports_preview_rejection_without_commanding_robot() -> (
    None
):
    floor_plan = FloorPlan(
        1,
        "partition",
        b"partition",
        (Room("kitchen", "Kitchen", "k", b"k", ((0, 0), (1, 0), (0, 1))),),
    )
    entry = _entry(floor_plan=floor_plan)
    manager = entry.runtime_data.cleaning_plans
    manager.catalog.plans.return_value = {"saved": {"name": "Saved", "rooms": []}}
    manager.planning.preview.side_effect = ValueError("stale plan")

    result = await MaticGetPlanReadinessTool().async_call(
        _hass(entry),
        llm.ToolInput("MaticGetPlanReadiness", {"plan": "saved"}),
        _context(),
    )

    assert result.data["status"] == "unavailable"
    assert result.data["can_preview"] is False
    assert (
        result.data["message"] == "The saved plan is not currently valid for preview."
    )


async def test_plan_readiness_distinguishes_unavailable_and_rechecking_maps() -> None:
    floor_plan = FloorPlan(
        1, "partition", b"partition", (Room("kitchen", "Kitchen", "k", b"k", ()),)
    )
    entry = _entry(floor_plan=floor_plan)
    manager = entry.runtime_data.cleaning_plans
    manager.catalog.plans.return_value = {"saved": {"name": "Saved", "rooms": []}}
    tool = MaticGetPlanReadinessTool()

    no_map = _entry()
    no_map.runtime_data.cleaning_plans.catalog.plans.return_value = {
        "saved": {"name": "Saved", "rooms": []}
    }
    unavailable = await tool.async_call(
        _hass(no_map), llm.ToolInput(tool.name, {"plan": "saved"}), _context()
    )
    assert unavailable.data["status"] == "unavailable"
    assert unavailable.data["map_status"] == "unavailable"

    empty_map = _entry(floor_plan=FloorPlan(1, "partition", b"partition", ()))
    empty_map.runtime_data.cleaning_plans.catalog.plans.return_value = {
        "saved": {"name": "Saved", "rooms": []}
    }
    unavailable_empty_map = await tool.async_call(
        _hass(empty_map), llm.ToolInput(tool.name, {"plan": "saved"}), _context()
    )
    assert unavailable_empty_map.data["status"] == "unavailable"
    assert unavailable_empty_map.data["map_status"] == "unavailable"

    entry.runtime_data.slam_map.floor_plan_is_current.return_value = False
    rechecking = await tool.async_call(
        _hass(entry), llm.ToolInput(tool.name, {"plan": "saved"}), _context()
    )
    assert rechecking.data["status"] == "unavailable"
    assert rechecking.data["map_status"] == "rechecking"


async def test_plan_readiness_recognizes_reviewable_stale_v4_area(hass) -> None:

    boundary = (
        (0.0, 0.0),
        (10.0, 0.0),
        (10.0, 10.0),
        (5.5, 10.0),
        *tuple((5.4 - index / 750, 5.3 if index % 2 else 4.7) for index in range(601)),
        (0.0, 10.0),
    )
    original = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (Room("dense", "Dense", "dense", b"dense", boundary),),
    )
    changed_boundary = list(boundary)
    changed_boundary[304] = (changed_boundary[304][0], 4.9)
    changed = replace(
        original,
        rooms=(replace(original.rooms[0], boundary=tuple(changed_boundary)),),
    )
    circles = [{"x": 5.0, "y": 4.4, "radius": 0.1}]
    with patch(
        "custom_components.matic_robot.area_binding_geometry.translation_room_anchors",
        return_value=None,
    ):
        saved_area = {
            "schema_version": AREA_SCHEMA_VERSION,
            "name": "Rug",
            "circles": circles,
            "map_binding": binding_for_area(original, circles),
        }
    assert "frame" not in saved_area["map_binding"]
    entry = _entry(floor_plan=changed)
    manager = entry.runtime_data.cleaning_plans
    manager.catalog.plans.return_value = {
        "saved": {
            "name": "Saved plan",
            "rooms": [],
            "entries": [_area_entry("area-private-id")],
        }
    }
    manager.catalog.areas.return_value = {"area-private-id": saved_area}

    result = await MaticGetPlanReadinessTool().async_call(
        _hass(entry),
        llm.ToolInput("MaticGetPlanReadiness", {"plan": "saved"}),
        _context(),
    )
    assert result.data["status"] == "needs_confirmation"
    assert result.data["areas"] == [{"name": "Rug", "status": "needs_confirmation"}]
    assert result.data["can_preview"] is False
    assert "can_run" not in result.data
    manager.planning.preview.assert_not_called()


async def test_plan_readiness_requires_current_administrator() -> None:
    with pytest.raises(HomeAssistantError, match="administrator"):
        await MaticGetPlanReadinessTool().async_call(
            _hass(_entry(), user=SimpleNamespace(is_admin=False)),
            llm.ToolInput("MaticGetPlanReadiness", {}),
            _context(),
        )


async def test_plan_tool_previews_custom_areas_in_run_order(hass) -> None:
    floor_plan = FloorPlan(
        4,
        "partition",
        b"partition",
        (
            Room("kitchen", "Kitchen", "kitchen", b"kitchen", ((0, 0), (1, 0), (1, 1))),
            Room("study", "Study", "study", b"study", ((1, 0), (2, 0), (2, 1))),
        ),
    )
    manager = memory_manager(hass)
    serial = "synthetic-serial"
    await manager.catalog.async_save_area(serial, "rug", saved_area(floor_plan, "Rug"))
    await manager.catalog.async_save_area(serial, "mat", saved_area(floor_plan, "Mat"))
    await manager.catalog.async_save_plan(
        serial,
        "mixed",
        {
            "name": "Mixed",
            "enabled": True,
            "run_behavior": "ordered",
            "rooms": [
                {
                    "room_id": "kitchen",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "quick",
                },
                {
                    "room_id": "study",
                    "cleaning_mode": "vacuum_and_mop",
                    "coverage_setting": "heavy_duty",
                },
            ],
            "entries": [
                _area_entry("rug"),
                {"kind": "room", "room_id": "kitchen"},
                {"kind": "room", "room_id": "study"},
                _area_entry("mat", "vacuum_and_mop"),
            ],
        },
    )
    await manager.catalog.async_save_plan(
        serial,
        "spots",
        {
            "name": "Spots",
            "rooms": [],
            "entries": [_area_entry("mat"), _area_entry("rug")],
        },
        select=False,
    )
    await manager.catalog.async_save_plan(
        serial,
        "rooms",
        {
            "name": "Rooms",
            "rooms": [
                {
                    "room_id": "kitchen",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "quick",
                }
            ],
        },
        select=False,
    )
    await manager.catalog.async_save_plan(
        serial,
        "smart-rooms",
        {
            "name": "Smart Stop rooms",
            "finish_current_room": True,
            "rooms": [
                {
                    "room_id": "kitchen",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "quick",
                },
                {
                    "room_id": "study",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "quick",
                },
            ],
        },
        select=False,
    )
    entry = _entry(floor_plan=floor_plan)
    entry.runtime_data.cleaning_plans = manager
    hass = _hass(entry)
    tool = MaticGetPlanTool()

    async def plan_preview(plan: str) -> dict[str, Any]:
        result = await tool.async_call(
            hass, llm.ToolInput(tool.name, {"plan": plan}), _context()
        )
        return result.data

    mixed = await plan_preview("mixed")
    assert "runnable" not in mixed
    # Each area is a pass of its own; the rooms between them share one.
    assert mixed["settings_boundary_count"] == 2
    assert mixed["legs"][0] == _area_leg(
        1, "rug", "Rug", "vacuum", "firmware_may_touch_dock"
    )
    rooms_leg = mixed["legs"][1]
    assert rooms_leg["leg"] == 2
    assert [room["id"] for room in rooms_leg["rooms"]] == ["kitchen", "study"]
    assert [room["cleaning_mode"] for room in rooms_leg["rooms"]] == [
        "vacuum",
        "vacuum_and_mop",
    ]
    assert rooms_leg["rooms"][0]["cadence_reasons"] == []
    assert rooms_leg["cleaning_mode"] == "mixed"
    assert rooms_leg["coverage_setting"] == "mixed"
    assert rooms_leg["dock_between_rooms"] == "firmware_resource_servicing_possible"
    assert rooms_leg["handoff_after_leg"] == "firmware_may_touch_dock"
    assert mixed["legs"][2] == _area_leg(3, "mat", "Mat", "vacuum_and_mop", "final_leg")
    assert not _INTERNAL_TERMS.search(json.dumps(mixed["legs"][0]["custom_area"]))

    spots = await plan_preview("spots")
    assert "runnable" not in spots
    assert spots["settings_boundary_count"] == 1
    assert spots["legs"] == [
        _area_leg(1, "mat", "Mat", "vacuum", "firmware_may_touch_dock"),
        _area_leg(2, "rug", "Rug", "vacuum", "final_leg"),
    ]

    # Room-only plans keep their original shape.
    rooms_only = await plan_preview("rooms")
    assert "runnable" not in rooms_only
    assert [leg["rooms"][0]["id"] for leg in rooms_only["legs"]] == ["kitchen"]

    # Smart Stop ends the shared mission early instead of splitting it.
    smart_rooms = await plan_preview("smart-rooms")
    assert smart_rooms["settings_boundary_count"] == 0
    assert [[room["id"] for room in leg["rooms"]] for leg in smart_rooms["legs"]] == [
        ["kitchen", "study"]
    ]

    # A redrawn map or a deleted area stops the preview with its reason.
    areas = manager.repository.robot(serial)["areas"]
    areas["mat"]["map_binding"] = binding_for_area(
        FloorPlan(5, "partition", b"partition", floor_plan.rooms),
        areas["mat"]["circles"],
    )
    for plan in ("mixed", "spots"):
        with pytest.raises(HomeAssistantError) as err:
            await plan_preview(plan)
        assert err.value.translation_key == "llm_plan_unavailable"
        assert "not on this map" in str(err.value)
    areas.pop("mat")
    with pytest.raises(HomeAssistantError) as err:
        await plan_preview("mixed")
    assert err.value.translation_key == "llm_plan_unavailable"
    assert "custom area is missing" in str(err.value)
