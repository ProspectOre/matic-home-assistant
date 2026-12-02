"""Command admission and validation for saved custom-area plan entries."""

from __future__ import annotations

from dataclasses import replace
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError

from custom_components.matic_robot.area_binding import binding_for_area
from custom_components.matic_robot.area_binding_formats import AREA_SCHEMA_VERSION
from custom_components.matic_robot.client.commands import CleaningMode, CoverageSetting
from custom_components.matic_robot.client.exceptions import (
    CoverageGuardError,
    CoverageGuardReason,
    MaticError,
)
from custom_components.matic_robot.plan_model import (
    plan_area_fingerprint,
    plan_floor_token,
)
from custom_components.matic_robot.robot_commands import CleanPlanArea, RobotCommands
from tests.entity_test_support import _entry
from tests.plans.fakes import memory_manager

# Plan custom areas -----------------------------------------------------------

_AREA_SESSION = "55555555-5555-4555-8555-555555555555"


def _plan_area_vacuum(hass, area: dict | None = None):
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    entry.runtime_data.session.client.async_start_custom_coverage = AsyncMock()
    floor = entry.runtime_data.session.floor.value
    saved = area or {
        "schema_version": AREA_SCHEMA_VERSION,
        "name": "Rug",
        "circles": [{"x": 1.0, "y": 2.0, "radius": 0.35}],
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
        "map_binding": binding_for_area(floor, [{"x": 1.0, "y": 2.0, "radius": 0.35}]),
    }
    manager.repository.robot("synthetic-serial")["areas"]["rug"] = saved
    token = manager.control.begin_managed_motion("synthetic-serial")
    command = CleanPlanArea(
        area_id="rug",
        fingerprint=plan_area_fingerprint(saved),
        cleaning_mode="vacuum_and_mop",
        coverage="heavy_duty",
        motion_token=token,
        session_id=UUID(_AREA_SESSION),
        floor_token=plan_floor_token(floor),
    )
    return entry, manager, RobotCommands(hass, entry, None), command


async def test_one_time_area_dispatches_from_the_run_without_a_saved_area(hass) -> None:
    entry, manager, commands, command = _plan_area_vacuum(hass)
    area = manager.repository.robot("synthetic-serial")["areas"].pop("rug")
    manager.catalog.transient_definitions.register(
        "synthetic-serial", "once", {}, {"rug": area}
    )
    await commands.async_start_plan_leg(command)
    kwargs = entry.runtime_data.session.client.async_start_custom_coverage.await_args
    assert kwargs.args[1] == [(1.0, 2.0, 0.35)]
    assert "rug" not in manager.catalog.areas("synthetic-serial")


async def test_plan_area_command_starts_its_owned_custom_coverage(hass) -> None:
    entry, manager, commands, command = _plan_area_vacuum(hass)
    client = entry.runtime_data.session.client

    await commands.async_start_plan_leg(command)

    client.async_start_custom_coverage.assert_awaited_once()
    call = client.async_start_custom_coverage.await_args
    assert call.args[0] is entry.runtime_data.session.floor.value
    assert call.args[1] == [(1.0, 2.0, 0.35)]
    assert call.kwargs["cleaning_mode"] is CleaningMode.BOTH
    assert call.kwargs["coverage_setting"] is CoverageSetting.HEAVY_DUTY
    assert str(call.kwargs["session_id"]) == _AREA_SESSION
    entry.runtime_data.session.heartbeat.async_request_refresh.assert_awaited()
    # The dispatch check is the transport's last word before the bytes go out.
    require_current = call.kwargs["require_current"]
    require_current()
    manager.control.cancellation_event("synthetic-serial").set()
    with pytest.raises(HomeAssistantError) as stopped:
        require_current()
    assert stopped.value.translation_key == "coverage_stopped_before_start"
    entry.runtime_data.slam_map.floor_plan_is_current.return_value = False
    with pytest.raises(ServiceValidationError, match="room map"):
        require_current()


@pytest.mark.parametrize(
    ("change", "translation_key"),
    [
        ("deleted", "plan_area_missing"),
        ("corrupt", "plan_area_missing"),
        ("redrawn", "area_map_changed"),
        ("other_map", "area_map_changed"),
        # The binding check reads the circles, so a broken one fails it.
        ("bad_circle", "area_map_changed"),
        ("stale_floor", "room_plan_unavailable"),
    ],
)
async def test_plan_area_command_rechecks_the_area_before_starting(
    hass, change, translation_key
) -> None:
    entry, manager, commands, command = _plan_area_vacuum(hass)
    areas = manager.repository.robot("synthetic-serial")["areas"]
    floor = entry.runtime_data.session.floor.value
    if change == "deleted":
        areas.pop("rug")
    elif change == "corrupt":
        areas["rug"] = "corrupt"
    elif change == "redrawn":
        areas["rug"]["circles"][0]["x"] = 1.5
    elif change == "other_map":
        areas["rug"]["map_binding"] = binding_for_area(
            replace(floor, mission_id=floor.mission_id + 1), areas["rug"]["circles"]
        )
        command = replace(command, fingerprint=plan_area_fingerprint(areas["rug"]))
    elif change == "bad_circle":
        areas["rug"]["circles"] = [{"x": "left", "y": 2.0, "radius": 0.35}]
        command = replace(command, fingerprint=plan_area_fingerprint(areas["rug"]))
    else:
        command = replace(command, floor_token="0" * 64)

    with pytest.raises(ServiceValidationError) as raised:
        await commands.async_start_plan_leg(command)

    assert raised.value.translation_key == translation_key
    entry.runtime_data.session.client.async_start_custom_coverage.assert_not_awaited()


@pytest.mark.parametrize(
    ("error", "expected", "translation_key"),
    [
        (
            CoverageGuardError(CoverageGuardReason.NATIVE_SESSION_ACTIVE),
            ServiceValidationError,
            CoverageGuardReason.NATIVE_SESSION_ACTIVE.value,
        ),
        (MaticError("offline"), HomeAssistantError, "robot_command_failed"),
        (ValueError("encode"), HomeAssistantError, "robot_command_failed"),
    ],
)
async def test_plan_area_command_translates_start_failures(
    hass, error, expected, translation_key
) -> None:
    entry, _manager, commands, command = _plan_area_vacuum(hass)
    client = entry.runtime_data.session.client
    client.async_start_custom_coverage.side_effect = error

    with pytest.raises(expected) as raised:
        await commands.async_start_plan_leg(command)

    assert raised.value.translation_key == translation_key
    assert raised.value.__cause__ is error
    entry.runtime_data.session.heartbeat.async_request_refresh.assert_not_awaited()
