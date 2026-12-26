"""Queue changes while the robot drives through a queued room to another one."""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
from homeassistant.exceptions import ServiceValidationError
from pytest_homeassistant_custom_component.typing import ClientSessionGenerator

from custom_components.matic_robot import leg_finish
from custom_components.matic_robot.client import queue_progress
from custom_components.matic_robot.client.models import Room
from custom_components.matic_robot.client.queue_progress import QueueChange
from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.http import queue_api_url

from .hermes_sim import STOP_PAYLOAD
from .plan_run import VACUUM, PlanRun, expect_finished
from .sim_crossing import CrossingRobot
from .sim_mission import SimFloor, three_room_floor
from .test_plan_controls import _room_names


@pytest.fixture
def floor() -> SimFloor:
    return three_room_floor()


@pytest.fixture
def robot(floor: SimFloor) -> CrossingRobot:
    robot = CrossingRobot()
    robot.set_floor(floor)
    robot.crosses = "Study"
    return robot


@pytest.mark.parametrize(
    ("action", "room", "left"),
    [
        ("clean_room_next", "Hall", ["Kitchen", "Hall", "Study"]),
        ("skip_room", "Hall", ["Kitchen", "Study"]),
        ("skip_room", "Study", ["Kitchen", "Hall"]),
        ("skip_room", "Kitchen", ["Study", "Hall"]),
    ],
)
async def test_a_change_on_the_way_to_the_first_room_keeps_every_other_room(
    plan: PlanRun, robot: CrossingRobot, action: str, room: str, left: list[str]
) -> None:
    await plan.start("Kitchen", "Study", "Hall")
    await plan.poll()

    await plan.call(DOMAIN, action, room=room)

    assert _room_names(robot) == left


async def test_a_change_on_the_way_to_a_later_room_waits_until_it_cleans(
    plan: PlanRun, robot: CrossingRobot
) -> None:
    robot.crosses = None
    await plan.start("Kitchen", "Study", "Hall")
    await plan.poll()
    robot.drive_through("Hall")
    await plan.poll()

    with pytest.raises(ServiceValidationError) as err:
        await plan.call(DOMAIN, "skip_room", room="Hall")
    assert err.value.translation_key == "queue_current_room_unknown"
    assert _room_names(robot) == ["Kitchen", "Study", "Hall"]

    robot.reach("Kitchen")
    robot.finish_room()
    await plan.poll()
    await plan.call(DOMAIN, "skip_room", room="Hall")
    assert _room_names(robot) == ["Kitchen", "Study"]


async def test_a_neighbor_named_while_cleaning_does_not_move_the_queue(
    plan: PlanRun, robot: CrossingRobot, monkeypatch: pytest.MonkeyPatch
) -> None:
    robot.crosses = None
    await plan.start("Kitchen", "Study", "Hall")
    await plan.poll()
    monkeypatch.setattr(queue_progress, "SETTLED_SECONDS", 30)
    robot.set_current_area("Study")
    await plan.poll()

    with pytest.raises(ServiceValidationError):
        await plan.call(DOMAIN, "clean_room_next", room="Hall")
    robot.set_current_area("Kitchen")
    await plan.poll()
    # The robot may have finished the Kitchen, until it stays there again.
    with pytest.raises(ServiceValidationError):
        await plan.call(DOMAIN, "clean_room_next", room="Hall")
    monkeypatch.setattr(queue_progress, "SETTLED_SECONDS", 0)
    await plan.call(DOMAIN, "clean_room_next", room="Hall")

    assert _room_names(robot) == ["Kitchen", "Hall", "Study"]


async def test_the_list_keeps_the_first_room_on_the_way_there(
    frontend: None,
    plan: PlanRun,
    robot: CrossingRobot,
    hass_client: ClientSessionGenerator,
) -> None:
    await plan.start("Kitchen", "Study", "Hall")
    await plan.poll()

    response = await (await hass_client()).get(queue_api_url(plan.entry.entry_id))
    body = await response.json()

    assert body["source"] == "robot"
    assert [(step["name"], step["position"]) for step in body["steps"]] == [
        ("Kitchen", "current"),
        ("Study", "waiting"),
        ("Hall", "waiting"),
    ]


async def _save_smart_stop_plan(plan: PlanRun) -> None:
    await plan.call(
        DOMAIN,
        "save_plan",
        plan_id="evening",
        name="Evening",
        run_behavior="ordered",
        rooms=[{"room": "Kitchen"}, {"room": "Study"}, {"room": "Hall"}],
        finish_current_room=True,
        finish_current_room_threshold=0,
    )


def _kept_rooms(plan: PlanRun, monkeypatch: pytest.MonkeyPatch) -> list[Room]:
    """Collect the room the robot keeps, once it confirms a Smart Stop."""
    client = plan.entry.runtime_data.session.client
    change = client.async_end_after_current_room
    kept: list[Room] = []

    async def confirmed(*args: Any, **kwargs: Any) -> QueueChange:
        confirmed_change = await change(*args, **kwargs)
        kept.append(confirmed_change.current)
        return confirmed_change

    monkeypatch.setattr(client, "async_end_after_current_room", confirmed)
    return kept


