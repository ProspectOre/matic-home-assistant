"""Room schedule validation, deletion and normalized settings."""

from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import probatio
import pytest
from homeassistant.core import ServiceCall
from homeassistant.exceptions import (
    ServiceValidationError,
)

import custom_components.matic_robot.plan_model as plan_model_module
from custom_components.matic_robot.const import (
    DOMAIN,
)
from custom_components.matic_robot.plans import CleaningPlanManager
from custom_components.matic_robot.service_plans import (
    plan_cadence_bindings,
)
from custom_components.matic_robot.service_schemas import (
    DELETE_ROOM_SCHEDULE_SCHEMA,
    ROOM_CADENCE_SCHEMA,
    SAVE_PLAN_SCHEMA,
)
from tests.plans.fakes import memory_manager
from tests.service_fakes import (
    area_floor_plan,
    registered_handler,
    registered_services,
    service_session,
)


@pytest.mark.parametrize("field", ["mop_every_n", "coverage_every_n"])
@pytest.mark.parametrize("value", [True, False, 2.9, "3", 0, 101])
def test_service_cadence_schema_rejects_non_integer_or_out_of_range_intervals(
    field: str, value: object
) -> None:
    payload = {"scope": "shared", field: value}
    original = deepcopy(payload)

    with pytest.raises(probatio.Invalid):
        ROOM_CADENCE_SCHEMA(payload)

    assert payload == original


@pytest.mark.parametrize("field", ["mop_every_n", "coverage_every_n"])
@pytest.mark.parametrize("value", [1, 100])
def test_service_cadence_schema_preserves_valid_integer_intervals(
    field: str, value: int
) -> None:
    payload = {"scope": "shared", field: value}

    normalized = ROOM_CADENCE_SCHEMA(payload)

    assert normalized[field] == value


@pytest.mark.parametrize("flag", ["do_mop_next", "do_coverage_next"])
async def test_save_plan_service_rejects_one_shot_without_interval(
    hass, flag: str
) -> None:
    manager = memory_manager(hass)
    floor_plan = area_floor_plan()
    room = floor_plan.rooms[0]
    services = await registered_services(hass, manager)
    call = ServiceCall(
        hass,
        DOMAIN,
        "save_plan",
        SAVE_PLAN_SCHEMA(
            {
                "entity_id": ["vacuum.test"],
                "name": "Broken one-shot",
                "rooms": [
                    {
                        "room": room.id,
                        "cleaning_mode": "vacuum",
                        "coverage_setting": "standard",
                        "cadence": {flag: True},
                    }
                ],
            }
        ),
    )
    context = ("vacuum.test", SimpleNamespace(), "serial", {room.id: room.name})

    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=context,
        ),
        patch(
            "custom_components.matic_robot.service_editing.plan_cadence_bindings",
            return_value=(None, {}),
        ),
        pytest.raises(ServiceValidationError) as raised,
    ):
        await registered_handler(services, "save_plan")(call)

    assert raised.value.translation_key == "invalid_plan"
    assert manager.catalog.plans("serial") == {}
    manager.repository.store.async_save.assert_not_awaited()


async def test_delete_room_schedule_service_uses_current_binding_and_exact_token(
    hass,
) -> None:
    manager = memory_manager(hass)
    floor_plan = area_floor_plan()
    room = floor_plan.rooms[0]
    entry = SimpleNamespace(
        runtime_data=SimpleNamespace(
            session=service_session(floor_plan=floor_plan),
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        )
    )
    floor_token, room_identities = plan_cadence_bindings(entry)
    await manager.catalog.async_save_plan(
        "serial",
        "cadence-test",
        {
            "name": "Cadence test",
            "rooms": [
                {
                    "room_id": room.id,
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "quick",
                    "cadence": {"scope": "shared", "mop_every_n": 3},
                }
            ],
        },
        floor_token=floor_token,
        room_identities=room_identities,
    )
    services = await registered_services(hass, manager)
    token = manager.cadence.shared_cadence_delete_token("serial", room.id)
    call = ServiceCall(
        hass,
        DOMAIN,
        "delete_room_schedule",
        DELETE_ROOM_SCHEDULE_SCHEMA(
            {
                "entity_id": ["vacuum.test"],
                "room_id": room.id,
                "expected_token": token,
            }
        ),
    )
    context = ("vacuum.test", entry, "serial", {room.id: room.name})
    with patch(
        "custom_components.matic_robot.service_context.saved_plan_context",
        return_value=context,
    ):
        result = await registered_handler(services, "delete_room_schedule")(call)

    assert result == {"room_id": room.id, "affected_plan_ids": ["cadence-test"]}
    assert room.id not in manager.repository.robot("serial")["shared_room_cadence"]
    assert "cadence" not in manager.catalog.plan("serial", "cadence-test")["rooms"][0]


