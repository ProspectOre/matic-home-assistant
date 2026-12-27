"""A scheduled plan comes due while Matic is docked with its lid open."""

from __future__ import annotations

import asyncio

from .hermes_sim import Phase, SimulatedRobot
from .plan_run import PlanRun
from .sim_lid import LID_OPEN
from .test_plan_schedules import Clock, _schedule_study, clock

__all__ = ["clock"]


async def test_a_scheduled_plan_waits_for_the_lid(
    clock: Clock, plan: PlanRun, robot: SimulatedRobot
) -> None:
    at = await _schedule_study(plan)
    schedules = plan.entry.runtime_data.plan_schedules
    robot.set_errors(LID_OPEN)
    await plan.poll()

    (strike,) = clock
    strike(at)
    async with asyncio.timeout(10):
        while not schedules.waiting and robot.session is None:  # noqa: ASYNC110
            await asyncio.sleep(0.01)
    assert set(schedules.waiting.values()) == {"robot_problem"}
    assert robot.session is None

    robot.set_errors()
    await plan.poll()
    strike(at)
    async with asyncio.timeout(10):
        await robot.wait_for_phase(Phase.CLEANING)
    assert not schedules.waiting
