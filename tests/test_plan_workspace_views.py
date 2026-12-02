"""Tests for Matic Map plan workspace views."""

from __future__ import annotations

import json
from dataclasses import replace
from http import HTTPStatus
from unittest.mock import MagicMock, patch

from custom_components.matic_robot.area_binding import (
    binding_for_area,
)
from custom_components.matic_robot.client.commands import CleaningMode, CoverageSetting
from custom_components.matic_robot.client.models import (
    Room,
)
from custom_components.matic_robot.plan_model import (
    CadenceProgressUnverifiedError,
    RoomSequenceLimitError,
    plan_floor_token,
    room_cadence_identity,
)
from custom_components.matic_robot.plan_views import (
    MaticPlansView,
)
from custom_components.matic_robot.plans import CleaningPlanManager
from custom_components.matic_robot.room_sequence import saved_plan_preview_token
from tests.plans.fakes import memory_manager, saved_area
from tests.scene_view_fixtures import (
    _area_entry,
    _entry,
    _floor_plan,
    _hass,
    _request,
    _runtime,
)


async def test_plan_workspace_explains_legacy_room_limit() -> None:
    runtime = _runtime()
    runtime.cleaning_plans.catalog.plans.return_value = {
        "legacy": {
            "name": "Legacy",
            "enabled": True,
            "run_behavior": "ordered",
            "rooms": [
                {
                    "room_id": "room-1",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                }
            ],
            "room_order": ["room-1"],
        }
    }
    runtime.cleaning_plans.planning.preview.side_effect = RoomSequenceLimitError(
        "A plan can include at most 100 rooms"
    )
    runtime.cleaning_plans.history.next_run_estimate_seconds = MagicMock(
        return_value=1980
    )
    hass = _hass(_entry(runtime))

    response = await MaticPlansView().get(_request(hass), "entry")

    plan = json.loads(response.body)["plans"][0]
    assert plan["next_run_preview"] == {
        "entries": [],
        "mission_boundaries": [],
        "blocker": "plan_room_limit",
    }
    assert plan["next_run_estimate_seconds"] is None
    runtime.cleaning_plans.history.next_run_estimate_seconds.assert_not_called()


async def test_plan_workspace_projects_saved_and_shared_cadence_state() -> None:
    runtime = _runtime()
    runtime.cleaning_plans.cadence.shared_cadence_delete_token = MagicMock(
        return_value="d" * 64
    )
    runtime.cleaning_plans.catalog.plans.return_value = {
        "weekday": {
            "rooms": [
                {
                    "room_id": "room-1",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                }
            ]
        }
    }
    runtime.cleaning_plans.cadence.cadence_editor_state = MagicMock(
        return_value={
            "cadence": {"scope": "plan", "mop_every_n": 3},
            "cadence_progress": {"mop": 2},
            "cadence_reasons": ["mop_due"],
        }
    )

    response = await MaticPlansView().get(_request(_hass(_entry(runtime))), "entry")

    payload = json.loads(response.body)
    assert payload["plans"][0]["rooms"][0] == {
        "room_id": "room-1",
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
        "smart_stop": False,
        "smart_stop_threshold": 50,
        "cadence": {"scope": "plan", "mop_every_n": 3},
        "cadence_progress": {"mop": 2},
        "cadence_reasons": ["mop_due"],
    }
    assert payload["rooms"][0] == {
        "room_id": "room-1",
        "name": "Kitchen",
        "shared_cadence_delete_token": "d" * 64,
        "shared_cadence": {"scope": "plan", "mop_every_n": 3},
        "shared_cadence_progress": {"mop": 2},
        "shared_cadence_reasons": ["mop_due"],
    }
    assert runtime.cleaning_plans.cadence.cadence_editor_state.call_count == 2
    saved_call, shared_call = (
        runtime.cleaning_plans.cadence.cadence_editor_state.call_args_list
    )
    assert saved_call.kwargs["use_shared_schedule"] is False
    assert shared_call.kwargs["use_shared_schedule"] is True
    assert saved_call.kwargs["floor_token"] == shared_call.kwargs["floor_token"]
    assert saved_call.kwargs["identity"] == shared_call.kwargs["identity"]
    runtime.cleaning_plans.cadence.shared_cadence_delete_token.assert_called_once_with(
        "synthetic-serial", "room-1"
    )