@pytest.mark.parametrize(
    ("error", "translation_key"),
    [
        (
            plan_model_module.SharedRoomScheduleLockedError("locked"),
            "cadence_delete_blocked",
        ),
        (
            plan_model_module.SharedRoomScheduleMapChangedError("map changed"),
            "cadence_delete_map_changed",
        ),
        (
            plan_model_module.SharedRoomScheduleStaleError("stale"),
            "cadence_delete_stale",
        ),
        (ValueError("invalid map binding"), "cadence_delete_map_changed"),
    ],
)
async def test_delete_room_schedule_service_translates_manager_errors(
    hass, error, translation_key
) -> None:
    manager = CleaningPlanManager(hass)
    floor_plan = area_floor_plan()
    room = floor_plan.rooms[0]
    entry = SimpleNamespace(
        runtime_data=SimpleNamespace(
            session=service_session(floor_plan=floor_plan),
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        )
    )
    services = await registered_services(hass, manager)
    call = ServiceCall(
        hass,
        DOMAIN,
        "delete_room_schedule",
        DELETE_ROOM_SCHEDULE_SCHEMA(
            {
                "entity_id": ["vacuum.test"],
                "room_id": room.id,
                "expected_token": "0" * 64,
            }
        ),
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=("vacuum.test", entry, "serial", {room.id: room.name}),
        ),
        patch.object(
            manager.cadence,
            "async_delete_room_schedule",
            new_callable=AsyncMock,
            side_effect=error,
        ),
        pytest.raises(ServiceValidationError) as raised,
    ):
        await registered_handler(services, "delete_room_schedule")(call)

    assert raised.value.translation_key == translation_key


async def test_delete_room_schedule_service_rejects_room_missing_from_current_map(
    hass,
) -> None:
    manager = CleaningPlanManager(hass)
    floor_plan = area_floor_plan()
    room = floor_plan.rooms[0]
    entry = SimpleNamespace(
        runtime_data=SimpleNamespace(
            session=service_session(floor_plan=floor_plan),
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        )
    )
    services = await registered_services(hass, manager)
    call = ServiceCall(
        hass,
        DOMAIN,
        "delete_room_schedule",
        DELETE_ROOM_SCHEDULE_SCHEMA(
            {
                "entity_id": ["vacuum.test"],
                "room_id": room.id,
                "expected_token": "0" * 64,
            }
        ),
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=("vacuum.test", entry, "serial", {}),
        ),
        patch.object(
            manager.cadence, "async_delete_room_schedule", new_callable=AsyncMock
        ) as delete,
        pytest.raises(ServiceValidationError) as raised,
    ):
        await registered_handler(services, "delete_room_schedule")(call)

    assert raised.value.translation_key == "cadence_delete_map_changed"
    delete.assert_not_awaited()


async def test_save_plan_returns_manager_normalized_shared_cadence(hass) -> None:
    manager = memory_manager(hass)
    floor_plan = area_floor_plan()
    room = floor_plan.rooms[0]
    entry = SimpleNamespace(
        runtime_data=SimpleNamespace(
            session=service_session(floor_plan=floor_plan),
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        )
    )
    floor_token, room_identities = plan_cadence_bindings(entry)
    await manager.catalog.async_save_plan(
        "serial",
        "source",
        {
            "name": "Source",
            "rooms": [
                {
                    "room_id": room.id,
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "quick",
                    "cadence": {"scope": "shared", "mop_every_n": 3},
                }
            ],
        },
        floor_token=floor_token,
        room_identities=room_identities,
    )
    services = await registered_services(hass, manager)
    context = ("vacuum.test", entry, "serial", {room.id: room.name})

    save = ServiceCall(
        hass,
        DOMAIN,
        "save_plan",
        SAVE_PLAN_SCHEMA(
            {
                "entity_id": ["vacuum.test"],
                "name": "Joined",
                "rooms": [
                    {
                        "room": room.id,
                        "cleaning_mode": "vacuum",
                        "coverage_setting": "quick",
                        "cadence": {"scope": "shared", "mop_every_n": 7},
                    }
                ],
            }
        ),
    )
    with patch(
        "custom_components.matic_robot.service_context.saved_plan_context",
        return_value=context,
    ):
        saved = await registered_handler(services, "save_plan")(save)

    assert saved["plan"] == manager.catalog.plan("serial", "joined")
    assert saved["plan"]["rooms"][0]["cadence"]["mop_every_n"] == 3
