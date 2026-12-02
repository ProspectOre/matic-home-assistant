"""Smart Stop previews, pending stops and explicit overrides."""

from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import probatio
import pytest
from homeassistant.core import ServiceCall
from homeassistant.exceptions import (
    ServiceValidationError,
)
from homeassistant.util import dt as dt_util

from custom_components.matic_robot.client.commands import (
    UserCommand,
)
from custom_components.matic_robot.client.models import (
    Room,
)
from custom_components.matic_robot.const import (
    DOMAIN,
)
from custom_components.matic_robot.plan_model import (
    CleaningRoom,
    plan_floor_token,
)
from custom_components.matic_robot.service_schemas import (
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
from tests.session_fakes import robot_client, verifying_write


async def test_intelligent_exact_preview_stop_and_reset_actions(hass) -> None:
    manager = memory_manager(hass)
    study = CleaningRoom("room-study", "Study", "vacuum", "quick")
    office = CleaningRoom("room-office", "Office", "mop", "heavy_duty")
    await manager.catalog.async_save_plan(
        "serial",
        "upstairs",
        {
            "name": "Upstairs",
            "enabled": True,
            "run_behavior": "ordered",
            "rooms": [
                {
                    "room_id": room.room_id,
                    "cleaning_mode": room.cleaning_mode,
                    "coverage_setting": room.coverage_setting,
                }
                for room in (study, office)
            ],
            "return_to_base": True,
        },
    )
    await manager.ledger.async_mark_started("serial", "upstairs", study)
    await manager.ledger.async_mark_completed("serial", "upstairs", study)
    services = await registered_services(hass, manager)
    floor_plan = area_floor_plan()
    floor_plan = replace(
        floor_plan,
        rooms=(
            Room(
                "room-study",
                "Study",
                "protocol-study",
                b"study",
                floor_plan.rooms[0].boundary,
            ),
            Room(
                "room-office",
                "Office",
                "protocol-office",
                b"office",
                floor_plan.rooms[0].boundary,
            ),
        ),
    )
    session = service_session(
        floor_plan=floor_plan,
        refresh=AsyncMock(),
        discard_current_room=MagicMock(),
        confirm_room_completed=MagicMock(),
    )
    client = robot_client(
        async_get_active_cleaning_session_state=AsyncMock(return_value=False),
        async_get_cleaning_session_records=AsyncMock(return_value=()),
        async_get_cleaning_session_identity=AsyncMock(return_value=b"native-task"),
        async_send_user_command=AsyncMock(),
    )
    session.client = client
    entry = SimpleNamespace(
        entry_id="entry",
        runtime_data=SimpleNamespace(
            session=session,
            client=client,
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        ),
    )
    context = (
        "vacuum.test",
        entry,
        "serial",
        {"room-study": "Study", "room-office": "Office"},
    )

    plan = {"entity_id": ["vacuum.test"], "plan": "Upstairs"}

    def run_call(**options: str) -> ServiceCall:
        return ServiceCall(
            hass,
            DOMAIN,
            "run_selected_plan",
            RUN_SELECTED_PLAN_SCHEMA({**plan, **options}),
        )

    async def exercise_managed_command(*_args, **kwargs) -> None:
        token = manager.control.begin_managed_motion("serial")
        try:
            await kwargs["managed_user_command"](token, UserCommand.STOP)
        finally:
            manager.control.end_managed_motion("serial", token)

    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=context,
        ),
        patch(
            "custom_components.matic_robot.service_execution.async_execute_rooms",
            AsyncMock(side_effect=exercise_managed_command),
        ) as execute,
    ):
        for options in (
            {"run_behavior": "intelligent"},
            {"run_behavior": "ordered"},
            {},
        ):
            await registered_handler(services, "run_selected_plan")(run_call(**options))
        preview = await registered_handler(services, "preview_plan")(
            ServiceCall(hass, DOMAIN, "preview_plan", SAVED_PLAN_SERVICE_SCHEMA(plan))
        )

    assert execute.await_count == 3
    dispatched_orders = [
        [
            (room.room_id, room.cleaning_mode, room.coverage_setting)
            for room in args.args[5]
        ]
        for args in execute.await_args_list
    ]
    assert dispatched_orders == [
        [
            ("room-office", "mop", "heavy_duty"),
            ("room-study", "vacuum", "quick"),
        ],
        [
            ("room-study", "vacuum", "quick"),
            ("room-office", "mop", "heavy_duty"),
        ],
        [
            ("room-study", "vacuum", "quick"),
            ("room-office", "mop", "heavy_duty"),
        ],
    ]
    with pytest.raises(probatio.Invalid):
        run_call(run_behavior="fastest")
    assert "intelligent" not in execute.await_args_list[0].kwargs
    assert execute.await_args_list[0].kwargs["robot"].refresh is (
        session.heartbeat.async_request_refresh
    )
    assert "intelligent" not in execute.await_args_list[1].kwargs
    assert "intelligent" not in execute.await_args_list[2].kwargs
    floor_guard = execute.await_args_list[0].kwargs["floor_is_current"]
    assert execute.await_args_list[0].kwargs["floor_token"] == plan_floor_token(
        floor_plan
    )
    assert floor_guard() is True
    session.floor.value = replace(
        floor_plan,
        rooms=tuple(replace(room, name="The Study") for room in floor_plan.rooms),
    )
    assert floor_guard() is False
    session.floor.value = replace(
        floor_plan,
        rooms=tuple(
            replace(room, name="Office" if room.name == "Study" else "Study")
            for room in floor_plan.rooms
        ),
    )
    assert floor_guard() is False
    session.floor.value = replace(
        floor_plan,
        rooms=tuple(
            replace(room, boundary=tuple((x + 0.025, y) for x, y in room.boundary))
            for room in floor_plan.rooms
        ),
    )
    assert floor_guard() is True
    session.floor.value = area_floor_plan(mission_id=43)
    assert floor_guard() is False
    session.floor.value = floor_plan
    assert client.async_send_user_command.await_count == 3
    assert "stop_fence_expires_at" in manager.repository.robot("serial")
    assert preview["plan_name"] == "Upstairs"
    assert preview["run_behavior"] == "ordered"
    assert preview["rooms"][0]["room_id"] == "room-study"
    assert preview["rooms"][1]["room_id"] == "room-office"
    assert len(preview["preview_token"]) == 64

    token_call = ServiceCall(
        hass,
        DOMAIN,
        "run_selected_plan",
        RUN_SELECTED_PLAN_SCHEMA(
            {
                "entity_id": ["vacuum.test"],
                "plan": "Upstairs",
                "preview_token": preview["preview_token"],
            }
        ),
    )

    async def validate_tokenized_run(*_args, **kwargs) -> None:
        assert "intelligent" not in kwargs
        kwargs["validate_prepared_run"]()

    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=context,
        ),
        patch(
            "custom_components.matic_robot.service_execution.async_execute_rooms",
            AsyncMock(side_effect=validate_tokenized_run),
        ) as token_execute,
    ):
        await registered_handler(services, "run_selected_plan")(token_call)
    token_execute.assert_awaited_once()

    # A preview covers the saved order only, so another order needs a new one.
    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=context,
        ),
        patch(
            "custom_components.matic_robot.service_execution.async_execute_rooms",
            AsyncMock(),
        ) as other_order_execute,
        pytest.raises(ServiceValidationError, match="preview is stale"),
    ):
        await registered_handler(services, "run_selected_plan")(
            run_call(preview_token=preview["preview_token"], run_behavior="intelligent")
        )
    other_order_execute.assert_not_awaited()

    async def mutate_saved_plan_before_dispatch(*_args, **kwargs) -> None:
        manager.repository.robot("serial")["plans"]["upstairs"]["return_to_base"] = (
            False
        )
        kwargs["validate_prepared_run"]()

    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=context,
        ),
        patch(
            "custom_components.matic_robot.service_execution.async_execute_rooms",
            AsyncMock(side_effect=mutate_saved_plan_before_dispatch),
        ) as changed_execute,
        pytest.raises(ServiceValidationError, match="resolution changed") as raised,
    ):
        await registered_handler(services, "run_selected_plan")(token_call)
    changed_execute.assert_awaited_once()
    assert raised.value.translation_key == "plan_preview_changed"

    manager.repository.robot("serial")["plans"]["upstairs"]["return_to_base"] = True
    manager.repository.robot("serial")["plans"]["upstairs"]["return_to_base"] = False
    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=context,
        ),
        patch(
            "custom_components.matic_robot.service_execution.async_execute_rooms",
            AsyncMock(),
        ) as stale_execute,
        pytest.raises(ServiceValidationError, match="preview is stale") as raised,
    ):
        await registered_handler(services, "run_selected_plan")(token_call)
    stale_execute.assert_not_awaited()
    assert raised.value.translation_key == "plan_preview_changed"
    manager.repository.robot("serial")["plans"]["upstairs"]["return_to_base"] = True

    lock = manager.control.lock("serial")
    await lock.acquire()
    manager.control.prepare_run("serial")
    stop = ServiceCall(
        hass, DOMAIN, "stop_intelligent_cleaning", {"entity_id": ["vacuum.test"]}
    )
    with patch(
        "custom_components.matic_robot.service_context.saved_plan_context",
        return_value=context,
    ):
        await registered_handler(services, "stop_intelligent_cleaning")(stop)
    assert manager.control.cancellation_event("serial").is_set()
    session.heartbeat.async_discard_current_room.assert_called_once_with()
    lock.release()
    services.async_call.assert_awaited_with(
        "vacuum",
        "return_to_base",
        {"entity_id": "vacuum.test"},
        blocking=True,
        context=stop.context,
    )

    plan = manager.catalog.plan("serial", "upstairs")
    plan_id = plan.pop("id")
    plan["rooms"][0]["smart_stop"] = True
    plan["rooms"][0]["smart_stop_threshold"] = 50
    await manager.catalog.async_save_plan("serial", plan_id, plan, select=False)
    services.async_call.reset_mock()
    stop = ServiceCall(
        hass,
        DOMAIN,
        "stop_intelligent_cleaning",
        {"entity_id": ["vacuum.test"], "include_unmanaged": True},
    )
    await lock.acquire()
    manager.control.prepare_run("serial")
    await manager.ledger.async_mark_started(
        "serial",
        "upstairs",
        CleaningRoom("room-study", "Study", "vacuum", "quick"),
    )
    try:
        with patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=context,
        ):
            await registered_handler(services, "stop_intelligent_cleaning")(stop)
        services.async_call.assert_not_awaited()
        assert manager.control.finish_room_event("serial").is_set()
    finally:
        lock.release()

    reset = ServiceCall(
        hass,
        DOMAIN,
        "reset_plan_history",
        {"entity_id": ["vacuum.test"], "plan": "Upstairs", "all_plans": False},
    )
    with patch(
        "custom_components.matic_robot.service_context.saved_plan_context",
        return_value=context,
    ):
        await registered_handler(services, "reset_plan_history")(reset)