async def test_plan_workspace_preserves_invalid_cadence_reasons_and_other_rooms() -> (
    None
):
    runtime = _runtime()
    room = {
        "room_id": "room-1",
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
        "smart_stop": False,
        "smart_stop_threshold": 50,
    }
    runtime.cleaning_plans.catalog.plans.return_value = {
        "legacy": {"rooms": [room]},
        "unconfigured": {"rooms": [room]},
    }
    invalid = {
        "cadence": None,
        "cadence_progress": None,
        "cadence_reasons": ["invalid_cadence_policy"],
    }

    def cadence_state(_serial, plan_id, *_args, use_shared_schedule=False, **_kwargs):
        if plan_id == "legacy" or use_shared_schedule:
            return invalid
        return {"cadence": None}

    runtime.cleaning_plans.cadence.cadence_editor_state = MagicMock(
        side_effect=cadence_state
    )
    request_hass = _hass(_entry(runtime))

    response = await MaticPlansView().get(_request(request_hass), "entry")

    payload = json.loads(response.body)
    assert response.status == HTTPStatus.OK
    assert payload["plans"][0]["rooms"][0]["cadence_reasons"] == [
        "invalid_cadence_policy"
    ]
    assert payload["plans"][1]["rooms"][0] == room
    assert payload["rooms"][0]["shared_cadence_reasons"] == ["invalid_cadence_policy"]


async def test_plan_workspace_projects_malformed_persisted_cadence_safely(hass) -> None:
    runtime = _runtime()
    floor_plan = runtime.session.floor.value
    assert floor_plan is not None
    runtime.session.floor.value = replace(
        floor_plan,
        rooms=(
            *floor_plan.rooms,
            Room(
                "room-2",
                "Office",
                "protocol-2",
                b"room-2",
                ((1.0, 0.0), (1.3, 0.0), (1.3, 0.3), (1.0, 0.3)),
            ),
        ),
    )
    manager = CleaningPlanManager(hass)
    robot = manager.repository.robot("synthetic-serial")
    robot["plans"] = {
        "invalid-private": {
            "name": "Invalid private cadence",
            "rooms": [
                {
                    "room_id": "room-1",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                    "cadence": {"do_mop_next": True},
                }
            ],
        },
        "healthy": {
            "name": "Healthy plan",
            "rooms": [
                {
                    "room_id": "room-2",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                }
            ],
        },
    }
    robot["shared_room_cadence"]["room-2"] = {
        "policy": {
            "coverage_every_n": 2,
            "periodic_coverage_setting": [],
        },
        "progress": {"mop": 0, "coverage": 1},
    }
    runtime.cleaning_plans = manager
    request_hass = _hass(_entry(runtime))

    response = await MaticPlansView().get(_request(request_hass), "entry")

    payload = json.loads(response.body)
    plans = {plan["id"]: plan for plan in payload["plans"]}
    assert response.status == HTTPStatus.OK
    assert plans["invalid-private"]["rooms"][0]["cadence_reasons"] == [
        "invalid_cadence_policy"
    ]
    assert plans["healthy"]["rooms"][0]["room_id"] == "room-2"
    assert payload["rooms"][1]["shared_cadence_reasons"] == ["invalid_cadence_policy"]


