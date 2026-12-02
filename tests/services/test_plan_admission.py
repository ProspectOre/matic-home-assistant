"""Saved and manual run admission, stop settlement and stale previews."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from homeassistant.core import ServiceCall
from homeassistant.exceptions import (
    ServiceValidationError,
)
from homeassistant.util import dt as dt_util

from custom_components.matic_robot import daily_room_limit
from custom_components.matic_robot.client.models import (
    FloorPlan,
    Room,
)
from custom_components.matic_robot.const import (
    DOMAIN,
    MAX_ROOM_SEQUENCE_SIZE,
)
from custom_components.matic_robot.plan_model import (
    RoomSequenceLimitError,
    room_cadence_identity,
)
from custom_components.matic_robot.service_schemas import (
    CLEAN_ROOM_SEQUENCE_SCHEMA,
    RUN_SELECTED_PLAN_SCHEMA,
    SAVED_PLAN_SERVICE_SCHEMA,
)
from tests.plans.fakes import memory_manager
from tests.service_fakes import (
    area_floor_plan,
    registered_handler,
    registered_services,
    service_session,
)
from tests.session_fakes import robot_client


@pytest.mark.parametrize("service", ["run_selected_plan", "clean_room_sequence"])
async def test_cleaning_service_rejects_invalid_cadence_resolution(
    hass, service: str
) -> None:
    manager = memory_manager(hass)
    await manager.catalog.async_save_plan(
        "serial",
        "home",
        {
            "name": "Home",
            "rooms": [
                {
                    "room_id": "room-office",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "quick",
                }
            ],
        },
    )
    manager.cadence.resolve_cadence = MagicMock(
        side_effect=ValueError("invalid cadence")
    )
    floor_plan = area_floor_plan()
    entry = SimpleNamespace(
        entry_id="entry",
        runtime_data=SimpleNamespace(
            session=service_session(floor_plan=floor_plan),
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        ),
    )
    services = await registered_services(hass, manager)
    context = (
        "vacuum.test",
        entry,
        "serial",
        {"room-office": "Office"},
    )
    if service == "run_selected_plan":
        call = ServiceCall(
            hass,
            DOMAIN,
            service,
            {"entity_id": ["vacuum.test"], "plan": "Home"},
        )
    else:
        call = ServiceCall(
            hass,
            DOMAIN,
            service,
            CLEAN_ROOM_SEQUENCE_SCHEMA(
                {
                    "entity_id": ["vacuum.test"],
                    "rooms": [
                        {
                            "room": "Office",
                            "cleaning_mode": "vacuum",
                            "coverage_setting": "quick",
                        }
                    ],
                }
            ),
        )

    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=context,
        ),
        pytest.raises(ServiceValidationError) as raised,
    ):
        await registered_handler(services, service)(call)

    assert raised.value.translation_key == "invalid_plan"


@pytest.mark.parametrize(
    "rooms, message",
    [([], "plan has no rooms"), (["malformed"], "plan contains an invalid room")],
)
async def test_run_selected_plan_rejects_malformed_authoritative_preview(
    hass, rooms, message: str
) -> None:
    """Never dispatch data that failed authoritative preview materialization."""
    manager = memory_manager(hass)
    await manager.catalog.async_save_plan(
        "serial",
        "home",
        {
            "name": "Home",
            "rooms": [
                {
                    "room_id": "room-office",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "quick",
                }
            ],
        },
    )
    manager.planning.preview = MagicMock(
        return_value={"plan_id": "home", "rooms": rooms}
    )
    floor_plan = area_floor_plan()
    entry = SimpleNamespace(
        entry_id="entry",
        runtime_data=SimpleNamespace(
            session=service_session(floor_plan=floor_plan),
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        ),
    )
    services = await registered_services(hass, manager)
    context = ("vacuum.test", entry, "serial", {"room-office": "Office"})
    call = ServiceCall(
        hass,
        DOMAIN,
        "run_selected_plan",
        {"entity_id": ["vacuum.test"], "plan": "Home"},
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=context,
        ),
        patch(
            "custom_components.matic_robot.service_execution.async_execute_rooms",
            AsyncMock(),
        ) as execute,
        pytest.raises(ServiceValidationError) as raised,
    ):
        await registered_handler(services, "run_selected_plan")(call)
    assert str(raised.value.__cause__) == message

    assert raised.value.translation_key == "invalid_plan"
    execute.assert_not_awaited()


async def test_all_daily_limited_rooms_block_saved_and_manual_dispatch(hass) -> None:
    manager = memory_manager(hass)
    floor_plan = area_floor_plan()
    room = floor_plan.rooms[0]
    identity = room_cadence_identity(floor_plan, room.id)
    await manager.catalog.async_save_plan(
        "serial",
        "home",
        {
            "name": "Home",
            "rooms": [
                {
                    "room_id": room.id,
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                }
            ],
        },
    )
    await manager.cadence.async_set_daily_limit(
        "serial",
        room.id,
        room_identity=identity,
        limit=1,
        require_current=lambda: True,
    )
    now = dt_util.utcnow()
    daily_room_limit.record_completion(
        manager.repository.robot("serial"),
        room.id,
        identity,
        now.isoformat(),
        now=now,
    )
    services = await registered_services(hass, manager)
    session = service_session(floor_plan=floor_plan, refresh=AsyncMock())
    client = robot_client(
        async_get_active_cleaning_session_state=AsyncMock(return_value=False),
        async_get_cleaning_session_records=AsyncMock(return_value=()),
        async_get_cleaning_session_identity=AsyncMock(return_value=b"native"),
    )
    entry = SimpleNamespace(
        entry_id="entry-daily-limit",
        runtime_data=SimpleNamespace(
            session=session,
            client=client,
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        ),
    )
    context = ("vacuum.test", entry, "serial", {room.id: room.name})
    saved = ServiceCall(
        hass,
        DOMAIN,
        "run_selected_plan",
        SAVED_PLAN_SERVICE_SCHEMA({"entity_id": ["vacuum.test"], "plan": "Home"}),
    )
    manual = ServiceCall(
        hass,
        DOMAIN,
        "clean_room_sequence",
        CLEAN_ROOM_SEQUENCE_SCHEMA(
            {
                "entity_id": ["vacuum.test"],
                "rooms": [
                    {
                        "room": room.id,
                        "cleaning_mode": "vacuum",
                        "coverage_setting": "standard",
                    }
                ],
            }
        ),
    )
    execute = AsyncMock()
    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=context,
        ),
        patch(
            "custom_components.matic_robot.service_execution.async_execute_rooms",
            execute,
        ),
    ):
        preview = await registered_handler(services, "preview_plan")(
            ServiceCall(hass, DOMAIN, "preview_plan", {"plan": "Home"})
        )
        assert preview["blocker"] == "daily_limit_reached"
        assert preview["daily_limit_held_rooms"][0]["room_id"] == room.id
        for service, call in (
            ("run_selected_plan", saved),
            ("clean_room_sequence", manual),
        ):
            with pytest.raises(ServiceValidationError) as raised:
                await registered_handler(services, service)(call)
            assert raised.value.translation_key == "daily_room_limit_reached"

    execute.assert_not_awaited()


async def test_legacy_oversized_plan_cannot_be_previewed_or_dispatched(hass) -> None:
    manager = memory_manager(hass)
    floor_rooms = tuple(
        Room(
            f"room-{index}",
            f"Room {index}",
            f"protocol-{index}",
            f"wire-{index}".encode(),
            (),
        )
        for index in range(1, MAX_ROOM_SEQUENCE_SIZE + 2)
    )
    floor_plan = FloorPlan(
        42, "synthetic-partition", b"synthetic-partition", floor_rooms
    )
    room_map = {room.id: room.name for room in floor_rooms}
    manager.repository.robot("serial")["plans"]["legacy"] = {
        "name": "Legacy",
        "enabled": True,
        "run_behavior": "ordered",
        "rooms": [
            {
                "room_id": room.id,
                "cleaning_mode": "vacuum",
                "coverage_setting": "standard",
            }
            for room in floor_rooms
        ],
        "room_order": [room.id for room in floor_rooms],
    }
    with pytest.raises(RoomSequenceLimitError, match="at most 100 rooms"):
        manager.planning.preview("serial", room_map, "legacy")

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
        "run_selected_plan",
        {"entity_id": ["vacuum.test"], "plan": "Legacy"},
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=("vacuum.test", entry, "serial", room_map),
        ),
        patch(
            "custom_components.matic_robot.service_execution.async_execute_rooms",
            AsyncMock(),
        ) as execute,
        pytest.raises(ServiceValidationError) as raised,
    ):
        await registered_handler(services, "run_selected_plan")(call)

    assert raised.value.translation_key == "room_sequence_limit"
    execute.assert_not_awaited()


async def test_tokenized_saved_run_localizes_preview_failure_after_preflight(
    hass,
) -> None:
    """A preview failure after executor settlement remains recoverable."""
    manager = memory_manager(hass)
    await manager.catalog.async_save_plan(
        "serial",
        "home",
        {
            "name": "Home",
            "run_behavior": "ordered",
            "rooms": [
                {
                    "room_id": "room-office",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "quick",
                }
            ],
        },
    )
    floor_plan = area_floor_plan()
    entry = SimpleNamespace(
        entry_id="entry",
        runtime_data=SimpleNamespace(
            session=service_session(
                floor_plan=floor_plan,
                refresh=AsyncMock(),
                confirm_room_completed=MagicMock(),
            ),
            client=robot_client(
                async_get_active_cleaning_session_state=AsyncMock(return_value=False),
                async_get_cleaning_session_records=AsyncMock(return_value=()),
                async_get_cleaning_session_identity=AsyncMock(
                    return_value=b"native-task"
                ),
            ),
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        ),
    )
    services = await registered_services(hass, manager)
    context = ("vacuum.test", entry, "serial", {"room-office": "Office"})
    preview_call = ServiceCall(
        hass,
        DOMAIN,
        "preview_plan",
        SAVED_PLAN_SERVICE_SCHEMA({"entity_id": ["vacuum.test"], "plan": "Home"}),
    )
    with patch(
        "custom_components.matic_robot.service_context.saved_plan_context",
        return_value=context,
    ):
        preview = await registered_handler(services, "preview_plan")(preview_call)

    original_preview = manager.planning.preview
    preview_calls = 0

    def fail_after_initial_preview(*args, **kwargs):
        nonlocal preview_calls
        preview_calls += 1
        if preview_calls > 1:
            raise ValueError("authoritative preview unavailable")
        return original_preview(*args, **kwargs)

    manager.planning.preview = MagicMock(side_effect=fail_after_initial_preview)
    token_call = ServiceCall(
        hass,
        DOMAIN,
        "run_selected_plan",
        RUN_SELECTED_PLAN_SCHEMA(
            {
                "entity_id": ["vacuum.test"],
                "plan": "Home",
                "preview_token": preview["preview_token"],
            }
        ),
    )

    async def invoke_validation(*_args, **kwargs) -> None:
        kwargs["validate_prepared_run"]()

    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=context,
        ),
        patch(
            "custom_components.matic_robot.service_execution.async_execute_rooms",
            AsyncMock(side_effect=invoke_validation),
        ) as execute,
        pytest.raises(ServiceValidationError) as raised,
    ):
        await registered_handler(services, "run_selected_plan")(token_call)

    assert raised.value.translation_key == "invalid_plan"
    execute.assert_awaited_once()


@pytest.mark.parametrize("run_behavior", ["intelligent", "ordered"])
@pytest.mark.parametrize("changed_input", ["plan", "map", "cadence"])
async def test_run_without_preview_revalidates_after_stop_settlement(
    hass, run_behavior: str, changed_input: str
) -> None:
    """A run started without a preview rejects changed authority before dispatch."""
    manager = memory_manager(hass)
    floor_plan = area_floor_plan()
    await manager.catalog.async_save_plan(
        "serial",
        "home",
        {
            "name": "Home",
            "run_behavior": "ordered",
            "rooms": [
                {
                    "room_id": "room-office",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                    "cadence": {"scope": "plan", "mop_every_n": 2},
                }
            ],
        },
    )
    cadence = manager.repository.robot("serial")["plan_room_cadence"][
        "home"
    ].setdefault(
        "room-office",
        {"identity": None, "progress": {"mop": 0, "coverage": 0}},
    )
    session = service_session(
        floor_plan=floor_plan, refresh=AsyncMock(), confirm_room_completed=MagicMock()
    )
    client = robot_client(
        async_get_active_cleaning_session_state=AsyncMock(return_value=False),
        async_get_cleaning_session_records=AsyncMock(return_value=()),
        async_get_cleaning_session_identity=AsyncMock(return_value=b"native-task"),
        async_send_user_command=AsyncMock(),
    )
    entry = SimpleNamespace(
        entry_id="entry-legacy-revalidation",
        runtime_data=SimpleNamespace(
            session=session,
            client=client,
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        ),
    )
    context = ("vacuum.test", entry, "serial", {"room-office": "Office"})
    call = ServiceCall(
        hass,
        DOMAIN,
        "run_selected_plan",
        RUN_SELECTED_PLAN_SCHEMA(
            {
                "entity_id": ["vacuum.test"],
                "plan": "Home",
                "run_behavior": run_behavior,
            }
        ),
    )
    services = await registered_services(hass, manager)
    settlement_started = asyncio.Event()
    finish_settlement = asyncio.Event()
    room_start = AsyncMock()

    def mutate_authority() -> None:
        if changed_input == "plan":
            manager.repository.robot("serial")["plans"]["home"]["return_to_base"] = (
                False
            )
        elif changed_input == "map":
            session.floor.value = area_floor_plan(mission_id=43)
        else:
            cadence["progress"]["mop"] = 1

    async def settle_then_dispatch(*_args, **kwargs) -> None:
        settlement_started.set()
        await finish_settlement.wait()
        kwargs["validate_prepared_run"]()
        await room_start()

    execute = AsyncMock(side_effect=settle_then_dispatch)
    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=context,
        ),
        patch(
            "custom_components.matic_robot.service_execution.async_execute_rooms",
            execute,
        ),
    ):
        pending = asyncio.create_task(
            registered_handler(services, "run_selected_plan")(call)
        )
        await settlement_started.wait()
        mutate_authority()
        finish_settlement.set()
        with pytest.raises(ServiceValidationError) as raised:
            await pending

    assert raised.value.translation_key == "plan_preview_changed"
    execute.assert_awaited_once()
    room_start.assert_not_awaited()
    client.async_send_user_command.assert_not_awaited()