async def _stop(plan: PlanRun) -> None:
    await plan.hass.services.async_call(
        DOMAIN, "stop_intelligent_cleaning", {"entity_id": VACUUM}, blocking=True
    )


async def test_smart_stop_on_the_way_to_the_first_room_keeps_that_room(
    plan: PlanRun, robot: CrossingRobot, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _save_smart_stop_plan(plan)
    kept = _kept_rooms(plan, monkeypatch)
    await plan.start_service("run_selected_plan", plan="evening")
    await plan.poll()

    await _stop(plan)
    async with asyncio.timeout(10):
        while len(plan.coverage_commands()) < 2:
            await plan.poll()

    assert _room_names(robot) == ["Kitchen"]
    # The robot arrives before it confirms the change, then passes the next
    # room's door while it cleans.
    robot.reach("Kitchen")
    async with asyncio.timeout(10):
        while not kept:
            await plan.poll()
    for area in ("Study", "Kitchen"):
        robot.reach(area)
        await plan.poll()
    robot.finish_room()
    robot.finish_session()
    await plan.poll()
    robot.arrive_at_dock()

    expect_finished(
        await plan.outcome(),
        "cancelled",
        "managed_stop",
        1,
        "returning",
        "docked",
        rooms=3,
    )
    assert STOP_PAYLOAD not in robot.received()


@pytest.mark.parametrize("ends", [False, True], ids=["back", "mission_ended"])
async def test_smart_stop_while_a_neighbor_is_named_lets_the_room_finish(
    plan: PlanRun, robot: CrossingRobot, monkeypatch: pytest.MonkeyPatch, ends: bool
) -> None:
    monkeypatch.setattr(leg_finish, "ROOM_RETRY_SECONDS", 0.05)
    robot.crosses = None
    kept = _kept_rooms(plan, monkeypatch)
    await _save_smart_stop_plan(plan)
    await plan.start_service("run_selected_plan", plan="evening")
    await plan.poll()
    monkeypatch.setattr(queue_progress, "SETTLED_SECONDS", 30)
    robot.drive_through("Landing")
    await plan.poll()

    await _stop(plan)
    robot.drive_through("Study")
    for _ in range(3):
        await plan.poll()
    assert len(plan.coverage_commands()) == 1
    if ends:
        # Every room was done before the request could be taken.
        for _ in range(2):
            robot.finish_room()
            await plan.poll()
    else:
        robot.reach("Kitchen")
        await plan.poll()
        monkeypatch.setattr(queue_progress, "SETTLED_SECONDS", 0)
        async with asyncio.timeout(10):
            while not kept:
                await plan.poll()
        assert _room_names(robot) == ["Kitchen"]
    robot.finish_room()
    robot.finish_session()
    await plan.poll()
    robot.arrive_at_dock()

    finished = await plan.outcome()
    assert (finished["reason_code"], finished["completed_room_count"]) == (
        ("all_rooms_verified", 3) if ends else ("managed_stop", 1)
    )
    assert STOP_PAYLOAD not in robot.received()


async def test_smart_stop_taken_in_the_next_room_lets_that_room_finish(
    plan: PlanRun, robot: CrossingRobot, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(leg_finish, "ROOM_RETRY_SECONDS", 0.05)
    robot.crosses = None
    kept = _kept_rooms(plan, monkeypatch)
    await _save_smart_stop_plan(plan)
    await plan.start_service("run_selected_plan", plan="evening")
    await plan.poll()
    robot.drive_through("Landing")
    await plan.poll()
    monkeypatch.setattr(queue_progress, "SETTLED_SECONDS", 30)

    await _stop(plan)
    robot.reach("Kitchen")
    robot.finish_room()
    await plan.poll()
    monkeypatch.setattr(queue_progress, "SETTLED_SECONDS", 0)
    async with asyncio.timeout(10):
        while not kept:
            await plan.poll()
    assert kept[0].name == "Study"
    robot.finish_room()
    robot.finish_session()
    await plan.poll()
    robot.arrive_at_dock()

    finished = await plan.outcome()
    assert finished["reason_code"] == "managed_stop"
    assert finished["completed_room_count"] == 2
    assert STOP_PAYLOAD not in robot.received()


async def test_smart_stop_after_a_reorder_credits_the_rooms_cleaned_before(
    plan: PlanRun, robot: CrossingRobot, monkeypatch: pytest.MonkeyPatch
) -> None:
    robot.crosses = None
    kept = _kept_rooms(plan, monkeypatch)
    await _save_smart_stop_plan(plan)
    await plan.start_service("run_selected_plan", plan="evening")
    await plan.poll()
    await plan.call(DOMAIN, "clean_room_next", room="Hall")
    # Names the last room on the way, which the change below takes out.
    robot.drive_through("Study")
    await plan.poll()
    robot.reach("Kitchen")
    await plan.poll()
    robot.finish_room()
    await plan.poll()

    await _stop(plan)
    async with asyncio.timeout(10):
        while not kept:
            await plan.poll()
    assert kept[0].name == "Hall"
    robot.finish_room()
    robot.finish_session()
    await plan.poll()
    robot.arrive_at_dock()

    finished = await plan.outcome()
    assert finished["reason_code"] == "managed_stop"
    assert finished["completed_room_count"] == 2
    assert STOP_PAYLOAD not in robot.received()
