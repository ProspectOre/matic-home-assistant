"""A schedule stays with its plan, also when an older version saved over it.

Beta 1 knows no scheduled plans. It leaves their file alone while it deletes a
plan and makes another with the same name, which then has the same ID.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta
from types import SimpleNamespace
from typing import Any
from unittest.mock import patch

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.http import KEY_HASS
from homeassistant.util import dt as dt_util

from custom_components.matic_robot import plan_schedule_view, plan_schedules
from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.plan_model import SCHEDULE_IDENTITY
from tests.test_schedule_edit_view import Request

from .hermes_sim import Phase, SimulatedRobot
from .plan_run import PlanRun
from .test_plan_schedules import Clock, clock

__all__ = ["clock"]
type Ask = Callable[..., Awaitable[Any]]


@pytest.fixture
def ask(hass: HomeAssistant, plan: PlanRun) -> Ask:
    """Use the schedule list as Matic Map does; return its answer."""

    async def send(method: str = "get", **body: Any) -> Any:
        request = Request(hass_user=SimpleNamespace(is_admin=True))
        request.app = {KEY_HASS: hass}
        request.body = body
        view = plan_schedule_view.MaticPlanSchedulesView()
        response = await getattr(view, method)(request, plan.entry.entry_id)
        if method != "get":
            assert response.status == 204
            return None
        (row,) = json.loads(response.body)["schedules"]
        return row

    return send


async def _save(plan: PlanRun, room: str = "Study", name: str = "Evening") -> None:
    await plan.call(
        DOMAIN,
        "save_plan",
        plan_id="evening",
        name=name,
        run_behavior="ordered",
        rooms=[{"room": room, "cleaning_mode": "vacuum"}],
    )


async def _schedule(plan: PlanRun, ask: Ask) -> datetime:
    await _save(plan)
    at = dt_util.now().replace(second=0, microsecond=0) + timedelta(minutes=5)
    await ask(
        "post",
        plan_id="evening",
        weekdays=list(plan_schedules.WEEKDAY_NUMBERS),
        minute=at.hour * 60 + at.minute,
    )
    return at


def _stored(plan: PlanRun) -> dict[str, Any]:
    plans = plan.entry.runtime_data.cleaning_plans.repository
    return plans.robot(plan.robot.serial_number)["plans"]["evening"]


async def _beta_1_saves_again(plan: PlanRun) -> None:
    """A plan it saves has only the fields it knows."""
    await _save(plan, "Kitchen")
    del _stored(plan)[SCHEDULE_IDENTITY]


async def _started(robot: SimulatedRobot) -> bool:
    try:
        async with asyncio.timeout(1):
            await robot.wait_for_phase(Phase.CLEANING)
    except TimeoutError:
        return False
    return True


async def test_a_replaced_plan_waits_until_its_schedule_is_turned_on_again(
    clock: Clock, hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot, ask: Ask
) -> None:
    at = await _schedule(plan, ask)
    await _beta_1_saves_again(plan)
    assert await hass.config_entries.async_reload(plan.entry.entry_id)
    await hass.async_block_till_done()

    row = await ask()
    assert (row["enabled"], row["last"]["reason"]) == (False, "plan_replaced")
    (strike,) = clock
    strike(at)
    assert not await _started(robot)

    await ask("put", id=row["id"], revision=row["revision"], enabled=True)
    row = await ask()
    assert (row["enabled"], row["last"]) == (True, None)
    strike(at + timedelta(days=1))
    assert await _started(robot)


async def test_an_edited_plan_keeps_its_schedule(
    hass: HomeAssistant, plan: PlanRun, ask: Ask
) -> None:
    await _schedule(plan, ask)
    identity = _stored(plan)[SCHEDULE_IDENTITY]
    await _save(plan, "Kitchen", "Late")
    assert _stored(plan)[SCHEDULE_IDENTITY] == identity
    catalog = plan.entry.runtime_data.cleaning_plans.catalog
    serial_number = plan.robot.serial_number
    for shown in (
        catalog.plan(serial_number, "Late"),
        catalog.plan(serial_number, "evening"),
        catalog.plans(serial_number)["evening"],
    ):
        assert SCHEDULE_IDENTITY not in shown

    assert await hass.config_entries.async_reload(plan.entry.entry_id)
    await hass.async_block_till_done()
    row = await ask()
    assert (row["name"], row["enabled"], row["last"]) == ("Late", True, None)

    # The same plan at another time is still that plan's.
    changes = {"plan_id": "evening", "weekdays": ["monday"], "minute": 5}
    await ask("put", id=row["id"], revision=row["revision"], **changes)
    (schedule,) = plan.entry.runtime_data.plan_schedules.all
    assert schedule.plan_identity == identity


async def test_a_replacement_seen_only_at_the_time_does_not_start(
    clock: Clock, plan: PlanRun, robot: SimulatedRobot, ask: Ask
) -> None:
    at = await _schedule(plan, ask)
    del _stored(plan)[SCHEDULE_IDENTITY]
    (strike,) = clock
    strike(at)
    assert not await _started(robot)
    assert (await ask())["last"]["reason"] == "plan_replaced"


async def test_a_schedule_without_an_identity_takes_its_plans(
    clock: Clock, hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot, ask: Ask
) -> None:
    await _save(plan)
    schedules = plan.entry.runtime_data.plan_schedules
    at = dt_util.now().replace(second=0, microsecond=0) + timedelta(minutes=5)
    days = tuple(plan_schedules.WEEKDAY_NUMBERS)
    await schedules.async_save("evening", days, at.hour * 60 + at.minute)
    repository = plan.entry.runtime_data.cleaning_plans.repository

    with patch.object(
        repository.store, "_async_write_data", side_effect=HomeAssistantError
    ):
        for listener in tuple(repository.listeners[plan.robot.serial_number]):
            listener()
        await hass.async_block_till_done()
    assert schedules.all[0].plan_identity is None

    assert await hass.config_entries.async_reload(plan.entry.entry_id)
    await hass.async_block_till_done()
    (schedule,) = plan.entry.runtime_data.plan_schedules.all
    assert schedule.enabled
    assert schedule.plan_identity == _stored(plan)[SCHEDULE_IDENTITY] is not None
    (strike,) = clock
    strike(at)
    assert await _started(robot)
