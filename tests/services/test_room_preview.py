"""Room defaults, preflight permissions and preview tokens."""

import asyncio
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from homeassistant.core import Context, ServiceCall
from homeassistant.exceptions import (
    ServiceValidationError,
    Unauthorized,
    UnknownUser,
)

from custom_components.matic_robot.client.commands import (
    CleaningMode,
    CoverageSetting,
    UserCommand,
)
from custom_components.matic_robot.client.models import (
    FloorPlan,
    Room,
)
from custom_components.matic_robot.const import (
    DOMAIN,
)
from custom_components.matic_robot.plan_model import (
    MANUAL_ROOM_SEQUENCE_PLAN_ID,
    CleaningRoom,
    plan_floor_token,
)
from custom_components.matic_robot.service_plans import (
    plan_cadence_bindings,
)
from custom_components.matic_robot.service_schemas import (
    CLEAN_ROOM_SEQUENCE_SCHEMA,
    PREVIEW_ROOM_SEQUENCE_SCHEMA,
)
from tests.plans.fakes import memory_manager
from tests.service_fakes import (
    area_floor_plan,
    registered_handler,
    registered_services,
    service_session,
)
from tests.session_fakes import robot_client


async def test_rejected_room_run_cannot_release_its_replacements_identity(
    hass, monkeypatch
) -> None:
    manager = memory_manager(hass)
    services = await registered_services(hass, manager)
    clean = registered_handler(services, "clean_room_sequence")
    floor = area_floor_plan()
    room = floor.rooms[0]
    entry = SimpleNamespace(
        entry_id="entry",
        runtime_data=SimpleNamespace(
            session=service_session(floor_plan=floor),
            slam_map=SimpleNamespace(
                floor_plan_is_current=lambda current: current == floor
            ),
        ),
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.service_context.saved_plan_context",
        lambda *_args, **_kwargs: (
            "vacuum.test",
            entry,
            "serial",
            {room.id: room.name},
        ),
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.service_execution.RobotPort.for_entry",
        MagicMock(),
    )
    call = ServiceCall(
        hass,
        DOMAIN,
        "clean_room_sequence",
        CLEAN_ROOM_SEQUENCE_SCHEMA(
            {"entity_id": ["vacuum.test"], "rooms": [{"room": room.name}]}
        ),
    )
    finish = asyncio.Event()
    plan_ids = []

    async def execute(_hass, execution_call, *_args, on_started, **_kwargs):
        plan_ids.append(execution_call.data["plan_id"])
        if len(plan_ids) == 1:
            raise RuntimeError("first run refused")
        on_started("second-run")
        await finish.wait()
        return "second-run"

    monkeypatch.setattr(
        "custom_components.matic_robot.service_execution.async_execute_rooms", execute
    )
    start = manager.control.async_start_run

    async def retry_before_caller_receives_error(*args, **kwargs):
        try:
            return await start(*args, **kwargs)
        except RuntimeError:
            assert await clean(call) == {"run_id": "second-run"}
            raise

    monkeypatch.setattr(
        manager.control, "async_start_run", retry_before_caller_receives_error
    )
    try:
        with pytest.raises(RuntimeError, match="first run refused"):
            await clean(call)
        first, second = plan_ids
        assert first == second
        assert manager.catalog.transient_definitions.plan("serial", second) is not None
        assert manager.catalog.manual_room_sequence_reservations["serial"] == {second}
    finally:
        finish.set()
        await hass.async_block_till_done(wait_background_tasks=True)
    assert manager.catalog.transient_definitions.plan("serial", second) is None
    assert "serial" not in manager.catalog.manual_room_sequence_reservations


