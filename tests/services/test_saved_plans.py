"""Saved-plan validation, edits and metadata persistence."""

import asyncio
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest
from homeassistant.core import ServiceCall
from homeassistant.exceptions import (
    ServiceValidationError,
)

from custom_components.matic_robot.const import (
    DOMAIN,
)
from custom_components.matic_robot.plan_catalog import (
    MAX_SAVED_PLANS_PER_ROBOT,
    SavedPlanLimitError,
)
from custom_components.matic_robot.plan_model import (
    CadenceBindingError,
    DuplicateRoomError,
    EmptyPlanError,
    PlanDisabledError,
    RoomSequenceLimitError,
)
from custom_components.matic_robot.plan_repository import MetadataAdmissionClosedError
from custom_components.matic_robot.plans import CleaningPlanManager
from custom_components.matic_robot.service_context import (
    saved_plan_context,
)
from custom_components.matic_robot.service_plans import (
    plan_request_error,
)
from custom_components.matic_robot.service_schemas import (
    PLAN_REFERENCE_SCHEMA,
    SAVE_PLAN_SCHEMA,
    SAVED_PLAN_SERVICE_SCHEMA,
)
from tests.plans.fakes import memory_manager
from tests.service_fakes import (
    area_floor_plan,
    registered_handler,
    registered_services,
    service_session,
)


async def test_plan_crud_is_complete(hass) -> None:
    manager = memory_manager(hass)
    services = await registered_services(hass, manager)
    context = (
        "vacuum.test",
        SimpleNamespace(),
        "serial",
        {"room-kitchen": "Kitchen", "room-study": "Study"},
    )
    save = ServiceCall(
        hass,
        DOMAIN,
        "save_plan",
        SAVE_PLAN_SCHEMA(
            {
                "entity_id": ["vacuum.test"],
                "name": "Away cleaning",
                "rooms": [
                    {
                        "room": "room-study",
                        "cleaning_mode": "vacuum",
                        "coverage_setting": "quick",
                    },
                    {
                        "room": "Kitchen",
                        "cleaning_mode": "vacuum_and_mop",
                        "coverage_setting": "standard",
                    },
                ],
            }
        ),
    )
    listing = ServiceCall(hass, DOMAIN, "list_plans", {"entity_id": ["vacuum.test"]})
    delete = ServiceCall(
        hass,
        DOMAIN,
        "delete_plan",
        PLAN_REFERENCE_SCHEMA({"entity_id": ["vacuum.test"], "plan": "Away cleaning"}),
    )
    with patch(
        "custom_components.matic_robot.service_context.saved_plan_context",
        return_value=context,
    ):
        saved = await registered_handler(services, "save_plan")(save)
        plans = await registered_handler(services, "list_plans")(listing)
        deleted = await registered_handler(services, "delete_plan")(delete)
    assert saved["plan"]["id"] == "away_cleaning"
    assert [room["room_id"] for room in plans["plans"][0]["rooms"]] == [
        "room-study",
        "room-kitchen",
    ]
    assert plans["selected_plan"] == "away_cleaning"
    assert deleted["deleted_plan_id"] == "away_cleaning"
    assert manager.catalog.plans("serial") == {}


