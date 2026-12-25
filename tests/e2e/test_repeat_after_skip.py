"""Repeat offers every room of a clean, though Matic's record can name fewer."""

from __future__ import annotations

import asyncio
from contextvars import ContextVar
from http import HTTPStatus
from typing import Any
from unittest.mock import patch
from uuid import UUID

import pytest
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.exceptions import ServiceValidationError
from pytest_homeassistant_custom_component.typing import ClientSessionGenerator

from custom_components.matic_robot.const import DOMAIN

from .hermes_sim import Phase
from .plan_run import VACUUM, PlanRun
from .sim_crossing import CrossingRobot
from .sim_mission import SimFloor, SimRoom, three_room_floor

pytestmark = pytest.mark.usefixtures("frontend")


@pytest.fixture
def floor() -> SimFloor:
    floor = three_room_floor()
    den = SimRoom(
        UUID("44444444-4444-4444-8444-444444444444"),
        "Den",
        ((6.0, 0.0), (8.0, 0.0), (8.0, 1.5), (6.0, 1.5)),
    )
    return SimFloor(floor.mission_id, floor.partition_id, (*floor.rooms, den))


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


async def test_a_room_not_reached_before_a_stop_is_repeated_too(
    plan: PlanRun, robot: CrossingRobot, hass_client: ClientSessionGenerator
) -> None:
    await plan.start(
        *(
            {"room": room, "cleaning_mode": "vacuum"}
            for room in ("Kitchen", "Study", "Hall", "Den")
        )
    )
    robot.finish_room()
    await plan.poll()
    await plan.call(DOMAIN, "skip_room", room="Study")
    await plan.poll()
    await plan.call("vacuum", "stop")
    robot.arrive_at_dock()
    await plan.wait_for_finished()
    target = (await _history(plan, hass_client))["repeat_target"]
    assert target["rooms"] == ["Kitchen", "Hall", "Den"]


@pytest.mark.parametrize(
    ("meanwhile", "reason"),
    [("stop", "command_superseded"), ("clean", "redo_robot_busy")],
)
async def test_repeat_gives_way_to_a_stop_or_a_clean_during_its_read(
    plan: PlanRun, robot: CrossingRobot, meanwhile: str, reason: str
) -> None:
    await _clean(plan, robot, skip=True)
    sent = len(plan.coverage_commands())
    client = type(plan.entry.runtime_data.client)
    read = client.async_get_cleaning_session_records
    reading, release = asyncio.Event(), asyncio.Event()
    # The history sync reads the same records; only the command's read waits.
    repeating = ContextVar("repeating", default=False)

    async def slow_read(self: Any, **options: Any) -> Any:
        records = await read(self, **options)
        if repeating.get():
            reading.set()
            await release.wait()
        return records

    async def repeat_last() -> None:
        repeating.set(True)
        await plan.hass.services.async_call(
            "vacuum",
            "send_command",
            {ATTR_ENTITY_ID: VACUUM, "command": "redo_last_clean"},
            blocking=True,
        )

    with patch.object(client, "async_get_cleaning_session_records", slow_read):
        repeat = asyncio.create_task(repeat_last())
        stop = None
        try:
            await asyncio.wait_for(reading.wait(), 5)
            if meanwhile == "stop":
                # Matic Map's Stop counts at once; its trip home follows Repeat.
                stop = asyncio.create_task(
                    plan.call(
                        DOMAIN, "stop_intelligent_cleaning", include_unmanaged=True
                    )
                )
                control = plan.entry.runtime_data.cleaning_plans.control
                serial = plan.entry.runtime_data.session.info.serial_number
                before = control.stop_request_generation(serial)
                async with asyncio.timeout(5):
                    while control.stop_request_generation(serial) == before:
                        await plan.poll()
            else:
                robot.start_cleaning("Kitchen")
                await plan.poll()
        finally:
            release.set()
        with pytest.raises(ServiceValidationError) as refused:
            await asyncio.wait_for(repeat, 10)
        if stop is not None:
            await asyncio.wait_for(stop, 10)
    assert refused.value.translation_key == reason
    assert len(plan.coverage_commands()) == sent
    assert len(plan.finished) == 1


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
