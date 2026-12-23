"""A plan of several rooms runs from the dock back to it on changing connections."""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
from homeassistant.const import STATE_UNAVAILABLE
from homeassistant.core import Event, HomeAssistant, callback
from homeassistant.helpers.event import async_track_state_change_event

from custom_components.matic_robot.const import DOMAIN

from .hermes_sim import STOP_PAYLOAD, Phase, SimulatedRobot
from .plan_run import VACUUM, PlanRun, expect_finished
from .sim_mission import three_room_floor

ROOMS = ("Kitchen", "Study", "Hall")


def _link_records(plan: PlanRun) -> list[tuple[str, str]]:
    journal = plan.entry.runtime_data.client.activity_journal
    return [(item["kind"], item["reason"]) for item in journal.transport_snapshot]


async def _pass_the_limit(plan: PlanRun) -> None:
    """Keep reading, as live coverage does, until the connection is replaced.

    The robot ends a connection at its 1,000th request. A long clean passes
    that several times.
    """
    client = plan.entry.runtime_data.client
    records = len(_link_records(plan))
    async with asyncio.timeout(20):
        while len(_link_records(plan)) == records:
            await client.async_get_property("active_session_key")
    await plan.poll()


@pytest.mark.parametrize("floor", [three_room_floor()])
async def test_a_plan_runs_from_dock_to_dock_while_its_link_is_replaced(
    plan: PlanRun,
    robot: SimulatedRobot,
    hass: HomeAssistant,
) -> None:
    states: list[str] = []
    started: list[str] = []

    @callback
    def vacuum_changed(event: Event[Any]) -> None:
        states.append(event.data["new_state"].state)

    async_track_state_change_event(hass, VACUUM, vacuum_changed)
    hass.bus.async_listen(
        f"{DOMAIN}_room_started",
        callback(lambda event: started.append(event.data["room"])),
    )
    assert robot.phase is Phase.DOCKED
    before = len(_link_records(plan))

    await plan.start(*ROOMS)
    for room in ROOMS:
        assert robot.current_area == room
        await _pass_the_limit(plan)
        robot.finish_room()
        await plan.poll()
    robot.finish_session()
    await _pass_the_limit(plan)
    finished = await plan.outcome()
    expect_finished(
        finished, "completed", "all_rooms_verified", 3, "returning", rooms=3
    )
    robot.arrive_at_dock()
    await plan.wait_for_docked()
    assert plan.error is None
    assert started == list(ROOMS)
    # One command for the whole plan, and no replacement repeated or stopped it.
    assert len(plan.coverage_commands()) == 1
    assert STOP_PAYLOAD not in robot.received()
    # Home Assistant followed the clean without a gap.
    assert STATE_UNAVAILABLE not in states
    assert list(dict.fromkeys(states)) == ["cleaning", "returning", "docked"]
    replaced = _link_records(plan)[before:]
    assert set(replaced) == {("hermes_link_replaced", "requests")}
    assert len(replaced) >= len(ROOMS) + 1
