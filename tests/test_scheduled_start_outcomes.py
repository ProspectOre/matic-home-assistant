"""Scheduled starts retain the reason and distinguish uncertain sends."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from custom_components.matic_robot import plan_schedules as schedules
from custom_components.matic_robot.client import CleaningSchedule, RobotTelemetry
from custom_components.matic_robot.managed_dispatch import ScheduleContext
from custom_components.matic_robot.native_schedules import (
    refill_near,
    schedule_occurrences,
)
from custom_components.matic_robot.scheduled_start import (
    ScheduledStartDeferred,
    ScheduledStartEnded,
    ScheduledStartUnconfirmed,
)
from custom_components.matic_robot.service_execution import _async_start
from tests.test_plan_schedules import MINUTE, NINE, Robot, _refill
from tests.test_plan_schedules import robot as robot
from tests.test_plan_schedules import utc as utc


@pytest.mark.parametrize(
    "reason", ["rooms_occupied", "robot_busy", "robot_unavailable"]
)
async def test_a_pre_send_refusal_waits_for_the_next_look(
    robot: Robot, reason: str
) -> None:
    # The service found a changed condition after the scheduler's initial check.
    robot.refusal = ScheduledStartDeferred(reason)
    await robot.at(NINE)
    assert robot.schedules.waiting == {"s-1": reason}
    assert robot.schedules.all[0].last is None
    robot.refusal = None
    assert await robot.at(NINE + 5 * MINUTE) == schedules.LastStart(NINE, "started")
    assert len(robot.calls) == 2


async def test_an_uncertain_send_is_never_retried_or_called_not_started(
    robot: Robot,
) -> None:
    robot.refusal = ScheduledStartUnconfirmed("The reply was lost")
    assert await robot.at(NINE) == schedules.LastStart(NINE, "skipped", "unconfirmed")
    await robot.at(NINE + MINUTE)
    assert len(robot.calls) == 1


async def test_a_scheduled_run_ending_without_dispatch_is_not_started() -> None:
    control = SimpleNamespace()

    async def start(_hass, run, _name, *, wait):
        return await run(lambda _id: None)

    control.async_start_run = start

    async def run(_started):
        return "cancelled"

    call = SimpleNamespace(
        service="run_selected_plan", data={}, context=ScheduleContext()
    )
    with pytest.raises(ScheduledStartEnded):
        await _async_start(None, SimpleNamespace(control=control), call, run)


async def test_wait_reason_survives_reload(robot: Robot) -> None:
    robot.state.cleaning = True
    await robot.at(NINE)
    restored = schedules.PlanSchedules(robot.hass, "entry")
    await restored.async_load()
    assert restored.waiting == {"s-1": "robot_busy"}


@pytest.mark.parametrize("offset", [-2, 2])
@pytest.mark.parametrize("midnight", [False, True])
def test_refill_margin_includes_both_endpoints(offset: int, midnight: bool) -> None:
    now = datetime(2026, 12, 7, 0 if midnight else 9, tzinfo=UTC)
    at = now + timedelta(minutes=offset)
    refill = _refill(at.hour * 60 + at.minute)
    assert refill_near((refill,), "UTC", now, timedelta(minutes=2))


@pytest.mark.parametrize("offset", [-2, 2])
@pytest.mark.parametrize("midnight", [False, True])
async def test_native_clean_margin_includes_both_endpoints(
    robot: Robot, offset: int, midnight: bool
) -> None:
    now = datetime(2026, 12, 7, 0 if midnight else 9, tzinfo=UTC)
    at = now + timedelta(minutes=offset)
    native = CleaningSchedule(
        name="Native",
        weekdays=("monday", "sunday"),
        minute_of_day=at.hour * 60 + at.minute,
        timezone="UTC",
        ordered=True,
        enabled=True,
        room_ids=(),
        cleaning_mode="vacuum",
    )
    robot.session.telemetry.value = RobotTelemetry(
        scheduled_cleanings=1, schedules=(native,), timezone="UTC"
    )
    runner = schedules.PlanScheduleRunner(robot.hass, robot.entry)
    with patch.object(schedules, "schedule_occurrences", schedule_occurrences):
        assert runner._busy(now)


@pytest.mark.parametrize("unsupported", [False, True])
async def test_unread_native_schedules_hold_the_plan(
    robot: Robot, unsupported: bool
) -> None:
    robot.session.telemetry.value = RobotTelemetry(scheduled_cleanings=None)
    if unsupported:
        robot.entry.runtime_data.client.endpoint_health["schedule_events"] = (
            "EndpointUnsupportedError"
        )
    await robot.at(NINE)
    if unsupported:
        assert len(robot.calls) == 1
    else:
        assert robot.schedules.waiting == {"s-1": "robot_unavailable"}
        assert robot.calls == []


@pytest.mark.parametrize("stage", ["started", "ended", "attempted", "sent"])
async def test_scheduled_service_distinguishes_start_boundaries(stage: str) -> None:
    context = ScheduleContext()
    call = SimpleNamespace(service="run_selected_plan", data={}, context=context)

    async def start(_hass, run, _name, *, wait):
        assert not wait
        return await run(lambda _id: None)  # The service owns the callback.

    async def run(started):
        if stage == "started":
            started("run")
        elif stage == "attempted":
            context.attempted = True
        elif stage == "sent":
            context.mark_sent()
        return "run"

    manager = SimpleNamespace(control=SimpleNamespace(async_start_run=start))
    if stage == "started":
        assert await _async_start(None, manager, call, run) == {"run_id": "run"}
    else:
        error = ScheduledStartEnded if stage == "ended" else ScheduledStartUnconfirmed
        with pytest.raises(error):
            await _async_start(None, manager, call, run)


@pytest.mark.parametrize(
    ("reason", "expected"),
    [
        ("NATIVE_SESSION_ACTIVE", "robot_busy"),
        ("IDENTITY_CHANGED", "robot_busy"),
        ("IDENTITY_UNAVAILABLE", "robot_unavailable"),
        ("ACTIVITY_UNAVAILABLE", "robot_unavailable"),
    ],
)
async def test_scheduled_service_defers_only_prewrite_guards(
    reason: str, expected: str
) -> None:
    from homeassistant.exceptions import ServiceValidationError

    from custom_components.matic_robot.client import (
        CoverageGuardError,
        CoverageGuardReason,
    )

    context = ScheduleContext()
    call = SimpleNamespace(service="run_selected_plan", data={}, context=context)

    async def start(_hass, run, _name, *, wait):
        return await run(lambda _id: None)

    async def run(_started):
        guard = CoverageGuardError(CoverageGuardReason[reason])
        raise ServiceValidationError("guard") from guard

    manager = SimpleNamespace(control=SimpleNamespace(async_start_run=start))
    with pytest.raises(ScheduledStartDeferred) as err:
        await _async_start(None, manager, call, run)
    assert err.value.reason == expected


@pytest.mark.parametrize("sent", [False, True])
async def test_a_sent_start_cannot_be_deferred_even_with_a_guard_error(
    sent: bool,
) -> None:
    from homeassistant.exceptions import ServiceValidationError

    from custom_components.matic_robot.client import (
        CoverageGuardError,
        CoverageGuardReason,
    )

    context = ScheduleContext()
    call = SimpleNamespace(service="run_selected_plan", data={}, context=context)

    async def start(_hass, run, _name, *, wait):
        return await run(lambda _id: None)

    async def run(_started):
        context.attempted = True
        if sent:
            context.mark_sent()
        raise ServiceValidationError("guard") from CoverageGuardError(
            CoverageGuardReason.NATIVE_SESSION_ACTIVE
        )

    manager = SimpleNamespace(control=SimpleNamespace(async_start_run=start))
    with pytest.raises(ScheduledStartUnconfirmed):
        await _async_start(None, manager, call, run)


def test_only_scheduled_calls_receive_the_transport_marker() -> None:
    from custom_components.matic_robot.managed_dispatch import (
        mark_scheduled_dispatch,
        scheduled_transmission_callback,
    )

    context = ScheduleContext()
    call = SimpleNamespace(context=context)
    mark_scheduled_dispatch(call)
    assert context.attempted
    callback = scheduled_transmission_callback(call)
    assert callback is not None
    callback()
    assert context.sent

    ordinary = SimpleNamespace(context=object())
    mark_scheduled_dispatch(ordinary)
    assert scheduled_transmission_callback(ordinary) is None


@pytest.mark.parametrize("scheduled", [False, True])
async def test_a_room_held_at_service_admission_is_deferred_only_for_schedules(
    scheduled: bool,
) -> None:
    from homeassistant.exceptions import ServiceValidationError

    from custom_components.matic_robot import service_execution as execution
    from custom_components.matic_robot.plan_model import PlanRoomsHeldError

    call = SimpleNamespace(
        data={"plan": "morning"}, context=ScheduleContext() if scheduled else object()
    )
    target = ("vacuum.matic", object(), "serial", {})
    with (
        patch.object(execution.context, "saved_plan_context", return_value=target),
        patch.object(execution, "_current_floor_plan"),
        patch.object(execution, "plan_floor_token"),
        patch.object(execution, "plan_occupancy_holds", return_value={}),
        patch.object(execution, "saved_plan_preview", return_value=(None, {}, "token")),
        patch.object(
            execution, "saved_plan_execution", side_effect=PlanRoomsHeldError("held")
        ),
    ):
        expected = ScheduledStartDeferred if scheduled else ServiceValidationError
        with pytest.raises(expected) as err:
            await execution._async_run_selected_plan(None, None, call, [])
    if scheduled:
        assert err.value.reason == "rooms_occupied"


@pytest.mark.parametrize("minutes", [5, 61])
@pytest.mark.parametrize(
    "reason", ["rooms_occupied", "robot_busy", "robot_unavailable"]
)
async def test_a_deferred_start_reloads_and_respects_the_hour(
    robot: Robot, minutes: int, reason: str
) -> None:
    robot.refusal = ScheduledStartDeferred(reason)
    await robot.at(NINE)
    await robot.schedules.async_load()
    assert robot.schedules.waiting == {"s-1": reason}
    robot.refusal = None
    last = await robot.at(NINE + minutes * MINUTE)
    if minutes == 5:
        assert last == schedules.LastStart(NINE, "started")
        assert len(robot.calls) == 2
    else:
        assert last == schedules.LastStart(NINE, "skipped", reason)
        assert len(robot.calls) == 1


async def test_a_deferred_start_cannot_restore_an_edited_schedule(robot: Robot) -> None:
    from homeassistant.core import ServiceCall

    async def edit_then_refuse(_call: ServiceCall) -> None:
        await robot.schedules.async_save(
            "evening", schedules.WEEKDAY_NUMBERS, 540, schedule_id="s-1"
        )
        raise ScheduledStartDeferred("robot_busy")

    robot.hass.services.async_register(
        schedules.DOMAIN, "run_selected_plan", edit_then_refuse
    )
    await robot.at(NINE)
    (current,) = robot.schedules.all
    assert current.plan_id == "evening"
    assert current.waiting_reason is None
    assert current.last is None


async def test_wait_writes_only_when_the_occurrence_or_reason_changes(
    robot: Robot,
) -> None:
    store = robot.schedules
    (original,) = store.all
    with patch.object(
        store._store, "async_save", wraps=store._store.async_save
    ) as save:
        await store.async_wait(original, NINE, "robot_busy")
        (waiting,) = store.all
        await store.async_wait(original, NINE, "robot_busy")
        await store.async_wait(waiting, NINE, "robot_busy")
        assert save.await_count == 1
        await store.async_wait(waiting, NINE, "robot_unavailable")
        assert save.await_count == 2


@pytest.mark.parametrize("sent", [False, True])
async def test_a_service_error_before_dispatch_is_distinct_from_a_possible_send(
    sent: bool,
) -> None:
    from homeassistant.exceptions import HomeAssistantError

    context = ScheduleContext()
    context.sent = sent
    call = SimpleNamespace(service="run_selected_plan", data={}, context=context)

    async def start(_hass, run, _name, *, wait):
        return await run(lambda _id: None)

    async def run(_started):
        raise HomeAssistantError("failed")

    manager = SimpleNamespace(control=SimpleNamespace(async_start_run=start))
    with pytest.raises(ScheduledStartUnconfirmed if sent else ScheduledStartEnded):
        await _async_start(None, manager, call, run)


async def test_an_area_dispatch_marks_the_scheduled_transport() -> None:
    from unittest.mock import AsyncMock, Mock

    from custom_components.matic_robot import managed_area

    context = ScheduleContext()
    call = SimpleNamespace(context=context)
    identity = Mock()
    dispatch = SimpleNamespace(recovered=False)
    leg = SimpleNamespace(
        dispatch_attempted=False,
        call=call,
        robot=object(),
        area=object(),
        motion_token=1,
        floor_is_current=None,
        cancel_event=None,
        on_native_identity=identity,
        checkpoint_dispatch=AsyncMock(),
        manager=SimpleNamespace(
            ledger=SimpleNamespace(async_mark_area_started=AsyncMock())
        ),
        serial_number="serial",
        plan_id="morning",
        run_id="run",
        fire=Mock(),
    )

    async def send(*_args, **kwargs):
        kwargs["on_dispatch"]()
        kwargs["on_transmitted"]()
        return dispatch

    with patch.object(
        managed_area.dispatch_control, "async_dispatch_leg_command", side_effect=send
    ):
        result = await managed_area._AreaLegRun.async_dispatch(
            leg,
            None,
            floor_token="floor",
            expected_identity=None,
            expected_history=None,
            expected_revision=None,
            on_dispatching=None,
        )
    assert result is dispatch
    assert leg.dispatch_attempted and context.attempted and context.sent
    identity.assert_called_once_with(None)
    leg.checkpoint_dispatch.assert_awaited_once_with(dispatch)
    leg.fire.assert_called_once_with("started")


@pytest.mark.parametrize("stage", ["open", "write", "sent"])
async def test_a_connection_loss_is_deferred_only_before_sending(stage: str) -> None:
    from homeassistant.exceptions import ServiceValidationError

    from custom_components.matic_robot.managed_run import RobotConnectionLostError

    context = ScheduleContext()
    context.attempted = stage != "open"
    context.sent = stage == "sent"
    call = SimpleNamespace(service="run_selected_plan", data={}, context=context)

    async def start(_hass, run, _name, *, wait):
        return await run(lambda _id: None)

    async def run(_started):
        raise ServiceValidationError("lost") from RobotConnectionLostError(
            sent=stage == "sent"
        )

    manager = SimpleNamespace(control=SimpleNamespace(async_start_run=start))
    with pytest.raises(
        ScheduledStartUnconfirmed if stage != "open" else ScheduledStartDeferred
    ) as err:
        await _async_start(None, manager, call, run)
    if stage == "open":
        assert err.value.reason == "robot_unavailable"


async def test_a_cancelled_run_is_not_started_or_retried_after_reload(
    robot: Robot,
) -> None:
    robot.refusal = ScheduledStartEnded()
    assert await robot.at(NINE) == schedules.LastStart(NINE, "skipped", "not_started")
    await robot.schedules.async_load()
    await robot.at(NINE + MINUTE)
    assert len(robot.calls) == 1
