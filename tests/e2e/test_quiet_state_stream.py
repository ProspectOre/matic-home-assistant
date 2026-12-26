"""Matic's state stream stays open and says nothing about the end of a clean."""

from __future__ import annotations

import asyncio
from unittest.mock import patch

from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util

from .hermes_sim import SimulatedRobot
from .plan_run import VACUUM, PlanRun


async def test_the_end_of_a_clean_shows_although_the_stream_is_silent(
    hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot
) -> None:
    robot.start_cleaning("Kitchen")
    async with asyncio.timeout(5):
        while hass.states.get(VACUUM).state != "cleaning":
            await plan.poll()

    bump = robot._bump

    def silent(name: str) -> None:
        if name != "kabuki_state":
            bump(name)

    with patch.object(robot, "_bump", silent):
        robot.arrive_at_dock()
        await asyncio.sleep(0.3)
        assert hass.states.get(VACUUM).state == "cleaning"

        # Moving the clock would also run out the connection's own timeouts.
        async with asyncio.timeout(5):
            while hass.states.get(VACUUM).state == "cleaning":
                plan.entry.runtime_data.session._async_sample_health(dt_util.utcnow())
                await asyncio.sleep(0.2)
    assert hass.states.get(VACUUM).state == "docked"
