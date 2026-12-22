"""A start the robot never confirms still ends at the dock.

Firmware v189.8 kept code 323 on the dock and on the floor. A plan whose rooms
have different settings was stopped after its update went unconfirmed, and the
robot then stood on the floor because its idle state read as failed.
"""

from __future__ import annotations

import asyncio

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError

from custom_components.matic_robot import stop_return
from custom_components.matic_robot.client import hermes_commands
from custom_components.matic_robot.const import DOMAIN

from .hermes_sim import DOCK_PAYLOAD, STOP_PAYLOAD, SimulatedRobot
from .plan_run import VACUUM, PlanRun


async def test_unconfirmed_mixed_start_docks_with_a_standing_code(
    hass: HomeAssistant,
    plan: PlanRun,
    robot: SimulatedRobot,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(stop_return, "DOCK_SETTLE_POLL_SECONDS", 0.05)
    monkeypatch.setattr(hermes_commands, "_MIXED_COVERAGE_READBACK_TIMEOUT", 0.5)
    robot.set_errors(323)
    await plan.poll()
    await plan.poll()
    started = robot._start_coverage

    def ignore_update(coverage) -> None:
        if robot.session is None:
            started(coverage)

    monkeypatch.setattr(robot, "_start_coverage", ignore_update)

    with pytest.raises(HomeAssistantError, match="could not be verified"):
        async with asyncio.timeout(20):
            await hass.services.async_call(
                DOMAIN,
                "clean_room_sequence",
                {
                    "entity_id": VACUUM,
                    "rooms": [
                        {"room": "Kitchen", "coverage_setting": "standard"},
                        {"room": "Study", "coverage_setting": "quick"},
                    ],
                    "return_to_base": True,
                    "wait": True,
                },
                blocking=True,
                return_response=True,
            )
    async with asyncio.timeout(10):
        while DOCK_PAYLOAD not in robot.received():
            await plan.poll()
            await asyncio.sleep(0.05)

    assert robot.received().count(STOP_PAYLOAD) == 1
    assert "Mixed coverage readback timed out" in caplog.text
    assert (
        "Starting rooms with different settings failed: "
        "Mixed coverage readback verification timed out"
    ) in caplog.text