async def test_plan_workspace_projects_read_only_policy_preview_and_boundaries(
    monkeypatch,
) -> None:
    monkeypatch.setattr(
        "custom_components.matic_robot.plan_model.leg_groups",
        lambda rooms, **_kwargs: [[room] for room in rooms],
    )
    runtime = _runtime()
    runtime.cleaning_plans.catalog.plans.return_value = {
        "weekday": {
            "rooms": [
                {
                    "room_id": "room-1",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                },
                {
                    "room_id": "room-2",
                    "cleaning_mode": "vacuum_and_mop",
                    "coverage_setting": "quick",
                },
            ],
            "room_order": ["room-1", "room-2"],
        }
    }
    runtime.session.floor.value = replace(
        runtime.session.floor.value,
        rooms=(
            *runtime.session.floor.value.rooms,
            Room(
                "room-2",
                "Study",
                "protocol-2",
                b"room-2",
                ((0.4, 0.0), (0.7, 0.0), (0.7, 0.3), (0.4, 0.3)),
            ),
        ),
    )
    runtime.slam_map.floor_plan_is_current.return_value = True
    preview_rooms = [
        {
            "room_id": "room-2",
            "name": "Study",
            "cleaning_mode": "vacuum_and_mop",
            "coverage_setting": "heavy_duty",
            "cadence": {"mop_due": True, "coverage_due": True},
        },
        {
            "room_id": "room-1",
            "name": "Kitchen",
            "cleaning_mode": "vacuum",
            "coverage_setting": "standard",
            "cadence": {"mop_due": False, "coverage_due": False},
        },
    ]
    preview_result = {
        "rooms": preview_rooms,
        "entries": [{"kind": "room", **room} for room in preview_rooms],
    }
    runtime.cleaning_plans.planning.preview.return_value = preview_result
    runtime.cleaning_plans.planning.preview.side_effect = None
    runtime.cleaning_plans.history.next_run_estimate_seconds = MagicMock(
        return_value=1980
    )
    request_hass = _hass(_entry(runtime))
    view = MaticPlansView()
    preview_token = saved_plan_preview_token(
        preview_result,
        entry_id="entry",
        floor_token=plan_floor_token(runtime.session.floor.value),
        room_identities={
            room.id: room_cadence_identity(runtime.session.floor.value, room.id)
            for room in runtime.session.floor.value.rooms
        },
    )

    first = await view.get(_request(request_hass), "entry")
    second = await view.get(_request(request_hass), "entry")

    projected = json.loads(first.body)["plans"][0]["next_run_preview"]
    assert projected == json.loads(second.body)["plans"][0]["next_run_preview"]
    projected_rooms = [
        {
            "room_id": "room-2",
            "name": "Study",
            "cleaning_mode": "vacuum_and_mop",
            "coverage_setting": "heavy_duty",
            "smart_stop": False,
            "smart_stop_threshold": 50,
            "cadence_reasons": ["mop_due", "coverage_due"],
        },
        {
            "room_id": "room-1",
            "name": "Kitchen",
            "cleaning_mode": "vacuum",
            "coverage_setting": "standard",
            "smart_stop": False,
            "smart_stop_threshold": 50,
            "cadence_reasons": [],
        },
    ]
    assert projected == {
        "entries": [{"kind": "room", **room} for room in projected_rooms],
        "mission_boundaries": [1],
        "preview_token": preview_token,
        "blocker": None,
    }
    assert json.loads(first.body)["plans"][0]["next_run_estimate_seconds"] == 1980
    runtime.cleaning_plans.history.next_run_estimate_seconds.assert_called_with(
        "synthetic-serial",
        [
            ("room-2", "vacuum_and_mop", "heavy_duty"),
            ("room-1", "vacuum", "standard"),
        ],
    )
    runtime.cleaning_plans.planning.preview.assert_any_call(
        "synthetic-serial",
        {"room-1": "Kitchen", "room-2": "Study"},
        "weekday",
        floor_token=plan_floor_token(runtime.session.floor.value),
        room_identities={
            room.id: room_cadence_identity(runtime.session.floor.value, room.id)
            for room in runtime.session.floor.value.rooms
        },
        floor_plan=runtime.session.floor.value,
    )
    runtime.cleaning_plans.catalog.async_save_area.assert_not_awaited()
    runtime.cleaning_plans.catalog.async_delete_area.assert_not_awaited()


async def test_plan_workspace_shows_daily_limit_and_held_preview() -> None:
    runtime = _runtime()
    runtime.slam_map.floor_plan_is_current.return_value = True
    runtime.cleaning_plans.catalog.plans.return_value = {
        "home": {
            "name": "Home",
            "rooms": [
                {
                    "room_id": "room-1",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                }
            ],
            "room_order": ["room-1"],
        }
    }
    state = {"limit": 1, "completed_today": 1, "reached": True}
    runtime.cleaning_plans.cadence.daily_limit_state = MagicMock(return_value=state)
    runtime.cleaning_plans.planning.preview.return_value = {
        "rooms": [],
        "entries": [],
        "daily_limit_held_rooms": [{"room_id": "room-1", **state}],
    }
    request_hass = _hass(_entry(runtime))
    response = await MaticPlansView().get(_request(request_hass), "entry")
    body = json.loads(response.body)
    assert body["plans"][0]["rooms"][0]["daily_limit"] == state
    assert body["rooms"][0]["daily_limit"] == state
    assert body["plans"][0]["next_run_preview"]["blocker"] == "daily_limit_reached"

    with patch(
        "custom_components.matic_robot.plan_views.room_cadence_identity",
        side_effect=ValueError("identity unavailable"),
    ):
        response = await MaticPlansView().get(_request(request_hass), "entry")
    assert json.loads(response.body)["rooms"][0]["daily_limit"] == state
    assert runtime.cleaning_plans.cadence.daily_limit_state.call_args.args[-1] is None