async def test_save_plan_allows_only_strict_legacy_room_reductions(hass) -> None:
    manager = memory_manager(hass)
    rooms = [
        {
            "room_id": f"room-{index}",
            "cleaning_mode": "vacuum",
            "coverage_setting": "standard",
        }
        for index in range(1, 103)
    ]
    manager.repository.robot("serial")["plans"]["legacy"] = {
        "name": "Legacy",
        "enabled": True,
        "run_behavior": "ordered",
        "rooms": rooms,
        "room_order": [room["room_id"] for room in rooms],
    }
    room_map = {f"room-{index}": f"Room {index}" for index in range(1, 103)}
    services = await registered_services(hass, manager)

    def save_call(plan_id: str, selected_rooms: list[dict[str, str]]) -> ServiceCall:
        return ServiceCall(
            hass,
            DOMAIN,
            "save_plan",
            SAVE_PLAN_SCHEMA(
                {
                    "entity_id": ["vacuum.test"],
                    "plan_id": plan_id,
                    "name": "Legacy" if plan_id == "legacy" else "New plan",
                    "rooms": [
                        {
                            "room": room_map[room["room_id"]],
                            "cleaning_mode": room["cleaning_mode"],
                            "coverage_setting": room["coverage_setting"],
                        }
                        for room in selected_rooms
                    ],
                }
            ),
        )

    context = ("vacuum.test", SimpleNamespace(), "serial", room_map)
    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=context,
        ),
        patch(
            "custom_components.matic_robot.service_editing.plan_cadence_bindings",
            return_value=(None, {}),
        ),
    ):
        # An equal-size replacement cannot masquerade as legacy recovery.
        equal_size_with_new_room = [*rooms[:-1], {**rooms[-1], "room_id": "room-1"}]
        with pytest.raises(ServiceValidationError) as equal_size_error:
            await registered_handler(services, "save_plan")(
                save_call("legacy", equal_size_with_new_room)
            )
        assert equal_size_error.value.translation_key == "room_sequence_limit"
        assert manager.repository.store.async_save.await_count == 0

        duplicate_room = [*rooms[1:100], rooms[0], rooms[0]]
        with pytest.raises(ServiceValidationError) as duplicate_error:
            await registered_handler(services, "save_plan")(
                save_call("legacy", duplicate_room)
            )
        assert duplicate_error.value.translation_key == "room_sequence_limit"
        assert manager.repository.store.async_save.await_count == 0

        for selected_rooms in (rooms[1:], rooms[2:]):
            await registered_handler(services, "save_plan")(
                save_call("legacy", selected_rooms)
            )

        assert len(manager.catalog.plan("serial", "legacy")["rooms"]) == 100
        assert manager.repository.store.async_save.await_count == 2

        with pytest.raises(ServiceValidationError) as new_plan_error:
            await registered_handler(services, "save_plan")(save_call("new", rooms[1:]))
        assert new_plan_error.value.translation_key == "room_sequence_limit"
        assert "new" not in manager.catalog.plans("serial")
        assert manager.repository.store.async_save.await_count == 2


@pytest.mark.parametrize("legacy_rooms", [None, 17])
async def test_save_plan_recovers_malformed_persisted_room_container(
    hass, legacy_rooms
) -> None:
    manager = memory_manager(hass)
    manager.repository.robot("serial")["plans"]["damaged"] = {
        "name": "Damaged legacy plan",
        "rooms": legacy_rooms,
    }
    room_map = {"room-kitchen": "Kitchen"}
    services = await registered_services(hass, manager)
    call = ServiceCall(
        hass,
        DOMAIN,
        "save_plan",
        SAVE_PLAN_SCHEMA(
            {
                "entity_id": ["vacuum.test"],
                "plan_id": "damaged",
                "name": "Recovered plan",
                "rooms": [{"room": "Kitchen"}],
            }
        ),
    )

    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=("vacuum.test", SimpleNamespace(), "serial", room_map),
        ),
        patch(
            "custom_components.matic_robot.service_editing.plan_cadence_bindings",
            return_value=(None, {}),
        ),
    ):
        await registered_handler(services, "save_plan")(call)

    assert manager.catalog.plan("serial", "damaged")["rooms"] == [
        {
            "room_id": "room-kitchen",
            "cleaning_mode": "vacuum_and_mop",
            "coverage_setting": "standard",
            "smart_stop": False,
            "smart_stop_threshold": 50,
        }
    ]
    manager.repository.store.async_save.assert_awaited_once()


async def test_save_plan_reports_the_per_robot_plan_limit(hass) -> None:
    manager = memory_manager(hass)
    manager.repository.robot("serial")["plans"].update(
        {
            f"plan-{index}": {"name": f"Plan {index}", "rooms": []}
            for index in range(MAX_SAVED_PLANS_PER_ROBOT)
        }
    )
    services = await registered_services(hass, manager)
    call = ServiceCall(
        hass,
        DOMAIN,
        "save_plan",
        SAVE_PLAN_SCHEMA(
            {
                "entity_id": ["vacuum.test"],
                "name": "One too many",
                "rooms": [{"room": "Kitchen"}],
            }
        ),
    )
    context = (
        "vacuum.test",
        SimpleNamespace(),
        "serial",
        {"room-kitchen": "Kitchen"},
    )

    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=context,
        ),
        pytest.raises(ServiceValidationError) as raised,
    ):
        await registered_handler(services, "save_plan")(call)
    assert raised.value.translation_key == "plan_limit_reached"

    assert isinstance(raised.value.__cause__, SavedPlanLimitError)
    manager.repository.store.async_save.assert_not_awaited()


