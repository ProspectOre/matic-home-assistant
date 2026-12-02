"""Transient one-time entries use the saved-plan admission and stop policy."""

from __future__ import annotations

import time
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ServiceValidationError

from custom_components.matic_robot.area_binding import binding_for_area
from custom_components.matic_robot.area_binding_formats import AREA_SCHEMA_VERSION
from custom_components.matic_robot.plan_model import (
    plan_area_fingerprint,
    plan_floor_token,
)
from custom_components.matic_robot.robot_commands import CleanPlanArea, RobotCommands
from custom_components.matic_robot.run_stop_policy import ManagedStopPolicy
from custom_components.matic_robot.service_option_sequence import (
    option_sequence_request,
    resolve_option_sequence,
)
from tests.entity_test_support import _entry as entity_entry
from tests.plans.fakes import memory_manager
from tests.service_fakes import area_binding, area_floor_plan


def _entry(floor_plan) -> SimpleNamespace:
    return SimpleNamespace(
        entry_id="transient-entry",
        runtime_data=SimpleNamespace(
            slam_map=SimpleNamespace(mission_identity="mission-current")
        ),
    )


def test_transient_room_uses_managed_preview_and_keeps_smart_stop(
    hass: HomeAssistant,
) -> None:
    manager = memory_manager(hass)
    floor_plan = area_floor_plan()
    entry = _entry(floor_plan)
    room = floor_plan.rooms[0]
    result = resolve_option_sequence(
        manager,
        "serial",
        entry,
        floor_plan,
        {room.id: room.name},
        {
            "entries": [
                {
                    "room": room.id,
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                    "smart_stop": True,
                    "smart_stop_threshold": 72,
                }
            ],
            "return_to_base": True,
        },
        plan_id="__matic_manual_room_sequence_1__",
        user_id="alice",
    )

    assert result["preview"]["rooms"][0]["room_id"] == room.id
    policy = ManagedStopPolicy.from_plan(result["plan"])
    assert policy.for_target({"kind": "room", "id": room.id, "name": room.name}) == (
        True,
        72,
    )
    assert "__matic_manual_room_sequence_1__" not in manager.catalog.plans("serial")


def test_transient_area_review_is_not_catalog_data_and_disappears_after_restart(
    hass: HomeAssistant,
) -> None:
    manager = memory_manager(hass)
    floor_plan = area_floor_plan()
    entry = _entry(floor_plan)
    area_ref = "r" * 43
    manager.transient_area_reviews[area_ref] = {
        "entry_id": entry.entry_id,
        "serial_number": "serial",
        "user_id": "alice",
        "floor_token": plan_floor_token(floor_plan),
        "map_identity": "mission-current",
        "map_binding": area_binding(floor_plan),
        "name": "Desk",
        "circles": [{"x": 1.0, "y": 2.0, "radius": 0.35}],
        "outline": None,
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
        "expires_at": time.monotonic() + 300,
        "consumed": False,
    }
    request = {
        "entries": [
            {
                "area_ref": area_ref,
                "name": "Desk",
                "cleaning_mode": "vacuum",
                "coverage_setting": "standard",
                "smart_stop": True,
            }
        ],
        "return_to_base": True,
    }
    with pytest.raises(ServiceValidationError, match="Review the custom area again"):
        resolve_option_sequence(
            manager,
            "serial",
            entry,
            floor_plan,
            {room.id: room.name for room in floor_plan.rooms},
            request,
            plan_id="__matic_manual_room_sequence_wrong_user__",
            user_id="mallory",
        )

    result = resolve_option_sequence(
        manager,
        "serial",
        entry,
        floor_plan,
        {room.id: room.name for room in floor_plan.rooms},
        request,
        plan_id="__matic_manual_room_sequence_2__",
        user_id="alice",
    )
    area_id = result["preview"]["entries"][0]["area_id"]
    assert result["preview"]["entries"][0]["name"] == "Desk"
    assert ManagedStopPolicy.from_plan(result["plan"]).for_target(
        {"kind": "area", "id": area_id, "name": "Desk"}
    ) == (True, None)
    assert area_id not in manager.catalog.areas("serial")

    restarted = memory_manager(hass)
    assert restarted.catalog.transient_definitions.area("serial", area_id) is None
    assert area_id not in restarted.catalog.areas("serial")


