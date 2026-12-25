"""Repeat offers every room of a clean, though Matic's record can name fewer."""

from __future__ import annotations

import asyncio
from http import HTTPStatus
from typing import Any

import pytest
from homeassistant.const import ATTR_ENTITY_ID
from pytest_homeassistant_custom_component.typing import ClientSessionGenerator

from custom_components.matic_robot.const import DOMAIN

from .hermes_sim import Phase
from .plan_run import VACUUM, PlanRun
from .sim_crossing import CrossingRobot
from .sim_mission import SimFloor, three_room_floor

pytestmark = pytest.mark.usefixtures("frontend")


@pytest.fixture
def floor() -> SimFloor:
    return three_room_floor()


@pytest.fixture
def robot(floor: SimFloor) -> CrossingRobot:
    robot = CrossingRobot()
    robot.set_floor(floor)
    return robot


async def _history(
    plan: PlanRun, hass_client: ClientSessionGenerator
) -> dict[str, Any]:
    response = await (await hass_client()).get(
        f"/api/matic_robot/runs/{plan.entry.entry_id}"
    )
    assert response.status == HTTPStatus.OK
    return await response.json()


async def _clean(
    plan: PlanRun, robot: CrossingRobot, *, skip: bool, restart: bool = False
) -> None:
    await plan.start(
        {"room": "Kitchen", "cleaning_mode": "vacuum", "coverage_setting": "quick"},
        {"room": "Study", "cleaning_mode": "vacuum"},
        {
            "room": "Hall",
            "cleaning_mode": "vacuum",
            "coverage_setting": "heavy_duty",
        },
    )
    if restart:
        # Reloading an enabled entry keeps the run, as a restart does.
        assert await plan.hass.config_entries.async_reload(plan.entry.entry_id)
        await plan.wait_for_recovery()
        # The first report after a restart only names the clean.
        robot.reach("Kitchen")
        await plan.poll()
    robot.finish_room()
    await plan.poll()
    if skip:
        await plan.call(DOMAIN, "skip_room", room="Study")
    else:
        robot.finish_room()
    await plan.poll()
    robot.finish_room()
    robot.finish_session()
    await plan.poll()
    robot.arrive_at_dock()
    await plan.wait_for_finished()


async def test_repeat_after_a_skip_cleans_every_room_that_was_cleaned(
    plan: PlanRun, robot: CrossingRobot, hass_client: ClientSessionGenerator
) -> None:
    await _clean(plan, robot, skip=True)
    history = await _history(plan, hass_client)
    target = history["repeat_target"]
    assert target["rooms"] == ["Kitchen", "Hall"]
    assert history["repeat_targets"][0] == target

    await plan.hass.services.async_call(
        "vacuum",
        "send_command",
        {
            ATTR_ENTITY_ID: VACUUM,
            "command": "redo_recent_clean",
            "params": {"expected_session_id": target["id"]},
        },
        blocking=True,
    )
    names = {room.id: room.name for room in robot.floor.rooms}
    async with asyncio.timeout(10):
        await robot.wait_for_phase(Phase.CLEANING)
        assert robot.session is not None
        while len(robot.session.visits) < 2:
            await plan.poll()
    assert [
        (names[visit.room], set(visit.modes))
        for visit in robot.session.visits
        if visit.room is not None
    ] == [("Kitchen", {0}), ("Hall", {0})]
    robot.finish_room()
    await plan.poll()
    robot.finish_room()
    robot.finish_session()
    await plan.poll()
    robot.arrive_at_dock()
    async with asyncio.timeout(10):
        while len(plan.finished) < 2:
            await plan.poll()
    assert plan.finished[1]["outcome"] == "completed"
    assert (await _history(plan, hass_client))["repeat_target"]["rooms"] == [
        "Kitchen",
        "Hall",
    ]


async def test_repeat_of_an_unchanged_clean_stays_the_robots_own(
    plan: PlanRun, robot: CrossingRobot, hass_client: ClientSessionGenerator
) -> None:
    await _clean(plan, robot, skip=False)
    target = (await _history(plan, hass_client))["repeat_target"]
    assert target["rooms"] == ["Kitchen", "Study", "Hall"]


async def test_a_room_cleaned_across_a_restart_is_repeated_once(
    plan: PlanRun, robot: CrossingRobot, hass_client: ClientSessionGenerator
) -> None:
    await _clean(plan, robot, skip=True, restart=True)
    target = (await _history(plan, hass_client))["repeat_target"]
    assert target["rooms"] == ["Kitchen", "Hall"]