async def test_save_plan_translates_cadence_edit_blocked_during_run(hass) -> None:
    manager = memory_manager(hass)
    floor_plan = area_floor_plan()
    room = floor_plan.rooms[0]
    await manager.catalog.async_save_plan(
        "serial",
        "home",
        {
            "name": "Home",
            "rooms": [
                {
                    "room_id": room.id,
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "quick",
                }
            ],
        },
    )
    manager.repository.robot("serial")["active_plan"] = {
        "plan_id": "home",
        "room_id": room.id,
    }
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
        "save_plan",
        SAVE_PLAN_SCHEMA(
            {
                "entity_id": ["vacuum.test"],
                "plan_id": "home",
                "name": "Home",
                "rooms": [
                    {
                        "room": room.id,
                        "cleaning_mode": "vacuum",
                        "coverage_setting": "quick",
                        "cadence": {"scope": "plan", "mop_every_n": 3},
                    }
                ],
            }
        ),
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=("vacuum.test", entry, "serial", {room.id: room.name}),
        ),
        pytest.raises(ServiceValidationError) as raised,
    ):
        await registered_handler(services, "save_plan")(call)

    assert raised.value.translation_key == "invalid_plan"
    assert isinstance(raised.value.__cause__, ValueError)


async def test_plan_edits_reject_unknown_rooms_and_plans(hass) -> None:
    manager = memory_manager(hass)
    services = await registered_services(hass, manager)
    context = ("vacuum.test", SimpleNamespace(), "serial", {"room-kitchen": "Kitchen"})
    bad_room = ServiceCall(
        hass,
        DOMAIN,
        "save_plan",
        SAVE_PLAN_SCHEMA(
            {
                "entity_id": ["vacuum.test"],
                "name": "Test",
                "rooms": [{"room": "Missing"}],
            }
        ),
    )
    unknown = ServiceCall(
        hass,
        DOMAIN,
        "delete_plan",
        PLAN_REFERENCE_SCHEMA({"entity_id": ["vacuum.test"], "plan": "Missing"}),
    )
    with patch(
        "custom_components.matic_robot.service_context.saved_plan_context",
        return_value=context,
    ):
        with pytest.raises(ServiceValidationError, match="Unknown Matic room"):
            await registered_handler(services, "save_plan")(bad_room)
        with pytest.raises(ServiceValidationError, match="Unknown Matic cleaning"):
            await registered_handler(services, "delete_plan")(unknown)
    assert manager.catalog.plans("serial") == {}


def test_saved_plan_context_requires_one_robot_and_live_rooms() -> None:
    """The room map must come from the session, not published attributes.

    0.2.0 removed the vacuum's ``rooms`` state attribute, so this seam
    deliberately builds the context from the real session floor plan.
    """
    hass = SimpleNamespace(states=SimpleNamespace(get=MagicMock(return_value=None)))
    robot = ["vacuum.test"]
    floor_plan = SimpleNamespace(
        rooms=(
            SimpleNamespace(id="one", name="Kitchen"),
            SimpleNamespace(id="two", name="Study"),
        )
    )
    session = service_session(
        info=SimpleNamespace(serial_number="synthetic-serial"),
        floor_plan=floor_plan,
    )
    entry = SimpleNamespace(
        runtime_data=SimpleNamespace(
            session=session,
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        )
    )
    with patch(
        "custom_components.matic_robot.service_context.entry_for_entity",
        return_value=entry,
    ):
        assert saved_plan_context(hass, robot)[2:] == (
            "synthetic-serial",
            {"one": "Kitchen", "two": "Study"},
        )
        assert saved_plan_context(hass, robot, require_current_floor=True)[3] == {
            "one": "Kitchen",
            "two": "Study",
        }
        entry.runtime_data.slam_map.floor_plan_is_current.return_value = False
        with pytest.raises(ServiceValidationError, match="room map"):
            saved_plan_context(hass, robot, require_current_floor=True)
        entry.runtime_data.slam_map.floor_plan_is_current.return_value = True
        session.floor.value = None
        with pytest.raises(ServiceValidationError, match="room map"):
            saved_plan_context(hass, robot)
        assert saved_plan_context(hass, robot, require_rooms=False)[3] == {}
    with pytest.raises(ServiceValidationError, match="exactly one"):
        saved_plan_context(hass, ["vacuum.one", "vacuum.two"])


