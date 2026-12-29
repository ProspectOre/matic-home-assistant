"""A room the robot finished before its queue changed still counts.

The robot's record of a clean lists only the rooms it was last sent, so the
rooms before a queue change are in no record. The run credits one when Home
Assistant saw the robot clean it and then move on by itself.
"""

from __future__ import annotations

import asyncio
from typing import Any
from uuid import UUID

import pytest
from homeassistant.core import callback
from homeassistant.helpers import entity_registry as er
from homeassistant.util import dt as dt_util

import custom_components.matic_robot.managed_observation as managed_observation_module
from custom_components.matic_robot import managed_reconciliation
from custom_components.matic_robot.client import queue_progress
from custom_components.matic_robot.const import DOMAIN

from .plan_run import PlanRun, expect_finished
from .sim_crossing import CrossingRobot
from .sim_mission import SimFloor, SimRoom, three_room_floor
from .test_plan_controls import _room_names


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


@pytest.fixture
def results(plan: PlanRun) -> dict[str, tuple[str, str]]:
    """Each room's announced result and reason, as the run settles it."""
    rooms: dict[str, tuple[str, str]] = {}
    for result in ("completed", "skipped", "ended_unverified"):

        @callback
        def announced(event: Any, result: str = result) -> None:
            rooms[event.data["room"]] = (result, event.data["reason_code"])

        plan.hass.bus.async_listen(f"{DOMAIN}_room_{result}", announced)
    return rooms


SEEN = ("completed", "cleaning_observed")
RECORDED = ("completed", "verified_completion")
SKIPPED = ("skipped", "owner_skipped")


async def _next_room(plan: PlanRun, robot: CrossingRobot) -> None:
    robot.finish_room()
    await plan.poll()


async def _end(plan: PlanRun, robot: CrossingRobot) -> dict[str, Any]:
    robot.finish_room()
    robot.finish_session()
    await plan.poll()
    robot.arrive_at_dock()
    return await plan.wait_for_finished()


@pytest.mark.parametrize("restart", [False, True], ids=["running", "restarted"])
async def test_skipping_the_current_room_keeps_the_room_before(
    plan: PlanRun, robot: CrossingRobot, results: dict[str, Any], restart: bool
) -> None:
    """The clean recorded on a real robot: finish, skip the next, clean the last."""
    await plan.start("Kitchen", "Study", "Hall")
    await _next_room(plan, robot)
    await plan.call(DOMAIN, "skip_room", room="Study")
    await plan.poll()
    if restart:
        assert await plan.hass.config_entries.async_reload(plan.entry.entry_id)
        await plan.wait_for_recovery()

    finished = await _end(plan, robot)

    expect_finished(finished, "completed", "all_rooms_settled", 2, "docked", rooms=3)
    assert results == {"Kitchen": SEEN, "Study": SKIPPED, "Hall": RECORDED}


@pytest.mark.parametrize("restart", [False, True], ids=["running", "restarted"])
async def test_a_room_skipped_and_then_added_back_is_credited(
    plan: PlanRun, robot: CrossingRobot, results: dict[str, Any], restart: bool
) -> None:
    await plan.start("Kitchen", "Study", "Hall")
    await plan.call(DOMAIN, "skip_room", room="Study")
    assert _room_names(robot) == ["Kitchen", "Hall"]
    await plan.call(
        DOMAIN,
        "clean_room_again",
        room="Study",
        cleaning_mode="vacuum_and_mop",
        coverage_setting="standard",
    )
    assert _room_names(robot) == ["Kitchen", "Hall", "Study"]
    if restart:
        assert await plan.hass.config_entries.async_reload(plan.entry.entry_id)
        await plan.wait_for_recovery()
        robot.reach("Kitchen")
        await plan.poll()
    await _next_room(plan, robot)
    await _next_room(plan, robot)

    finished = await _end(plan, robot)

    expect_finished(finished, "completed", "all_rooms_verified", 3, "docked", rooms=3)
    assert results["Study"] == RECORDED


async def test_clean_next_keeps_the_room_before(
    plan: PlanRun, robot: CrossingRobot, results: dict[str, Any]
) -> None:
    await plan.start("Kitchen", "Study", "Hall", "Den")
    await _next_room(plan, robot)
    await plan.call(DOMAIN, "clean_room_next", room="Den")
    assert _room_names(robot) == ["Kitchen", "Study", "Den", "Hall"]
    await _next_room(plan, robot)
    await _next_room(plan, robot)

    finished = await _end(plan, robot)

    expect_finished(finished, "completed", "all_rooms_verified", 4, "docked", rooms=4)
    assert results == {
        "Kitchen": SEEN,
        "Study": RECORDED,
        "Den": RECORDED,
        "Hall": RECORDED,
    }