async def test_clean_room_sequence_uses_configured_defaults_for_omitted_settings(
    hass,
) -> None:
    manager = memory_manager(hass)
    services = await registered_services(hass, manager)
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (
            Room("room-office", "Office", "office", b"office", ()),
            Room("room-study", "Study", "study", b"study", ()),
        ),
    )
    session = service_session(
        floor_plan=floor_plan, refresh=AsyncMock(), confirm_room_completed=MagicMock()
    )
    entry = SimpleNamespace(
        entry_id="entry",
        runtime_data=SimpleNamespace(
            session=session,
            cleaning_mode=CleaningMode.MOP,
            coverage_setting=CoverageSetting.HEAVY_DUTY,
            client=robot_client(
                async_get_active_cleaning_session_state=AsyncMock(return_value=False),
                async_get_cleaning_session_records=AsyncMock(return_value=()),
                async_get_cleaning_session_identity=AsyncMock(
                    return_value=b"native-task"
                ),
                async_send_user_command=AsyncMock(),
            ),
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        ),
    )
    session.client = entry.runtime_data.client
    call = ServiceCall(
        hass,
        DOMAIN,
        "clean_room_sequence",
        CLEAN_ROOM_SEQUENCE_SCHEMA(
            {
                "entity_id": ["vacuum.test"],
                "rooms": [
                    {
                        "room": "Study",
                        "cleaning_mode": "vacuum",
                        "coverage_setting": "quick",
                    },
                    {"room": "Office"},
                ],
            }
        ),
    )
    # Existing room-sequence callers keep their saved per-room settings unless
    # they explicitly opt into shared cadence.
    assert call.data["use_room_schedule"] is False

    async def exercise_sequence(*_args, **kwargs) -> None:
        assert kwargs["floor_is_current"]() is True
        original_floor = session.floor.value
        session.floor.value = replace(
            original_floor,
            rooms=tuple(
                replace(room, name="The Study") for room in original_floor.rooms
            ),
        )
        assert kwargs["floor_is_current"]() is False
        session.floor.value = original_floor
        token = manager.control.begin_managed_motion("serial")
        try:
            await kwargs["managed_user_command"](token, UserCommand.STOP)
        finally:
            manager.control.end_managed_motion("serial", token)

    execute = AsyncMock(side_effect=exercise_sequence)
    dock_after_stop = MagicMock()
    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=(
                "vacuum.test",
                entry,
                "serial",
                {"room-office": "Office", "room-study": "Study"},
            ),
        ),
        patch(
            "custom_components.matic_robot.service_execution.async_execute_rooms",
            execute,
        ),
        patch(
            "custom_components.matic_robot.managed_dispatch.schedule_dock_after_stop",
            dock_after_stop,
        ),
    ):
        await registered_handler(services, "clean_room_sequence")(call)

    rooms = execute.await_args.args[5]
    assert rooms == [
        CleaningRoom("room-study", "Study", "vacuum", "quick"),
        CleaningRoom("room-office", "Office", "mop", "heavy_duty"),
    ]
    assert "intelligent" not in execute.await_args.kwargs
    assert execute.await_args.args[1].data["plan_id"] == MANUAL_ROOM_SEQUENCE_PLAN_ID
    assert execute.await_args.args[1].data["return_to_base"] is True
    assert execute.await_args.kwargs["floor_token"] == plan_floor_token(floor_plan)
    entry.runtime_data.client.async_send_user_command.assert_awaited_once_with(
        UserCommand.STOP
    )
    session.heartbeat.async_request_refresh.assert_awaited_once_with()
    dock_after_stop.assert_called_once()