async def test_saved_plan_context_reads_rooms_the_vacuum_actually_exposes() -> None:
    """Guard the producer/consumer seam with the real vacuum entity.

    The context and the vacuum entity must agree on the same session
    floor plan so a state-attribute change can never break plan services.
    """
    from custom_components.matic_robot import vacuum as vacuum_platform
    from tests.entity_test_support import _entry as entity_entry

    entry = entity_entry()
    entity = vacuum_platform.MaticVacuum(entry)
    hass = SimpleNamespace(states=SimpleNamespace(get=MagicMock(return_value=None)))

    with patch(
        "custom_components.matic_robot.service_context.entry_for_entity",
        return_value=entry,
    ):
        room_map = saved_plan_context(hass, ["vacuum.test"])[3]

    assert room_map == entity.extra_state_attributes["rooms"]
    assert room_map == {"room-1": "Kitchen", "room-2": "Study"}


@pytest.mark.parametrize(
    ("error", "key", "placeholders"),
    [
        (
            RoomSequenceLimitError("internal limit detail"),
            "room_sequence_limit",
            {"limit": "100"},
        ),
        (PlanDisabledError("internal disabled detail"), "plan_disabled", None),
        (EmptyPlanError("internal empty detail"), "plan_empty", None),
        (DuplicateRoomError("internal duplicate detail"), "duplicate_room", None),
        (
            CadenceBindingError("internal binding detail"),
            "room_schedule_map_unconfirmed",
            None,
        ),
        (ValueError("internal detail"), "invalid_plan", None),
    ],
)
def test_plan_request_errors_never_expose_internal_text(
    error: ValueError, key: str, placeholders: dict[str, str] | None
) -> None:
    translated = plan_request_error(error)
    assert translated.translation_key == key
    assert translated.translation_placeholders == placeholders
    assert str(error) not in str(translated)


async def test_plan_runs_reject_disabled_plans_and_unknown_selection(hass) -> None:
    manager = memory_manager(hass)
    await manager.catalog.async_save_plan(
        "serial", "disabled", {"name": "Disabled", "enabled": False, "rooms": []}
    )
    services = await registered_services(hass, manager)
    floor_plan = area_floor_plan()
    entry = SimpleNamespace(
        runtime_data=SimpleNamespace(
            session=service_session(floor_plan=floor_plan),
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        )
    )
    context = ("vacuum.test", entry, "serial", {"one": "Kitchen"})
    disabled = ServiceCall(
        hass,
        DOMAIN,
        "run_selected_plan",
        SAVED_PLAN_SERVICE_SCHEMA({"entity_id": ["vacuum.test"], "plan": "Disabled"}),
    )
    missing = ServiceCall(
        hass,
        DOMAIN,
        "run_selected_plan",
        SAVED_PLAN_SERVICE_SCHEMA({"entity_id": ["vacuum.test"], "plan": "Missing"}),
    )
    with patch(
        "custom_components.matic_robot.service_context.saved_plan_context",
        return_value=context,
    ):
        with pytest.raises(ServiceValidationError, match="turned off"):
            await registered_handler(services, "run_selected_plan")(disabled)
        with pytest.raises(ServiceValidationError, match="Unknown Matic cleaning"):
            await registered_handler(services, "run_selected_plan")(missing)