async def test_two_changes_keep_every_room_before_them(
    plan: PlanRun, robot: CrossingRobot, results: dict[str, Any]
) -> None:
    await plan.start("Kitchen", "Study", "Hall")
    await _next_room(plan, robot)
    await plan.call(DOMAIN, "clean_room_again", room="Study")
    await _next_room(plan, robot)
    await plan.call(DOMAIN, "clean_room_again", room="Hall")

    finished = await _end(plan, robot)

    expect_finished(finished, "completed", "all_rooms_verified", 3, "docked", rooms=3)
    assert results == {"Kitchen": SEEN, "Study": SEEN, "Hall": RECORDED}


async def test_the_record_decides_for_a_room_it_names(
    plan: PlanRun,
    robot: CrossingRobot,
    results: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The Kitchen, queued once more, is on the last list and never done there."""
    monkeypatch.setattr(
        managed_observation_module, "SESSION_HISTORY_TIMEOUT_SECONDS", 2
    )
    await plan.start("Kitchen", "Study")
    await _next_room(plan, robot)
    await plan.call(DOMAIN, "clean_room_again", room="Kitchen")
    assert _room_names(robot) == ["Kitchen", "Study", "Kitchen"]

    await _end(plan, robot)

    assert results["Study"] == RECORDED
    assert results["Kitchen"] not in (SEEN, RECORDED)


async def test_a_room_only_driven_through_is_not_credited(
    plan: PlanRun,
    robot: CrossingRobot,
    results: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Home Assistant never saw the robot stay in the Kitchen."""
    monkeypatch.setattr(
        managed_observation_module, "SESSION_HISTORY_TIMEOUT_SECONDS", 2
    )
    monkeypatch.setattr(queue_progress, "SETTLED_SECONDS", 30)
    await plan.start("Kitchen", "Study", "Hall")
    await _next_room(plan, robot)
    # The Study is reached now, and nothing says the Kitchen was cleaned.
    monkeypatch.setattr(queue_progress, "SETTLED_SECONDS", 0)
    await plan.call(DOMAIN, "skip_room", room="Hall")

    finished = await _end(plan, robot)

    assert finished["completed_room_count"] == 1
    assert results["Kitchen"] == ("ended_unverified", "unverified_completion")
    assert results["Study"] == RECORDED


async def test_a_late_record_still_keeps_the_room_before_a_skip(
    plan: PlanRun, robot: CrossingRobot, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The record arrives after the run gave up waiting for it."""
    monkeypatch.setattr(
        managed_observation_module, "SESSION_HISTORY_TIMEOUT_SECONDS", 0.25
    )
    monkeypatch.setattr(managed_reconciliation, "OEM_STOP_RECONCILIATION_SECONDS", 10)
    monkeypatch.setattr(
        managed_reconciliation, "OEM_STOP_RECONCILIATION_POLL_SECONDS", 0.05
    )
    late: dict[str, str] = {}

    @callback
    def reconciled(event: Any) -> None:
        late[event.data["room"]] = event.data["reason_code"]

    plan.hass.bus.async_listen(f"{DOMAIN}_room_reconciled", reconciled)
    robot.hold_history_updates = True
    await plan.start("Kitchen", "Study", "Hall")
    await _next_room(plan, robot)
    await plan.call(DOMAIN, "skip_room", room="Study")
    await plan.poll()
    finished = await _end(plan, robot)
    assert finished["completed_room_count"] == 0
    assert late == {}

    robot.release_history()
    async with asyncio.timeout(10):
        while len(late) < 2:
            await plan.poll()

    assert late == {
        "Kitchen": "cleaning_observed",
        "Hall": "native_reconciled_completion",
    }


async def _restart(plan: PlanRun, robot: CrossingRobot, while_down: Any = None) -> None:
    entries = plan.hass.config_entries
    assert await entries.async_unload(plan.entry.entry_id)
    if while_down is not None:
        while_down()
    assert await entries.async_setup(plan.entry.entry_id)
    await plan.wait_for_recovery()
    # The first report after a start only names the session.
    for _ in range(2):
        robot.reach("Study")
        await plan.poll()


async def test_a_restart_before_the_skip_keeps_the_room_before(
    plan: PlanRun, robot: CrossingRobot, results: dict[str, Any]
) -> None:
    await plan.start("Kitchen", "Study", "Hall")
    await _next_room(plan, robot)
    # A second report from the Study settles that the Kitchen was left.
    robot.reach("Study")
    await plan.poll()
    await _restart(plan, robot)
    # A second one finds what the first took back.
    await _restart(plan, robot)
    await plan.call(DOMAIN, "skip_room", room="Study")
    await plan.poll()

    finished = await _end(plan, robot)

    expect_finished(finished, "completed", "all_rooms_settled", 2, "docked", rooms=3)
    assert results == {"Kitchen": SEEN, "Study": SKIPPED, "Hall": RECORDED}


async def test_a_room_left_during_a_restart_is_not_credited(
    plan: PlanRun,
    robot: CrossingRobot,
    results: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Home Assistant didn't see how the robot came to leave the Kitchen."""
    monkeypatch.setattr(
        managed_observation_module, "SESSION_HISTORY_TIMEOUT_SECONDS", 2
    )
    await plan.start("Kitchen", "Study", "Hall")
    await plan.poll()
    await _restart(plan, robot, robot.finish_room)
    await plan.call(DOMAIN, "skip_room", room="Study")
    await plan.poll()

    finished = await _end(plan, robot)

    assert finished["completed_room_count"] == 1
    assert results["Kitchen"] == ("ended_unverified", "unverified_completion")
    assert results["Hall"] == RECORDED


async def test_a_room_before_a_skip_shows_when_it_was_finished(
    plan: PlanRun, robot: CrossingRobot
) -> None:
    """And an unknown duration, not the one of the clean before."""
    registry = er.async_get(plan.hass)
    session = plan.entry.runtime_data.session
    async with asyncio.timeout(20):
        while session.floor.value is None:
            await plan.poll()
    kitchen = next(r for r in session.floor.value.rooms if r.name == "Kitchen")
    sensors = []
    for suffix in ("last_cleaned", "clean_duration"):
        entity_id = registry.async_get_entity_id(
            "sensor",
            DOMAIN,
            f"{session.info.serial_number}_room_{kitchen.id}_{suffix}",
        )
        assert entity_id is not None
        registry.async_update_entity(entity_id, disabled_by=None)
        sensors.append(entity_id)
    assert await plan.hass.config_entries.async_reload(plan.entry.entry_id)

    def shown() -> list[str]:
        return [plan.hass.states.get(entity_id).state for entity_id in sensors]

    await plan.start("Kitchen")
    await _end(plan, robot)
    await plan.poll()
    plan.finished.clear()
    before = shown()
    assert not {"unknown", "unavailable"} & set(before)

    await plan.start("Kitchen", "Study", "Hall")
    await _next_room(plan, robot)
    left = dt_util.utcnow()
    await asyncio.sleep(1.1)
    await plan.call(DOMAIN, "skip_room", room="Study")
    await plan.poll()
    robot.finish_room()
    robot.finish_session()
    await plan.poll()
    robot.arrive_at_dock()
    async with asyncio.timeout(20):
        while not plan.finished:
            await plan.poll()
    await plan.poll()

    last_cleaned, duration = shown()
    cleaned = dt_util.parse_datetime(last_cleaned)
    assert dt_util.parse_datetime(before[0]) <= cleaned <= left
    assert duration == "unknown"
    history = plan.entry.runtime_data.cleaning_plans.history
    latest = history.snapshot(robot.serial_number)["last_completed_by_room"][kitchen.id]
    assert dt_util.parse_datetime(latest["at"]) > dt_util.parse_datetime(before[0])
    assert latest["duration_seconds"] is None


@pytest.mark.parametrize("rooms", [("Kitchen",), ("Kitchen", "Study")])
async def test_an_added_room_keeps_the_credit_of_the_plans_own(
    plan: PlanRun,
    robot: CrossingRobot,
    results: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
    rooms: tuple[str, ...],
) -> None:
    """The robot's record of the clean then names a room the plan doesn't."""
    monkeypatch.setattr(
        managed_observation_module, "SESSION_HISTORY_TIMEOUT_SECONDS", 2
    )
    await plan.start(*rooms)
    await plan.call(
        DOMAIN,
        "clean_room_again",
        room="Den",
        cleaning_mode="vacuum",
        coverage_setting="standard",
    )
    assert _room_names(robot) == [*rooms, "Den"]
    for _ in rooms:
        await _next_room(plan, robot)

    finished = await _end(plan, robot)

    count = len(rooms)
    expect_finished(
        finished, "completed", "all_rooms_verified", count, "docked", rooms=count
    )
    assert results == dict.fromkeys(rooms, RECORDED)


async def test_a_one_room_plan_keeps_its_credit_after_two_added_rooms(
    plan: PlanRun, robot: CrossingRobot, results: dict[str, Any]
) -> None:
    """The second change drops the plan's finished room from the robot's record."""
    settings = {"cleaning_mode": "vacuum", "coverage_setting": "standard"}
    await plan.start("Kitchen")
    await plan.call(DOMAIN, "clean_room_again", room="Den", **settings)
    await _next_room(plan, robot)
    await plan.call(DOMAIN, "clean_room_again", room="Hall", **settings)
    await _next_room(plan, robot)

    await _end(plan, robot)

    assert results == {"Kitchen": SEEN}