async def test_stop_now_only_overrides_the_matching_pending_smart_stop(hass) -> None:
    manager = memory_manager(hass)
    manager.repository.robot("serial")["plans"]["upstairs"] = {
        "name": "Upstairs",
        "finish_current_room": True,
        "finish_current_room_threshold": 50,
        "rooms": [
            {
                "room_id": "room-study",
                "name": "Study",
                "cleaning_mode": "vacuum",
                "coverage_setting": "quick",
            }
        ],
    }
    services = await registered_services(hass, manager)
    session = service_session(discard_current_room=MagicMock())
    entry = SimpleNamespace(runtime_data=SimpleNamespace(session=session))
    context = ("vacuum.test", entry, "serial", {"room-study": "Study"})
    run_id = "smart-stop-run"
    await manager.ledger.async_begin_run(
        "serial",
        "upstairs",
        run_id,
        1,
        trigger="test",
        service="test",
        finish_current_room=True,
    )
    await manager.recovery.async_set_recovery_checkpoint(
        "serial",
        run_id,
        {"rooms": [], "leg_index": 0, "phase": "ready"},
    )
    room = CleaningRoom("room-study", "Study", "vacuum", "quick")
    await manager.ledger.async_mark_started("serial", "upstairs", room, run_id=run_id)
    active = manager.repository.robot("serial")["active_plan"]
    active["active_elapsed_seconds"] = 60
    active["active_segment_started"] = None
    manager.control.finish_room_event("serial").set()
    await manager.recovery.async_checkpoint_stop_intent(
        "serial", "after_room", run_id=run_id
    )
    lock = manager.control.lock("serial")
    await lock.acquire()
    stop = ServiceCall(
        hass,
        DOMAIN,
        "stop_intelligent_cleaning",
        {
            "entity_id": ["vacuum.test"],
            "stop_now": True,
            "expected_run_id": run_id,
        },
    )
    try:
        await manager.ledger.async_mark_verifying(
            "serial", "upstairs", room, checkpoint=verifying_write(dt_util.utcnow())
        )
        verifying = manager.history.snapshot("serial")["active_plan"]
        assert verifying["smart_stop_phase"] == "verifying_completion"
        with patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=context,
        ):
            with pytest.raises(ServiceValidationError) as raised:
                await registered_handler(services, "stop_intelligent_cleaning")(stop)
            assert raised.value.translation_key == "smart_stop_not_pending"
            assert manager.control.finish_room_event("serial").is_set()
            assert not manager.control.cancellation_event("serial").is_set()
            services.async_call.assert_not_awaited()
            manager.repository.robot("serial")["active_plan"]["status"] = "running"
            await registered_handler(services, "stop_intelligent_cleaning")(stop)
    finally:
        lock.release()
    assert (
        manager.history.snapshot("serial")["active_plan"]["smart_stop_pending"] is False
    )
    assert manager.control.finish_room_event("serial").is_set() is False
    session.heartbeat.async_discard_current_room.assert_called_once_with()
    services.async_call.assert_awaited_once_with(
        "vacuum",
        "return_to_base",
        {"entity_id": "vacuum.test"},
        blocking=True,
        context=stop.context,
    )
    repeated = ServiceCall(
        hass,
        DOMAIN,
        "stop_intelligent_cleaning",
        {
            "entity_id": ["vacuum.test"],
            "stop_now": True,
            "expected_run_id": run_id,
        },
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=context,
        ),
        pytest.raises(ServiceValidationError) as raised,
    ):
        await registered_handler(services, "stop_intelligent_cleaning")(repeated)
    assert raised.value.translation_key == "smart_stop_not_pending"
    services.async_call.assert_awaited_once()


