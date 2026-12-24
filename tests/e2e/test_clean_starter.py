"""Name Home Assistant as what started the cleans it sends, on every surface.

The simulated robot, like a real one, records no difference between a clean
sent from here and one sent from the Matic app.
"""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
from homeassistant.core import HomeAssistant, callback

from custom_components.matic_robot.const import DOMAIN, EVENT_CLEANING_FINISHED
from custom_components.matic_robot.sensor import STATE_DESCRIPTIONS, MaticStateSensor
from custom_components.matic_robot.slam_view_data import map_session_key

from .hermes_sim import SimulatedRobot
from .plan_run import PlanRun
from .test_release_gaps import _save_area


@pytest.fixture(autouse=True)
def zones(robot: SimulatedRobot) -> None:
    """Serve the robot's zones, which a stain is checked against."""
    robot.set_collection("zones", [])


async def _send(plan: PlanRun, kind: str) -> None:
    """Start one direct clean of the given kind."""
    if kind == "stain":
        key = map_session_key(plan.entry.runtime_data)
        spot = {"room": "Study", "x": 3.0, "y": 0.5, "radius": 0.25}
        await plan.call(DOMAIN, "clean_stain", **spot, stain="wet", map_session_key=key)
    elif kind == "custom area":
        await _save_area(plan, "living-rug", "Living rug")
        await plan.call(DOMAIN, "clean_area", area="Living rug")
    else:
        await plan.call(DOMAIN, "clean", rooms=["Study"])


@pytest.mark.parametrize("kind", ["stain", "custom area", "room"])
async def test_a_direct_clean_reads_as_started_from_home_assistant(
    plan: PlanRun, robot: SimulatedRobot, hass: HomeAssistant, kind: str
) -> None:
    events: list[dict[str, Any]] = []
    hass.bus.async_listen(
        EVENT_CLEANING_FINISHED, callback(lambda event: events.append(event.data))
    )
    await _send(plan, kind)
    await plan.poll()
    if kind == "room":
        robot.finish_room()
    robot.finish_session()
    robot.arrive_at_dock()
    session = plan.entry.runtime_data.session
    await session.heartbeat.async_request_full_refresh()
    async with asyncio.timeout(20):
        while not events:
            await plan.poll()

    assert [event["started_by"] for event in events] == ["home_assistant"]
    records = await session.client.async_get_cleaning_session_records()
    assert records[0].session.initiator != "home_assistant"
    history = plan.entry.runtime_data.cleaning_plans.history
    entry = history.run_history(session.info.serial_number, records)[0]
    assert (entry["source"], entry["started_by"]) == ("robot", "home_assistant")
    (cleans,) = (
        MaticStateSensor(plan.entry, description).extra_state_attributes
        for description in STATE_DESCRIPTIONS
        if description.key == "local_cleaning_sessions"
    )
    assert cleans is not None and cleans["latest_started_by"] == "home_assistant"


async def test_a_custom_area_clean_still_replaces_a_running_clean(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await _send(plan, "room")
    await plan.poll()
    first = robot.session
    await _send(plan, "custom area")
    assert robot.session is not None and robot.session is not first
    assert robot.session.visits[0].custom_area
