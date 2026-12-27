"""A managed clean through a full bag."""

from __future__ import annotations

import asyncio

import pytest
from homeassistant.core import HomeAssistant

from custom_components.matic_robot import managed_run, stop_return

from .hermes_sim import (
    DOCK_PAYLOAD,
    RESUME_PAYLOAD,
    STOP_PAYLOAD,
    Phase,
    SimulatedRobot,
)
from .plan_run import VACUUM, PlanRun, expect_finished
from .sim_bag import (
    carry_on,
    fill_bag,
    leave_dock_pause,
    lose_task_flag,
    open_lid,
    pause_on_dock,
    replace_bag,
)


def _vacuum(plan: PlanRun) -> str:
    state = plan.hass.states.get(VACUUM)
    assert state is not None
    return state.state


@pytest.mark.parametrize("restart", [False, True])
async def test_a_full_bag_holds_the_room_until_the_robot_carries_on(
    plan: PlanRun, robot: SimulatedRobot, hass: HomeAssistant, restart: bool
) -> None:
    await plan.start()
    sent = robot.received()
    fill_bag(robot)
    await plan.held_for("paused")
    if restart:
        assert await hass.config_entries.async_reload(plan.entry.entry_id)
        await plan.wait_for_recovery()
        await plan.held_for("paused")
    for step in (open_lid, replace_bag):
        step(robot)
        # An error code shows once two sightings carry it.
        for _sighting in range(3):
            await plan.poll()
            assert _vacuum(plan) == "paused"
            assert plan.held() == "paused"
    carry_on(robot)
    await plan.held_for(None)
    assert _vacuum(plan) == "cleaning"

    robot.finish_room()
    await plan.poll()
    robot.finish_room()
    robot.finish_session()
    await plan.poll()
    robot.arrive_at_dock()
    expect_finished(
        await plan.wait_for_finished(), "completed", "all_rooms_verified", 2, "docked"
    )
    # Home Assistant sent nothing: the robot carried on by itself.
    assert robot.received() == sent


async def test_a_clean_the_robot_drops_on_a_full_bag_ends(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await plan.start()
    fill_bag(robot)
    await plan.held_for("paused")
    robot._end_session(completed=False)
    robot.arrive_at_dock()

    finished = await plan.outcome()
    expect_finished(finished, "unverified", "native_task_ended", 0, "docked")
    assert len(plan.coverage_commands()) == 1


async def test_a_full_bag_nobody_changes_ends_the_clean_in_time(
    plan: PlanRun, robot: SimulatedRobot, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(managed_run, "remaining_completion_time", lambda *_: 2.0)
    await plan.start()
    fill_bag(robot)
    await plan.held_for("paused")

    finished = await plan.outcome()
    assert (finished["outcome"], finished["reason_code"]) == (
        "failed",
        "completion_timeout",
    )
    assert STOP_PAYLOAD in robot.received()
    assert len(plan.coverage_commands()) == 1


async def test_stop_works_while_the_bag_is_full(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await plan.start()
    fill_bag(robot)
    await plan.held_for("paused")
    await plan.call("vacuum", "return_to_base")
    assert STOP_PAYLOAD in robot.received()
    robot.arrive_at_dock()

    finished = await plan.outcome()
    assert finished["outcome"] == "cancelled"
    assert finished["completed_room_count"] == 0
    assert len(plan.coverage_commands()) == 1


async def test_a_pause_that_loses_its_task_flag_still_holds_the_clean(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await plan.start()
    sent = robot.received()
    fill_bag(robot)
    for _sighting in range(3):
        await plan.poll()
    lose_task_flag(robot)
    for _sighting in range(3):
        await plan.poll()
        assert _vacuum(plan) == "paused"
        assert plan.held() == "paused"
    replace_bag(robot)
    carry_on(robot)
    await plan.held_for(None)
    robot.finish_room()
    await plan.poll()
    robot.finish_room()
    robot.finish_session()
    robot.arrive_at_dock()
    expect_finished(
        await plan.outcome(), "completed", "all_rooms_verified", 2, "docked"
    )
    assert robot.received() == sent


async def test_a_full_bag_then_a_wait_on_the_dock_keeps_the_clean(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    """Replay a plan of December 14, 2026, resumed twice from Home Assistant."""
    await plan.start()
    sent = len(robot.received())
    fill_bag(robot)
    for _sighting in range(3):
        await plan.poll()
    await plan.call("vacuum", "start")
    await plan.held_for(None)
    robot._set_phase(Phase.PAUSED)
    await plan.held_for("paused")
    replace_bag(robot)
    await plan.poll()
    carry_on(robot)
    await plan.held_for(None)
    robot._set_phase(Phase.RETURNING)
    await plan.poll()
    robot.state_codes = (106, 119)
    robot._refresh_state()
    await plan.poll()
    pause_on_dock(robot)
    for _sighting in range(3):
        await plan.poll()
        assert _vacuum(plan) == "paused"
    leave_dock_pause(robot)
    await plan.poll()
    await plan.call("vacuum", "start")
    await plan.held_for(None)
    assert _vacuum(plan) == "cleaning"
    robot.finish_room()
    await plan.poll()
    robot.finish_room()
    robot.finish_session()
    robot.arrive_at_dock()

    expect_finished(
        await plan.outcome(), "completed", "all_rooms_verified", 2, "docked"
    )
    assert robot.received()[sent:] == [RESUME_PAYLOAD, RESUME_PAYLOAD]


async def test_a_stopped_robot_with_a_full_bag_can_be_sent_home(
    plan: PlanRun, robot: SimulatedRobot, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Stop ends the clean, and the full bag doesn't keep Dock from being sent."""
    monkeypatch.setattr(stop_return, "DOCK_SETTLE_POLL_SECONDS", 0.01)
    await plan.start()
    fill_bag(robot)
    await plan.held_for("paused")
    await plan.call("vacuum", "return_to_base")
    async with asyncio.timeout(10):
        while DOCK_PAYLOAD not in robot.received():
            await plan.poll()

    assert robot.received()[-2:] == [STOP_PAYLOAD, DOCK_PAYLOAD]
    assert robot.phase is Phase.RETURNING