async def test_preview_room_sequence_matches_dispatch_and_rejects_stale_token(
    hass,
) -> None:
    hass.auth = SimpleNamespace(
        async_get_user=AsyncMock(return_value=SimpleNamespace(is_admin=True))
    )
    admin_context = Context(user_id="preview-admin")
    manager = memory_manager(hass)
    floor_plan = area_floor_plan()
    room = floor_plan.rooms[0]
    second_room = Room(
        "room-study",
        "Study",
        "protocol-study",
        b"study",
        ((5, 0), (9, 0), (9, 4), (5, 4)),
    )
    floor_plan = replace(floor_plan, rooms=(room, second_room))
    identity = plan_cadence_bindings(
        SimpleNamespace(
            runtime_data=SimpleNamespace(
                session=service_session(floor_plan=floor_plan),
                slam_map=SimpleNamespace(
                    floor_plan_is_current=MagicMock(return_value=True)
                ),
            )
        )
    )[1][room.id]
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
                    "cadence": {
                        "scope": "shared",
                        "mop_every_n": 2,
                        "coverage_every_n": 2,
                        "periodic_coverage_setting": "quick",
                    },
                }
            ],
        },
        floor_token=plan_floor_token(floor_plan),
        room_identities={room.id: identity},
    )
    schedule = manager.repository.robot("serial")["shared_room_cadence"][room.id]
    schedule["progress"] = {"mop": 1, "coverage": 1}
    entry = SimpleNamespace(
        entry_id="entry-preview",
        runtime_data=SimpleNamespace(
            session=service_session(
                floor_plan=floor_plan,
                refresh=AsyncMock(),
                confirm_room_completed=MagicMock(),
            ),
            client=robot_client(
                async_get_active_cleaning_session_state=AsyncMock(return_value=False),
                async_get_cleaning_session_records=AsyncMock(return_value=()),
                async_get_cleaning_session_identity=AsyncMock(return_value=b"native"),
                async_send_user_command=AsyncMock(),
            ),
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        ),
    )
    services = await registered_services(hass, manager)
    input_data = {
        "entity_id": ["vacuum.test"],
        "rooms": [
            {
                "room": room.id,
                "cleaning_mode": "vacuum",
                "coverage_setting": "standard",
            },
            {
                "room": second_room.id,
                "cleaning_mode": "mop",
                "coverage_setting": "heavy_duty",
            },
        ],
        "use_room_schedule": True,
    }
    preview_call = ServiceCall(
        hass,
        DOMAIN,
        "preview_room_sequence",
        PREVIEW_ROOM_SEQUENCE_SCHEMA(input_data),
        context=admin_context,
    )
    context = (
        "vacuum.test",
        entry,
        "serial",
        {room.id: room.name, second_room.id: second_room.name},
    )
    with patch(
        "custom_components.matic_robot.service_context.saved_plan_context",
        return_value=context,
    ):
        preview = await registered_handler(services, "preview_room_sequence")(
            preview_call
        )

    assert len(preview["preview_token"]) == 64
    assert preview["rooms"][0]["cleaning_mode"] == "vacuum_and_mop"
    assert preview["rooms"][0]["cadence_reasons"] == ["mop_due", "coverage_due"]
    assert preview["rooms"][0]["coverage_setting"] == "quick"
    assert [item["room_id"] for item in preview["rooms"]] == [
        room.id,
        second_room.id,
    ]
    assert preview["rooms"][1]["cleaning_mode"] == "mop"

    async def execute_sequence(*_args, **kwargs) -> None:
        # The managed executor invokes this after its stop/checkpoint awaits;
        # keep the service regression at the same TOCTOU boundary.
        kwargs["validate_prepared_run"]()

    execute = AsyncMock(side_effect=execute_sequence)
    dispatch_data = {**input_data, "preview_token": preview["preview_token"]}
    dispatch_call = ServiceCall(
        hass,
        DOMAIN,
        "clean_room_sequence",
        CLEAN_ROOM_SEQUENCE_SCHEMA(dispatch_data),
    )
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
        await registered_handler(services, "clean_room_sequence")(dispatch_call)
    assert (
        execute.await_args.args[5][0].cleaning_mode
        == preview["rooms"][0]["cleaning_mode"]
    )
    assert (
        execute.await_args.args[5][0].coverage_setting
        == preview["rooms"][0]["coverage_setting"]
    )
    assert [item.room_id for item in execute.await_args.args[5]] == [
        room.id,
        second_room.id,
    ]

    duplicate_input = {
        "entity_id": ["vacuum.test"],
        "rooms": [
            {
                "room": room.id,
                "cleaning_mode": "vacuum",
                "coverage_setting": "standard",
            },
            {
                "room": room.name,
                "cleaning_mode": "mop",
                "coverage_setting": "heavy_duty",
            },
        ],
    }
    for duplicate_data in (
        duplicate_input,
        {**duplicate_input, "use_room_schedule": True},
    ):
        duplicate_preview_call = ServiceCall(
            hass,
            DOMAIN,
            "preview_room_sequence",
            PREVIEW_ROOM_SEQUENCE_SCHEMA(duplicate_data),
            context=admin_context,
        )
        with (
            patch(
                "custom_components.matic_robot.service_context.saved_plan_context",
                return_value=context,
            ),
            pytest.raises(ServiceValidationError, match="more than once"),
        ):
            await registered_handler(services, "preview_room_sequence")(
                duplicate_preview_call
            )

        duplicate_dispatch = ServiceCall(
            hass,
            DOMAIN,
            "clean_room_sequence",
            CLEAN_ROOM_SEQUENCE_SCHEMA(duplicate_data),
        )
        execute.reset_mock()
        with (
            patch(
                "custom_components.matic_robot.service_context.saved_plan_context",
                return_value=context,
            ),
            patch(
                "custom_components.matic_robot.service_execution.async_execute_rooms",
                execute,
            ),
            pytest.raises(ServiceValidationError, match="more than once"),
        ):
            await registered_handler(services, "clean_room_sequence")(
                duplicate_dispatch
            )
        execute.assert_not_awaited()

    async def mutate_before_dispatch(*_args, **kwargs) -> None:
        schedule["progress"] = {"mop": 0, "coverage": 0}
        schedule["policy"]["do_mop_next"] = True
        kwargs["validate_prepared_run"]()

    execute_with_mutation = AsyncMock(side_effect=mutate_before_dispatch)
    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=context,
        ),
        patch(
            "custom_components.matic_robot.service_execution.async_execute_rooms",
            execute_with_mutation,
        ),
        pytest.raises(ServiceValidationError, match="resolution changed") as raised,
    ):
        await registered_handler(services, "clean_room_sequence")(dispatch_call)
    execute_with_mutation.assert_awaited_once()
    assert raised.value.translation_key == "room_sequence_preview_changed"

    schedule["progress"] = {"mop": 1, "coverage": 1}
    schedule["policy"]["do_mop_next"] = False
    schedule["identity"] = identity

    async def invalidate_identity(*_args, **kwargs) -> None:
        schedule["identity"] = "0" * 64
        kwargs["validate_prepared_run"]()

    execute_with_invalid_map = AsyncMock(side_effect=invalidate_identity)
    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=context,
        ),
        patch(
            "custom_components.matic_robot.service_execution.async_execute_rooms",
            execute_with_invalid_map,
        ),
        pytest.raises(ServiceValidationError) as invalid_map,
    ):
        await registered_handler(services, "clean_room_sequence")(dispatch_call)
    assert invalid_map.value.translation_key == "invalid_plan"
    assert "different map" in str(invalid_map.value.__cause__)
    execute_with_invalid_map.assert_awaited_once()

    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=context,
        ),
        pytest.raises(ServiceValidationError) as invalid_preview,
    ):
        await registered_handler(services, "preview_room_sequence")(preview_call)
    assert invalid_preview.value.translation_key == "invalid_plan"

    schedule["identity"] = identity
    schedule["progress"] = {"mop": 0, "coverage": 0}
    schedule["policy"]["do_mop_next"] = True
    stale_call = ServiceCall(
        hass,
        DOMAIN,
        "clean_room_sequence",
        CLEAN_ROOM_SEQUENCE_SCHEMA(dispatch_data),
    )
    execute.reset_mock()
    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=context,
        ),
        pytest.raises(ServiceValidationError, match="preview is stale") as raised,
    ):
        await registered_handler(services, "clean_room_sequence")(stale_call)
    execute.assert_not_awaited()
    assert raised.value.translation_key == "room_sequence_preview_changed"