async def test_plan_workspace_blocks_unverified_private_cadence() -> None:
    runtime = _runtime()
    runtime.cleaning_plans.catalog.plans.return_value = {
        "quick_clean": {
            "name": "Quick Clean",
            "enabled": True,
            "run_behavior": "intelligent",
            "rooms": [
                {
                    "room_id": "room-1",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                }
            ],
            "room_order": ["room-1"],
        }
    }
    runtime.cleaning_plans.planning.preview.side_effect = (
        CadenceProgressUnverifiedError("reset mop before use")
    )
    runtime.slam_map.floor_plan_is_current.return_value = True

    response = await MaticPlansView().get(_request(_hass(_entry(runtime))), "entry")

    preview = json.loads(response.body)["plans"][0]["next_run_preview"]
    assert preview == {
        "entries": [],
        "mission_boundaries": [],
        "blocker": "cadence_progress_unverified",
    }


async def test_plan_workspace_keeps_inapplicable_mop_cadence_editable(hass) -> None:
    runtime = _runtime()
    manager = CleaningPlanManager(hass)
    robot = manager.repository.robot("synthetic-serial")
    robot["plans"]["legacy"] = {
        "name": "Legacy mop plan",
        "rooms": [
            {
                "room_id": "room-1",
                "cleaning_mode": "mop",
                "coverage_setting": "quick",
                "cadence": {
                    "coverage_every_n": 3,
                    "periodic_coverage_setting": "heavy_duty",
                },
            }
        ],
    }
    runtime.cleaning_plans = manager
    before = manager.catalog.plans("synthetic-serial")

    response = await MaticPlansView().get(_request(_hass(_entry(runtime))), "entry")

    assert response.status == HTTPStatus.OK
    plan = json.loads(response.body)["plans"][0]
    assert plan["next_run_preview"]["blocker"] == "coverage_requires_vacuum"
    assert plan["rooms"][0]["cadence_reasons"] == ["coverage_requires_vacuum"]
    assert plan["rooms"][0]["cadence"]["coverage_every_n"] == 3
    assert plan["rooms"][0]["cadence"]["periodic_coverage_setting"] == "heavy_duty"
    assert manager.catalog.plans("synthetic-serial") == before


async def test_plan_workspace_skips_malformed_rooms_and_uses_safe_defaults() -> None:
    runtime = _runtime()
    runtime.cleaning_plans.catalog.plans.return_value = {
        "legacy": {"rooms": [None, {}, {"room_id": ""}, {"room_id": "room-1"}]}
    }
    runtime.cleaning_plans.cadence.cadence_editor_state = MagicMock(
        return_value={"cadence": None}
    )

    response = await MaticPlansView().get(_request(_hass(_entry(runtime))), "entry")

    payload = json.loads(response.body)
    legacy = payload["plans"][0]
    assert legacy["enabled"] is True
    assert legacy["rooms"] == [
        {
            "room_id": "room-1",
            "cleaning_mode": CleaningMode.VACUUM.value,
            "coverage_setting": CoverageSetting.OPTIMAL.value,
            "smart_stop": False,
            "smart_stop_threshold": 50,
        }
    ]
    calls = runtime.cleaning_plans.cadence.cadence_editor_state.call_args_list
    assert len(calls) == 2
    assert calls[0].args[1] == "legacy"
    assert calls[1].args[1] == "quick_clean"