def test_one_time_sequence_previews_a_room_and_transient_area_together(
    hass: HomeAssistant,
) -> None:
    manager = memory_manager(hass)
    floor_plan = _area_floor_plan()
    entry = _entry(floor_plan)
    room = floor_plan.rooms[0]
    area_ref = "m" * 43
    manager.transient_area_reviews[area_ref] = {
        "entry_id": entry.entry_id,
        "serial_number": "serial",
        "user_id": "alice",
        "floor_token": plan_floor_token(floor_plan),
        "map_identity": "mission-current",
        "map_binding": _area_binding(floor_plan),
        "schema_version": AREA_SCHEMA_VERSION,
        "name": "Desk",
        "circles": [{"x": 1.0, "y": 2.0, "radius": 0.35}],
        "outline": None,
        "cleaning_mode": "mop",
        "coverage_setting": "heavy_duty",
        "expires_at": time.monotonic() + 300,
        "consumed": False,
    }

    result = resolve_option_sequence(
        manager,
        "serial",
        entry,
        floor_plan,
        {item.id: item.name for item in floor_plan.rooms},
        {
            "entries": [
                {
                    "room": room.id,
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                },
                {
                    "area_ref": area_ref,
                    "name": "Desk",
                    "cleaning_mode": "mop",
                    "coverage_setting": "heavy_duty",
                },
            ],
            "return_to_base": True,
        },
        plan_id="__matic_manual_room_sequence_mixed__",
        user_id="alice",
    )

    preview = result["preview"]
    area_id = preview["entries"][1]["area_id"]
    assert [item["kind"] for item in preview["entries"]] == ["room", "area"]
    assert preview["entries"][0]["room_id"] == room.id
    assert preview["entries"][1]["name"] == "Desk"
    assert preview["mission_boundaries"] == [1]
    assert result["plan"]["entries"][1]["area_id"] == area_id
    assert area_id not in manager.catalog.areas("serial")


def test_legacy_rooms_and_option_entries_share_one_preview_fingerprint(
    hass: HomeAssistant,
) -> None:
    manager = memory_manager(hass)
    floor_plan = _area_floor_plan()
    entry = _entry(floor_plan)
    entry.runtime_data.cleaning_mode = "mop"
    entry.runtime_data.coverage_setting = "heavy_duty"
    room = floor_plan.rooms[0]
    legacy = option_sequence_request(
        {"rooms": [{"room": room.id}], "use_room_schedule": True}, entry
    )
    option = option_sequence_request(
        {
            "entries": [
                {
                    "room": room.id,
                    "cleaning_mode": "mop",
                    "coverage_setting": "heavy_duty",
                    "smart_stop": False,
                    "smart_stop_threshold": 50,
                }
            ],
            "use_room_schedule": True,
        },
        entry,
    )
    assert legacy == option

    previews = [
        resolve_option_sequence(
            manager,
            "serial",
            entry,
            floor_plan,
            {room.id: room.name},
            request,
            plan_id=f"__matic_manual_room_sequence_{index}__",
            user_id="alice",
        )["preview"]
        for index, request in enumerate((legacy, option), start=1)
    ]
    assert previews[0]["preview_token"] == previews[1]["preview_token"]
    assert previews[0]["rooms"] == previews[1]["rooms"]
    assert previews[0]["entries"] == previews[1]["entries"]


async def test_restart_lost_transient_outline_refuses_motion_without_completion_credit(
    hass: HomeAssistant,
) -> None:
    entry = entity_entry()
    previous = memory_manager(hass)
    entry.runtime_data.cleaning_plans = previous
    floor_plan = entry.runtime_data.session.floor.value
    circles = [{"x": 1.0, "y": 2.0, "radius": 0.35}]
    area = {
        "schema_version": AREA_SCHEMA_VERSION,
        "name": "Unsent draft",
        "circles": circles,
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
        "map_binding": binding_for_area(floor_plan, circles),
    }
    area_id = "__transient_area_lost_after_restart"
    previous.catalog.transient_definitions.register(
        "synthetic-serial",
        "__matic_manual_room_sequence_9__",
        {"rooms": [], "entries": []},
        {area_id: {"id": area_id, **area}},
    )
    fingerprint = plan_area_fingerprint(area)

    # A new manager represents the post-restart process: no outline cache or
    # durable custom area exists, so the interrupted leg cannot be resumed.
    restarted = memory_manager(hass)
    entry.runtime_data.cleaning_plans = restarted
    command = CleanPlanArea(
        area_id=area_id,
        fingerprint=fingerprint,
        cleaning_mode="vacuum",
        coverage="standard",
        motion_token=restarted.control.begin_managed_motion("synthetic-serial"),
        session_id=UUID("33333333-3333-4333-8333-333333333333"),
        floor_token=plan_floor_token(floor_plan),
    )
    client = entry.runtime_data.session.client
    client.async_start_custom_coverage = AsyncMock()

    with pytest.raises(ServiceValidationError) as error:
        await RobotCommands(hass, entry, None).async_start_plan_leg(command)

    assert error.value.translation_key == "plan_area_missing"
    client.async_start_custom_coverage.assert_not_awaited()
    assert restarted.repository.last_run("synthetic-serial") is None
