"""A routine link close on a home with two mapped floors."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from uuid import UUID

import pytest
from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import MockConfigEntry

from .hermes_sim import RunningSimulator, SimulatedRobot
from .sim_mission import SimFloor, displayed_mission, map_pages, two_room_floor

GROUND = two_room_floor()
UPPER = SimFloor(8, UUID("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"), GROUND.rooms)
LAYERS = ("map_compressed_rgb", "map_integrated")


@pytest.fixture
def robot() -> SimulatedRobot:
    """Serve the saved pages of both floors, as a robot that keeps two does."""
    robot = SimulatedRobot()
    robot.set_mapped_floors((GROUND, UPPER), GROUND)
    for name, ground, upper in zip(
        LAYERS, map_pages(GROUND), map_pages(UPPER), strict=True
    ):
        robot.set_collection(name, [*ground, *upper])
    return robot


async def _until(condition: Callable[[], object]) -> None:
    async with asyncio.timeout(15):
        while not condition():  # noqa: ASYNC110
            await asyncio.sleep(0.02)


async def _reopened_and_replayed(
    robot: SimulatedRobot, simulator: RunningSimulator
) -> None:
    """Drop the link once and wait for both map streams to send everything."""
    before = {name: robot.reads[name] for name in LAYERS}
    simulator.link.drop()
    await _until(lambda: all(robot.reads[name] > before[name] for name in LAYERS))
    # The replay itself sends no signal when it ends.
    await asyncio.sleep(2)


async def test_other_floor_resent_after_a_close_keeps_the_room_map(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    simulator: RunningSimulator,
) -> None:
    runtime = loaded_entry.runtime_data
    slam_map = runtime.slam_map

    def current() -> bool:
        return slam_map.floor_plan_is_current(runtime.session.floor.value)

    await _until(
        lambda: (
            current()
            and slam_map._missions.pending
            and not slam_map._missions.blocks_active
        )
    )
    seen: list[bool] = []
    slam_map.async_add_listener(lambda: seen.append(current()))

    for _close in range(2):
        await _reopened_and_replayed(robot, simulator)

    assert seen
    assert all(seen)

    # A real floor change right after a close still replaces the map.
    simulator.link.cut()
    robot.set_collection(
        "displayed_mission", [(b"current", displayed_mission((GROUND, UPPER), UPPER))]
    )
    simulator.link.restore()
    await _until(lambda: slam_map.mission_identity.mission_id == UPPER.mission_id)