async def test_preview_room_sequence_requires_administrator(hass) -> None:
    hass.auth = SimpleNamespace(
        async_get_user=AsyncMock(return_value=SimpleNamespace(is_admin=False))
    )
    services = await registered_services(hass)
    call = ServiceCall(
        hass,
        DOMAIN,
        "preview_room_sequence",
        PREVIEW_ROOM_SEQUENCE_SCHEMA(
            {
                "entity_id": ["vacuum.test"],
                "rooms": [
                    {
                        "room": "room-office",
                        "cleaning_mode": "vacuum",
                        "coverage_setting": "standard",
                    }
                ],
            }
        ),
        context=Context(user_id="restricted-user"),
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.resolve_loaded_matic_vacuums",
            return_value=["vacuum.test"],
        ),
        pytest.raises(Unauthorized),
    ):
        await registered_handler(services, "preview_room_sequence")(call)

    hass.auth.async_get_user.return_value = None
    with pytest.raises(UnknownUser):
        await registered_handler(services, "preview_room_sequence")(call)

    anonymous_call = ServiceCall(
        hass,
        DOMAIN,
        "preview_room_sequence",
        call.data,
        context=Context(),
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.resolve_loaded_matic_vacuums",
            return_value=["vacuum.test"],
        ),
        pytest.raises(Unauthorized),
    ):
        await registered_handler(services, "preview_room_sequence")(anonymous_call)