async def test_plan_workspace_projects_unavailable_cadence_identity() -> None:
    runtime = _runtime()
    runtime.cleaning_plans.catalog.plans.return_value = {
        "weekday": {"rooms": [{"room_id": "room-1"}]}
    }
    runtime.cleaning_plans.cadence.cadence_editor_state = MagicMock(
        side_effect=AssertionError("unavailable identities must not be projected")
    )
    hass = _hass(_entry(runtime))

    with patch(
        "custom_components.matic_robot.plan_views.room_cadence_identity",
        side_effect=ValueError("room identity unavailable"),
    ):
        response = await MaticPlansView().get(_request(hass), "entry")

    payload = json.loads(response.body)
    assert payload["plans"][0]["rooms"][0] == {
        "room_id": "room-1",
        "cleaning_mode": CleaningMode.VACUUM.value,
        "coverage_setting": CoverageSetting.OPTIMAL.value,
        "smart_stop": False,
        "smart_stop_threshold": 50,
        "cadence": None,
        "cadence_progress": None,
        "cadence_reasons": ["room_not_on_current_map"],
    }
    assert payload["rooms"][0] == {
        "room_id": "room-1",
        "name": "Kitchen",
        "shared_cadence_reasons": ["room_not_on_current_map"],
    }
    runtime.cleaning_plans.cadence.cadence_editor_state.assert_not_called()


async def test_plan_workspace_handles_missing_entry_and_floor_plan() -> None:
    view = MaticPlansView()
    assert (
        await view.get(_request(_hass(None)), "entry")
    ).status == HTTPStatus.NOT_FOUND

    runtime = _runtime()
    runtime.session.floor.value = None
    response = await view.get(_request(_hass(_entry(runtime))), "entry")
    assert response.status == HTTPStatus.CONFLICT
    assert response.headers["X-Matic-Plans-Conflict"] == "map-rechecking"
    runtime.session.floor.value = _floor_plan()
    runtime.slam_map.floor_plan_is_current.side_effect = None
    runtime.slam_map.floor_plan_is_current.return_value = False
    response = await view.get(_request(_hass(_entry(runtime))), "entry")
    assert response.status == HTTPStatus.CONFLICT
    assert response.headers["X-Matic-Plans-Conflict"] == "map-rechecking"
    runtime.session.floor.value = replace(_floor_plan(), rooms=())
    runtime.slam_map.floor_plan_is_current.return_value = True
    response = await view.get(_request(_hass(_entry(runtime))), "entry")
    assert response.status == HTTPStatus.CONFLICT
    assert response.headers["X-Matic-Plans-Conflict"] == "no-rooms"


