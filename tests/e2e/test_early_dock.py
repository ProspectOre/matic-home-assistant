"""Go home and Stop pressed before Home Assistant has seen the clean start."""

from __future__ import annotations

import asyncio

import pytest
from homeassistant.core import HomeAssistant

from custom_components.matic_robot import stop_return
from custom_components.matic_robot.client.api import MaticHermesClient
from custom_components.matic_robot.const import DOMAIN

from .hermes_sim import Phase, SimulatedRobot
from .plan_run import VACUUM, PlanRun
from .test_stop_paths import _commands

ONE_ROOM = [{"room": "Kitchen", "cleaning_mode": "vacuum"}]
TWO_MODES = [*ONE_ROOM, {"room": "Study", "cleaning_mode": "mop"}]


@pytest.mark.parametrize("rooms", [ONE_ROOM, TWO_MODES], ids=["one_room", "two_modes"])
@pytest.mark.parametrize("service", ["return_to_base", "stop"])
async def test_the_robot_docks_before_its_clean_was_reported(
    hass: HomeAssistant,
    plan: PlanRun,
    robot: SimulatedRobot,
    monkeypatch: pytest.MonkeyPatch,
    service: str,
    rooms: list[dict[str, str]],
) -> None:
    monkeypatch.setattr(stop_return, "DOCK_SETTLE_POLL_SECONDS", 0.05)
    confirm = MaticHermesClient._async_wait_for_coverage_readback

    async def confirm_late(*args: object, **kwargs: object) -> object:
        await asyncio.sleep(1)
        return await confirm(*args, **kwargs)

    monkeypatch.setattr(
        MaticHermesClient, "_async_wait_for_coverage_readback", confirm_late
    )
    start = hass.async_create_task(
        hass.services.async_call(
            DOMAIN,
            "clean_room_sequence",
            {"entity_id": VACUUM, "rooms": rooms},
            blocking=True,
        )
    )
    async with asyncio.timeout(10):
        await robot.wait_for_phase(Phase.CLEANING)
    state = hass.states.get(VACUUM)
    assert state is not None
    assert state.state == "docked"
    since = len(robot.received())

    # Stop can overtake the first cleaning update. Poll after the return
    # begins so the test never waits for a state the robot already left.
    async with asyncio.timeout(10):
        await hass.services.async_call(
            "vacuum", service, {"entity_id": VACUUM}, blocking=True
        )
        await robot.wait_for_phase(Phase.RETURNING)
        await plan.poll()

    assert _commands(robot, since) == ["STOP", "DOCK"]
    await asyncio.gather(start, return_exceptions=True)
