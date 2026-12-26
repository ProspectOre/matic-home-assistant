"""Home Assistant starts a scheduled plan on the simulated robot."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from datetime import datetime, timedelta
from typing import Any
from unittest.mock import MagicMock

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.helpers import llm
from homeassistant.util import dt as dt_util

from custom_components.matic_robot import plan_schedules
from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.run_history import history_entries

from .hermes_sim import Phase, SimulatedRobot
from .plan_run import PlanRun
from .sim_mission import SimFloor
from .test_assist import _api, _assist_ready, _call

CALENDAR = "calendar.simulated_matic_native_schedules"
type Clock = list[Callable[[datetime], None]]


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> Clock:
    """Hold the scheduler's minute tick, so a test can strike the hour."""
    ticks: Clock = []
    time = MagicMock(wraps=dt_util)
    monkeypatch.setattr(plan_schedules, "dt_util", time)

    def track(_hass: HomeAssistant, action: Any, *, second: int) -> Any:
        def strike(now: datetime) -> None:
            time.utcnow.return_value = dt_util.as_utc(now)
            action(now)

        ticks.append(strike)
        return lambda: ticks.remove(strike)

    monkeypatch.setattr(plan_schedules, "async_track_time_change", track)
    return ticks


async def _schedule_study(plan: PlanRun) -> datetime:
    """Save a plan and schedule it a few minutes from now, every day."""
    await plan.call(
        DOMAIN,
        "save_plan",
        plan_id="evening",
        name="Evening",
        run_behavior="ordered",
        rooms=[{"room": "Study", "cleaning_mode": "vacuum"}],
    )
    at = dt_util.now().replace(second=0, microsecond=0) + timedelta(minutes=5)
    await plan.entry.runtime_data.plan_schedules.async_save(
        "evening",
        tuple(plan_schedules.WEEKDAY_NUMBERS),
        at.hour * 60 + at.minute,
    )
    await plan.hass.async_block_till_done()
    return at


async def test_a_scheduled_plan_cleans_its_rooms(
    clock: Clock,
    hass: HomeAssistant,
    plan: PlanRun,
    robot: SimulatedRobot,
    floor: SimFloor,
) -> None:
    at = await _schedule_study(plan)
    upcoming = hass.states.get(CALENDAR)
    assert upcoming.attributes["matic_next_run"]["name"] == "Evening"
    await _assist_ready(hass)
    assist = await _api(hass, llm.LLM_API_ASSIST, "conversation")
    told = await _call(assist, "MaticGetSchedules")
    assert told["scheduled_plans"] == [
        {
            "name": "Evening",
            "enabled": True,
            "plan_enabled": True,
            "weekdays": list(plan_schedules.WEEKDAY_NUMBERS),
            "time": f"{at:%H:%M}",
            "timezone": hass.config.time_zone,
        }
    ]
    assert {run["name"] for run in told["upcoming"]} == {"Evening"}

    (strike,) = clock
    strike(at)
    async with asyncio.timeout(10):
        await robot.wait_for_phase(Phase.CLEANING)
    await plan.poll()

    assert robot.session is not None
    assert robot.session.rooms == [floor.rooms[1].id]
    runtime = plan.entry.runtime_data
    async with asyncio.timeout(5):
        while runtime.plan_schedules.all[0].last.result != "started":  # noqa: ASYNC110
            await asyncio.sleep(0.01)
    stored = runtime.cleaning_plans.repository.robot(robot.serial_number)
    (run,) = history_entries(stored, (), manual=lambda _: False)
    assert run["started_by"] == "schedule"


async def test_it_never_takes_over_a_clean(
    clock: Clock, plan: PlanRun, robot: SimulatedRobot, floor: SimFloor
) -> None:
    at = await _schedule_study(plan)
    await plan.start("Kitchen")

    (strike,) = clock
    strike(at)

    schedules = plan.entry.runtime_data.plan_schedules
    async with asyncio.timeout(5):
        while not schedules.waiting:  # noqa: ASYNC110
            await asyncio.sleep(0.01)
    assert set(schedules.waiting.values()) == {"robot_busy"}
    assert robot.session is not None
    assert robot.session.rooms == [floor.rooms[0].id]
