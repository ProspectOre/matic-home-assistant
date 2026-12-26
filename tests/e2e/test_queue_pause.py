"""Pause a clean while Home Assistant still confirms a sent queue change."""

from __future__ import annotations

import asyncio

import pytest
from homeassistant.core import HomeAssistant

from custom_components.matic_robot.const import DOMAIN

from .hermes_sim import SimulatedRobot
from .plan_run import VACUUM, PlanRun


@pytest.mark.parametrize("late", [False, True], ids=["prompt", "late"])
async def test_a_skip_survives_a_pause_and_the_plan_completes(
    hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot, late: bool
) -> None:
    await plan.start()
    if late:
        robot.hold_commands()
    sent = len(robot.received())
    skip = hass.async_create_task(
        hass.services.async_call(
            DOMAIN,
            "skip_room",
            {"entity_id": VACUUM, "room": "Study"},
            blocking=True,
        )
    )
    async with asyncio.timeout(5):
        while len(robot.received()) == sent:  # noqa: ASYNC110
            await asyncio.sleep(0.01)
    pause = hass.async_create_task(plan.call("vacuum", "pause"))
    async with asyncio.timeout(1):
        # The skip is confirmed 2 seconds after it was sent at the earliest.
        while len(robot.received()) == sent + 1:  # noqa: ASYNC110
            await asyncio.sleep(0.01)
    assert not skip.done()
    if late:
        robot.release_commands()
    await pause

    async with asyncio.timeout(10):
        await skip
    await plan.call("vacuum", "start")
    robot.finish_room()
    await plan.poll()
    robot.finish_session()
    await plan.poll()
    robot.arrive_at_dock()
    async with asyncio.timeout(10):
        while not plan.finished:
            await plan.poll()

    assert plan.finished[0]["outcome"] == "completed"
    assert plan.finished[0]["reason_code"] == "all_rooms_settled"
