"""Plan workspace projects per-entry Smart Stop preferences."""

from __future__ import annotations

import json
from http import HTTPStatus

import pytest
from homeassistant.exceptions import Unauthorized

from custom_components.matic_robot.http import (
    PLANS_API_URL,
    PRIVATE_NO_STORE_HEADERS,
    plans_api_url,
)
from custom_components.matic_robot.plan_model import (
    plan_floor_token,
    room_cadence_identity,
)
from custom_components.matic_robot.plan_views import MaticPlansView
from custom_components.matic_robot.room_sequence import saved_plan_preview_token
from tests.test_slam_scene import _entry, _hass, _request, _runtime


@pytest.mark.parametrize("quiet", [False, True])
async def test_plan_workspace_lists_saved_plans_and_current_rooms(quiet) -> None:
    override = {"tiptoe": True} if quiet else {}
    runtime = _runtime()
    runtime.cleaning_plans.catalog.plans.return_value = {
        "weekday": {
            "name": "Weekday",
            "enabled": True,
            "run_behavior": "intelligent",
            "rooms": [
                {
                    "room_id": "room-1",
                    "cleaning_mode": "vacuum_and_mop",
                    "coverage_setting": "standard",
                    "smart_stop": True,
                    "smart_stop_threshold": 60,
                    **override,
                }
            ],
            "room_order": ["room-1"],
            "return_to_base": False,
        }
    }
    runtime.cleaning_plans.history.snapshot.return_value = {"selected_plan": "weekday"}
    kitchen = {
        "room_id": "room-1",
        "name": "Kitchen",
        "cleaning_mode": "vacuum_and_mop",
        "coverage_setting": "standard",
        **override,
        "cadence": {"mop_due": False, "coverage_due": False},
    }
    runtime.cleaning_plans.planning.preview.return_value = {
        "rooms": [kitchen],
        "entries": [{"kind": "room", **kitchen}],
    }
    runtime.cleaning_plans.planning.preview.side_effect = None
    hass = _hass(_entry(runtime))
    view = MaticPlansView()
    preview_token = saved_plan_preview_token(
        runtime.cleaning_plans.planning.preview.return_value,
        entry_id="entry",
        floor_token=plan_floor_token(runtime.session.floor.value),
        room_identities={
            room.id: room_cadence_identity(runtime.session.floor.value, room.id)
            for room in runtime.session.floor.value.rooms
        },
    )

    response = await view.get(_request(hass), "entry")

    assert response.status == HTTPStatus.OK
    assert (
        response.headers["Cache-Control"] == PRIVATE_NO_STORE_HEADERS["Cache-Control"]
    )
    assert json.loads(response.body) == {
        "occupancy_choices": [],
        "entry_id": "entry",
        "cleaning_defaults": {
            "cleaning_mode": "vacuum_and_mop",
            "coverage_setting": "standard",
        },
        "floor_token": plan_floor_token(runtime.session.floor.value),
        "rooms": [{"room_id": "room-1", "name": "Kitchen"}],
        "plans": [
            {
                "id": "weekday",
                "name": "Weekday",
                "enabled": True,
                "run_behavior": "intelligent",
                "rooms": [
                    {
                        "room_id": "room-1",
                        "cleaning_mode": "vacuum_and_mop",
                        "coverage_setting": "standard",
                        "smart_stop": True,
                        "smart_stop_threshold": 60,
                        **override,
                    }
                ],
                "room_order": ["room-1"],
                "entries": [{"kind": "room", "room_id": "room-1"}],
                "return_to_base": False,
                "occupancy_aware": False,
                "occupancy_sensors": {},
                "next_run_preview": {
                    "entries": [
                        {
                            "kind": "room",
                            "room_id": "room-1",
                            "name": "Kitchen",
                            "cleaning_mode": "vacuum_and_mop",
                            "coverage_setting": "standard",
                            "smart_stop": True,
                            "smart_stop_threshold": 60,
                            **override,
                            "cadence_reasons": [],
                        }
                    ],
                    "mission_boundaries": [],
                    "preview_token": preview_token,
                    "blocker": None,
                },
                "next_run_estimate_seconds": None,
            }
        ],
        "selected_plan": "weekday",
    }
    assert plans_api_url("entry") == PLANS_API_URL.format(entry_id="entry")
    with pytest.raises(Unauthorized):
        await view.get(_request(hass, admin=False), "entry")


async def test_preview_token_covers_area_smart_stop(hass) -> None:
    from custom_components.matic_robot.room_sequence import saved_plan_preview_token
    from tests.test_plan_entries import ROOM_MAP, SERIAL, _floor, _mixed_manager

    floor = _floor()
    manager = await _mixed_manager(hass, floor)
    token_inputs = {
        "entry_id": "entry",
        "floor_token": plan_floor_token(floor),
        "room_identities": {},
    }
    before = manager.planning.preview(SERIAL, ROOM_MAP, "mixed", floor_plan=floor)
    plan = manager.catalog.plan(SERIAL, "mixed")
    plan.pop("id")
    plan["entries"] = [
        {**entry, "smart_stop": True} if entry.get("area_id") == "rug" else entry
        for entry in plan["entries"]
    ]
    await manager.catalog.async_save_plan(SERIAL, "mixed", plan)
    changed = manager.planning.preview(SERIAL, ROOM_MAP, "mixed", floor_plan=floor)
    assert changed["smart_stop_entries"]["areas"] == ["rug"]
    assert saved_plan_preview_token(
        changed, **token_inputs
    ) != saved_plan_preview_token(before, **token_inputs)