async def test_managed_actions_ignore_inactive_stop(hass) -> None:
    manager = memory_manager(hass)
    await manager.catalog.async_save_plan(
        "serial",
        "disabled",
        {"name": "Disabled", "enabled": False, "rooms": []},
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
    missing = ServiceCall(
        hass,
        DOMAIN,
        "preview_plan",
        SAVED_PLAN_SERVICE_SCHEMA({"entity_id": ["vacuum.test"], "plan": "Missing"}),
    )
    stop = ServiceCall(
        hass, DOMAIN, "stop_intelligent_cleaning", {"entity_id": ["vacuum.test"]}
    )
    reset_missing = ServiceCall(
        hass,
        DOMAIN,
        "reset_plan_history",
        {"entity_id": ["vacuum.test"], "plan": "Missing", "all_plans": False},
    )
    disabled = ServiceCall(
        hass,
        DOMAIN,
        "preview_plan",
        SAVED_PLAN_SERVICE_SCHEMA({"entity_id": ["vacuum.test"], "plan": "Disabled"}),
    )
    with patch(
        "custom_components.matic_robot.service_context.saved_plan_context",
        return_value=context,
    ):
        with pytest.raises(ServiceValidationError, match="Unknown"):
            await registered_handler(services, "preview_plan")(missing)
        with pytest.raises(ServiceValidationError, match="Unknown"):
            await registered_handler(services, "run_selected_plan")(missing)
        with pytest.raises(ServiceValidationError, match="Unknown"):
            await registered_handler(services, "reset_plan_history")(reset_missing)
        with pytest.raises(ServiceValidationError, match="turned off"):
            await registered_handler(services, "preview_plan")(disabled)
        await registered_handler(services, "stop_intelligent_cleaning")(stop)
    services.async_call.assert_not_awaited()


@pytest.mark.parametrize("include_unmanaged", [False, True])
async def test_stop_resolves_unmanaged_cleaning_without_a_room_map(
    hass, include_unmanaged
) -> None:
    manager = memory_manager(hass)
    services = await registered_services(hass, manager)
    session = service_session(discard_current_room=MagicMock())
    entry = SimpleNamespace(runtime_data=SimpleNamespace(session=session))
    stop = ServiceCall(
        hass,
        DOMAIN,
        "stop_intelligent_cleaning",
        {"entity_id": ["vacuum.test"], "include_unmanaged": include_unmanaged},
    )
    with patch(
        "custom_components.matic_robot.service_context.saved_plan_context",
        return_value=("vacuum.test", entry, "serial", {}),
    ) as resolve:
        await registered_handler(services, "stop_intelligent_cleaning")(stop)
    resolve.assert_called_once_with(hass, ["vacuum.test"], require_rooms=False)
    if include_unmanaged:
        session.heartbeat.async_discard_current_room.assert_called_once_with()
        services.async_call.assert_awaited_once_with(
            "vacuum",
            "return_to_base",
            {"entity_id": "vacuum.test"},
            blocking=True,
            context=stop.context,
        )
    else:
        session.heartbeat.async_discard_current_room.assert_not_called()
        services.async_call.assert_not_awaited()
