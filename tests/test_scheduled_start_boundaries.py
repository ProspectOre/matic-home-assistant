"""Exercise scheduled start boundaries with real cancellation and read outcomes."""

import asyncio
from types import SimpleNamespace

import pytest
from homeassistant.exceptions import ServiceValidationError

from custom_components.matic_robot.client import (
    CleaningSchedule,
    RobotTelemetry,
    StoredSchedule,
)
from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.managed_dispatch import ScheduleContext
from custom_components.matic_robot.run_control import RunControl
from custom_components.matic_robot.scheduled_start import (
    ScheduledStartDeferred,
    ScheduledStartEnded,
    ScheduledStartUnconfirmed,
)
from custom_components.matic_robot.service_execution import _async_start
from tests.test_plan_schedules import MINUTE, NINE, Robot, _refill
from tests.test_plan_schedules import robot as robot
from tests.test_plan_schedules import utc as utc


def _hass():
    return SimpleNamespace(
        async_create_background_task=lambda coro, _name, **_kw: asyncio.create_task(
            coro
        )
    )


@pytest.mark.parametrize("phase", ["none", "attempted", "sent"])
async def test_child_cancellation_preserves_dispatch_outcome(phase: str) -> None:
    context = ScheduleContext()
    call = SimpleNamespace(service="run_selected_plan", data={}, context=context)

    async def run(_started):
        context.attempted = phase == "attempted"
        context.sent = phase == "sent"
        raise asyncio.CancelledError

    with pytest.raises(
        ScheduledStartEnded if phase == "none" else ScheduledStartUnconfirmed
    ):
        await _async_start(
            _hass(), SimpleNamespace(control=RunControl(None)), call, run
        )


async def test_caller_cancellation_still_propagates() -> None:
    entered = asyncio.Event()

    async def run(_started):
        entered.set()
        await asyncio.Event().wait()

    call = SimpleNamespace(
        service="run_selected_plan", data={}, context=ScheduleContext()
    )
    task = asyncio.create_task(
        _async_start(_hass(), SimpleNamespace(control=RunControl(None)), call, run)
    )
    await entered.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task


async def test_busy_run_lock_is_deferred_before_send() -> None:
    async def start(*_args, **_kwargs):
        raise ServiceValidationError("busy", translation_key="plan_already_running")

    call = SimpleNamespace(
        service="run_selected_plan", data={}, context=ScheduleContext()
    )
    with pytest.raises(ScheduledStartDeferred) as err:
        await _async_start(
            None,
            SimpleNamespace(control=SimpleNamespace(async_start_run=start)),
            call,
            None,
        )
    assert err.value.reason == "robot_busy"


@pytest.mark.parametrize("attempted", [False, True])
async def test_unavailable_run_is_deferred_only_before_attempt(attempted: bool) -> None:
    context = ScheduleContext()
    context.attempted = attempted

    async def start(*_args, **_kwargs):
        raise ServiceValidationError("offline", translation_key="robot_unavailable")

    call = SimpleNamespace(service="run_selected_plan", data={}, context=context)
    with pytest.raises(
        ScheduledStartUnconfirmed if attempted else ScheduledStartDeferred
    ) as err:
        await _async_start(
            None,
            SimpleNamespace(control=SimpleNamespace(async_start_run=start)),
            call,
            None,
        )
    if not attempted:
        assert err.value.reason == "robot_unavailable"


async def test_unavailable_target_at_service_resolution_is_deferred(
    robot: Robot,
) -> None:
    robot.refusal = ServiceValidationError(
        "offline", translation_key="robot_unavailable"
    )
    await robot.at(NINE)
    assert robot.schedules.waiting == {"s-1": "robot_unavailable"}
    robot.refusal = None
    await robot.at(NINE + 5 * MINUTE)
    assert len(robot.calls) == 2


@pytest.mark.parametrize("phase", ["attempted", "sent"])
async def test_unavailable_after_dispatch_is_not_retried(
    robot: Robot, phase: str
) -> None:
    async def fail(call):
        setattr(call.context, phase, True)
        raise ServiceValidationError("offline", translation_key="robot_unavailable")

    robot.hass.services.async_register(DOMAIN, "run_selected_plan", fail)
    last = await robot.at(NINE)
    assert last is not None and last.reason == "unconfirmed"
    assert robot.schedules.waiting == {}


async def test_unreadable_cleaning_entry_has_no_occurrence(robot: Robot) -> None:
    robot.session.telemetry.value = RobotTelemetry(scheduled_cleanings=1, schedules=())
    await robot.at(NINE)
    assert robot.schedules.waiting == {}
    assert len(robot.calls) == 1


async def test_unreadable_refill_entry_has_no_occurrence(robot: Robot) -> None:
    robot.refills.return_value = (StoredSchedule(b"refill", "revision", None),)
    await robot.at(NINE)
    assert robot.schedules.waiting == {}
    assert len(robot.calls) == 1


async def test_enabled_refill_without_time_has_no_occurrence(robot: Robot) -> None:
    robot.refills.return_value = (_refill(None),)
    await robot.at(NINE)
    assert robot.schedules.waiting == {}
    assert len(robot.calls) == 1


async def test_enabled_cleaning_without_time_has_no_occurrence(robot: Robot) -> None:
    schedule = CleaningSchedule(None, ("monday",), None, None, None, True, ())
    robot.session.telemetry.value = RobotTelemetry(
        scheduled_cleanings=1, schedules=(schedule,)
    )
    await robot.at(NINE)
    assert robot.schedules.waiting == {}
    assert len(robot.calls) == 1


@pytest.mark.parametrize(
    "key", ["unknown_plan", "daily_room_limit_reached", "area_map_changed"]
)
async def test_rejection_before_run_is_not_an_uncertain_send(
    robot: Robot, key: str
) -> None:
    robot.refusal = ServiceValidationError("refused", translation_key=key)
    last = await robot.at(NINE)
    assert last is not None and last.reason == "not_started"
    await robot.schedules.async_load()
    assert robot.schedules.all[0].last == last
    await robot.at(NINE + MINUTE)
    assert len(robot.calls) == 1


@pytest.mark.parametrize("kind", ["refill", "cleaning", "dropped"])
async def test_a_successful_schedule_read_releases_the_wait(
    robot: Robot, kind: str
) -> None:
    robot.session.telemetry.value = RobotTelemetry(scheduled_cleanings=None)
    await robot.at(NINE)
    assert robot.schedules.waiting == {"s-1": "robot_unavailable"}
    if kind == "refill":
        robot.refills.return_value = (StoredSchedule(b"refill", "revision", None),)
    entries = (
        (CleaningSchedule(None, (), 540, "UTC", False, True, ()),)
        if kind == "cleaning"
        else ()
    )
    robot.session.telemetry.value = RobotTelemetry(
        scheduled_cleanings=int(kind != "refill"), schedules=entries
    )
    await robot.schedules.async_load()
    result = await robot.at(NINE + MINUTE)
    assert result is not None and result.result == "started"
    await robot.at(NINE + 2 * MINUTE)
    assert len(robot.calls) == 1