async def test_save_plan_rejects_names_that_produce_no_plan_id(hass) -> None:
    manager = memory_manager(hass)
    services = await registered_services(hass, manager)
    context = ("vacuum.test", SimpleNamespace(), "serial", {"room-kitchen": "Kitchen"})
    call = ServiceCall(
        hass,
        DOMAIN,
        "save_plan",
        SAVE_PLAN_SCHEMA(
            {
                "entity_id": ["vacuum.test"],
                "name": "???",
                "rooms": [{"room": "Kitchen"}],
            }
        ),
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=context,
        ),
        pytest.raises(ServiceValidationError) as excinfo,
    ):
        await registered_handler(services, "save_plan")(call)
    assert excinfo.value.translation_key == "plan_name_unusable"
    assert excinfo.value.translation_placeholders is None
    assert manager.catalog.plans("serial") == {}


async def test_plan_save_service_rejects_write_queued_when_unload_closes_admission(
    hass,
) -> None:
    """A waiting edit fails visibly instead of acknowledging stale plan data."""
    manager = CleaningPlanManager(hass)
    persisted: list[dict] = []

    async def save(data: dict) -> None:
        persisted.append(deepcopy(data))

    manager.repository.store = SimpleNamespace(async_save=save)
    await manager.catalog.async_save_plan(
        "serial",
        "home",
        {
            "name": "Original",
            "rooms": [
                {
                    "room_id": "room-kitchen",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                }
            ],
        },
    )
    original_persisted = deepcopy(persisted[-1])
    services = await registered_services(hass, manager)
    context = (
        "vacuum.test",
        SimpleNamespace(),
        "serial",
        {"room-kitchen": "Kitchen"},
    )
    call = ServiceCall(
        hass,
        DOMAIN,
        "save_plan",
        SAVE_PLAN_SCHEMA(
            {
                "entity_id": ["vacuum.test"],
                "plan_id": "home",
                "name": "Replacement",
                "rooms": [
                    {
                        "room": "Kitchen",
                        "cleaning_mode": "vacuum",
                        "coverage_setting": "standard",
                    }
                ],
            }
        ),
    )
    plan_write_lock = manager.repository.plan_write_lock("serial")
    await plan_write_lock.acquire()
    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=context,
        ),
        patch(
            "custom_components.matic_robot.service_editing.plan_cadence_bindings",
            return_value=(None, {}),
        ),
    ):
        request = asyncio.create_task(registered_handler(services, "save_plan")(call))
        try:
            for _ in range(20):
                if manager.repository.metadata_admissions.get("serial"):
                    break
                await asyncio.sleep(0)
            assert manager.repository.metadata_admissions.get("serial") == 1
            closing = asyncio.create_task(
                manager.repository.async_close_metadata_admission_and_wait("serial")
            )
            await asyncio.sleep(0)
            assert "serial" in manager.repository.metadata_admission_closed
            plan_write_lock.release()
            with pytest.raises(MetadataAdmissionClosedError):
                await request
            await closing
        finally:
            if plan_write_lock.locked():
                plan_write_lock.release()
            if not request.done():
                await asyncio.gather(request, return_exceptions=True)

    assert manager.catalog.plan("serial", "home")["name"] == "Original"
    assert persisted == [original_persisted]


async def test_delete_plan_reports_unavailable_metadata(hass) -> None:
    manager = CleaningPlanManager(hass)
    persisted: list[dict] = []

    async def save(data: dict) -> None:
        persisted.append(deepcopy(data))

    manager.repository.store = SimpleNamespace(async_save=save)
    await manager.catalog.async_save_plan(
        "serial",
        "home",
        {
            "name": "Original",
            "rooms": [
                {
                    "room_id": "room-kitchen",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                }
            ],
        },
    )
    original_persisted = deepcopy(persisted[-1])
    services = await registered_services(hass, manager)
    context = (
        "vacuum.test",
        SimpleNamespace(),
        "serial",
        {"room-kitchen": "Kitchen"},
    )
    call = ServiceCall(
        hass,
        DOMAIN,
        "delete_plan",
        PLAN_REFERENCE_SCHEMA({"entity_id": ["vacuum.test"], "plan": "home"}),
    )
    await manager.repository.async_close_metadata_admission_and_wait("serial")
    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=context,
        ),
        pytest.raises(MetadataAdmissionClosedError),
    ):
        await registered_handler(services, "delete_plan")(call)

    assert manager.catalog.plan("serial", "home")["name"] == "Original"
    assert persisted == [original_persisted]