async def test_plan_workspace_projects_area_entries_and_mission_boundaries(
    hass,
) -> None:
    runtime = _runtime()
    floor_plan = runtime.session.floor.value
    second_room = replace(
        floor_plan.rooms[0],
        id="room-2",
        name="Office",
        protocol_id="protocol-2",
        id_wire=b"room-2",
    )
    floor_plan = replace(floor_plan, rooms=(*floor_plan.rooms, second_room))
    runtime.session.floor.value = floor_plan
    manager = memory_manager(hass)
    serial = "synthetic-serial"
    await manager.catalog.async_save_area(serial, "rug", saved_area(floor_plan, "Rug"))
    await manager.catalog.async_save_area(serial, "mat", saved_area(floor_plan, "Mat"))
    await manager.catalog.async_save_plan(
        serial,
        "mixed",
        {
            "name": "Mixed",
            "rooms": [
                {
                    "room_id": "room-1",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                }
            ],
            "entries": [
                _area_entry("rug"),
                {"kind": "room", "room_id": "room-1"},
                _area_entry("mat"),
            ],
        },
    )
    await manager.catalog.async_save_plan(
        serial,
        "spots",
        {"name": "Spots", "rooms": [], "entries": [_area_entry("rug")]},
        select=False,
    )
    await manager.catalog.async_save_plan(
        serial,
        "smart-stop",
        {
            "name": "Smart Stop",
            "rooms": [
                {
                    "room_id": "room-1",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "quick",
                    "smart_stop": True,
                    "smart_stop_threshold": 50,
                },
                {
                    "room_id": "room-2",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "quick",
                    "smart_stop": True,
                    "smart_stop_threshold": 50,
                },
            ],
        },
        select=False,
    )
    manager.repository.robot(serial)["plans"]["corrupt"] = {
        "name": "Corrupt",
        "rooms": [
            {
                "room_id": "room-1",
                "cleaning_mode": "vacuum",
                "coverage_setting": "standard",
            }
        ],
        "entries": [],
    }
    runtime.cleaning_plans = manager
    hass_view = _hass(_entry(runtime))
    token_inputs = {
        "entry_id": "entry",
        "floor_token": plan_floor_token(floor_plan),
        "room_identities": {
            room.id: room_cadence_identity(floor_plan, room.id)
            for room in floor_plan.rooms
        },
    }

    response = await MaticPlansView().get(_request(hass_view), "entry")

    plans = {plan["id"]: plan for plan in json.loads(response.body)["plans"]}
    mixed = plans["mixed"]
    # Stored entries keep only area IDs; the editor model names each area.
    assert mixed["entries"] == [
        {**_area_entry("rug"), "name": "Rug"},
        {"kind": "room", "room_id": "room-1"},
        {**_area_entry("mat"), "name": "Mat"},
    ]
    assert "name" not in manager.catalog.plan(serial, "mixed")["entries"][0]
    area_projection = {
        "kind": "area",
        "area_id": "rug",
        "name": "Rug",
        "cleaning_mode": "vacuum",
        "coverage_setting": "quick",
        "smart_stop": False,
        "cadence_reasons": [],
    }
    room_projection = {
        "room_id": "room-1",
        "name": "Kitchen",
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
        "smart_stop": False,
        "smart_stop_threshold": 50,
        "cadence_reasons": [],
    }
    assert mixed["next_run_preview"] == {
        "entries": [
            area_projection,
            {"kind": "room", **room_projection},
            {**area_projection, "area_id": "mat", "name": "Mat"},
        ],
        "mission_boundaries": [1, 2],
        "preview_token": saved_plan_preview_token(
            manager.planning.preview(
                serial,
                {"room-1": "Kitchen"},
                "mixed",
                floor_token=token_inputs["floor_token"],
                room_identities=token_inputs["room_identities"],
                floor_plan=floor_plan,
            ),
            **token_inputs,
        ),
        "blocker": None,
    }
    assert mixed["next_run_estimate_seconds"] is None
    smart_stop = plans["smart-stop"]["next_run_preview"]
    # Smart Stop shortens the robot's queue; both rooms still share one mission.
    assert smart_stop["mission_boundaries"] == []
    assert smart_stop["preview_token"] == saved_plan_preview_token(
        manager.planning.preview(
            serial,
            {"room-1": "Kitchen", "room-2": "Office"},
            "smart-stop",
            floor_token=token_inputs["floor_token"],
            room_identities=token_inputs["room_identities"],
            floor_plan=floor_plan,
        ),
        **token_inputs,
    )
    spots = plans["spots"]["next_run_preview"]
    assert spots["entries"] == [area_projection]
    assert spots["mission_boundaries"] == []
    assert plans["spots"]["entries"] == [{**_area_entry("rug"), "name": "Rug"}]
    assert plans["corrupt"]["entries"] == [{"kind": "room", "room_id": "room-1"}]
    assert plans["corrupt"]["next_run_preview"]["blocker"] == "invalid_plan"

    # A redrawn map or a missing area blocks the plan before anything runs.
    manager.repository.robot(serial)["areas"]["mat"]["map_binding"] = binding_for_area(
        replace(floor_plan, mission_id=floor_plan.mission_id + 1),
        [{"x": 0.1, "y": 0.1, "radius": 0.1}],
    )
    manager.repository.robot(serial)["areas"].pop("rug")
    manager.repository.robot(serial)["areas"]["mat"]["name"] = None
    response = await MaticPlansView().get(_request(hass_view), "entry")
    plans = {plan["id"]: plan for plan in json.loads(response.body)["plans"]}
    # A deleted or unnamed area is still listed, under its ID.
    assert [entry.get("name") for entry in plans["mixed"]["entries"]] == [
        "rug",
        None,
        "mat",
    ]
    assert plans["mixed"]["next_run_preview"]["blocker"] == "area_missing"
    assert plans["spots"]["next_run_preview"] == {
        "entries": [],
        "mission_boundaries": [],
        "blocker": "area_missing",
    }
    await manager.catalog.async_save_area(serial, "rug", saved_area(floor_plan, "Rug"))
    response = await MaticPlansView().get(_request(hass_view), "entry")
    plans = {plan["id"]: plan for plan in json.loads(response.body)["plans"]}
    assert plans["mixed"]["next_run_preview"]["blocker"] == "area_map_changed"
    assert plans["spots"]["next_run_preview"]["blocker"] is None
