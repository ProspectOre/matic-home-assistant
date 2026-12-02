"""Migration of saved plans from plan-wide to per-entry Smart Stop."""

from __future__ import annotations

from copy import deepcopy
from unittest.mock import AsyncMock

from custom_components.matic_robot import plan_state
from custom_components.matic_robot.plan_records import stored_last_run
from custom_components.matic_robot.plans import CleaningPlanManager


def _legacy_robot() -> dict:
    return {
        "plans": {
            "legacy": {
                "name": "Legacy",
                "finish_current_room": True,
                "finish_current_room_threshold": 80,
                "rooms": [
                    {"room_id": "room-a"},
                    {"room_id": "room-b", "smart_stop": False},
                ],
                "entries": [{"kind": "area", "area_id": "area-a"}],
                "other": "kept",
            },
            "disabled": {
                "finish_current_room": False,
                "finish_current_room_threshold": 25,
                "rooms": [{"room_id": "room-c"}],
                "entries": [{"kind": "area", "area_id": "area-b"}],
            },
        },
        "last_run": {
            "run_id": "run-old",
            "plan_id": "legacy",
            "outcome": "running",
            "finish_current_room": True,
            "finish_current_room_threshold": 70,
            "recovery_checkpoint": {
                "version": 1,
                "finish_current_room": True,
                "finish_current_room_threshold": 70,
            },
        },
    }


def test_parse_migrates_saved_plans_once_and_preserves_run_checkpoint() -> None:
    robot = _legacy_robot()

    assert plan_state.parse_robot(robot) is True

    assert robot["plans"]["legacy"] == {
        "name": "Legacy",
        "rooms": [
            {"room_id": "room-a", "smart_stop": True, "smart_stop_threshold": 80},
            {"room_id": "room-b", "smart_stop": False, "smart_stop_threshold": 80},
        ],
        "entries": [{"kind": "area", "area_id": "area-a", "smart_stop": True}],
        "other": "kept",
    }
    assert robot["plans"]["disabled"] == {
        "rooms": [
            {"room_id": "room-c", "smart_stop": False, "smart_stop_threshold": 25}
        ],
        "entries": [{"kind": "area", "area_id": "area-b", "smart_stop": False}],
    }
    run = stored_last_run(robot)
    assert run is not None and run.checkpoint is not None
    assert run.checkpoint.finish_current_room is True
    assert run.checkpoint.finish_current_room_threshold == 70
    assert robot["last_run"]["finish_current_room"] is True
    assert (
        robot["last_run"]["recovery_checkpoint"]["finish_current_room_threshold"] == 70
    )

    migrated = deepcopy(robot)
    plan_state.parse_robot(robot)
    assert robot["plans"] == migrated["plans"]


async def test_loading_persists_plan_migration_without_other_repairs(hass) -> None:
    robot = _legacy_robot()
    robot.pop("last_run")
    manager = CleaningPlanManager(hass)
    manager.repository.store.async_load = AsyncMock(
        return_value={"robots": {"serial": robot}}
    )
    manager.repository.async_save_loaded = AsyncMock()

    await manager.async_load()

    manager.repository.async_save_loaded.assert_awaited_once_with()
    assert (
        "finish_current_room"
        not in manager.repository.robot("serial")["plans"]["legacy"]
    )
    assert (
        manager.repository.robot("serial")["plans"]["legacy"]["rooms"][0]["smart_stop"]
        is True
    )
