"""A clean that ends before the run has noticed that it resumed."""

from __future__ import annotations

import asyncio

import pytest

from custom_components.matic_robot import managed_observation

from .hermes_sim import Phase, RunningSimulator, SimulatedRobot
from .plan_run import PlanRun, expect_finished

UNPROVEN = ("unverified", "native_task_ended", 0, "docked")


@pytest.mark.parametrize("seen", [False, True])
@pytest.mark.parametrize("rooms", [("Kitchen",), ("Kitchen", "Study")])
async def test_a_clean_that_finishes_right_after_resuming_keeps_its_credit(
    plan: PlanRun, robot: SimulatedRobot, rooms: tuple[str, ...], seen: bool
) -> None:
    await plan.start(*rooms)
    robot._set_phase(Phase.PAUSED)
    await plan.held_for("paused")

    robot._set_phase(Phase.CLEANING)
    if seen:
        await plan.poll()
    for _room in rooms:
        robot.finish_room()
    robot.finish_session()
    robot.arrive_at_dock()

    expect_finished(
        await plan.outcome(),
        "completed",
        "all_rooms_verified",
        len(rooms),
        "docked",
        rooms=len(rooms),
    )
    assert len(plan.coverage_commands()) == 1


async def test_a_clean_stopped_while_paused_earns_no_credit(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    """The robot can list the rooms of a stopped clean as completed."""
    await plan.start()
    robot._set_phase(Phase.PAUSED)
    await plan.held_for("paused")

    robot.finish_room()
    robot.finish_room()
    assert robot.session is not None
    robot.session.stopped = True
    robot._end_session(completed=True)
    robot.arrive_at_dock()

    expect_finished(await plan.outcome(), *UNPROVEN)
    assert len(plan.coverage_commands()) == 1


async def test_a_clean_dropped_while_paused_earns_no_credit(
    plan: PlanRun, robot: SimulatedRobot, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A clean the robot gives up records no reason, even for a listed room."""
    monkeypatch.setattr(managed_observation, "SESSION_HISTORY_TIMEOUT_SECONDS", 0.5)
    await plan.start()
    robot.finish_room()
    robot._set_phase(Phase.PAUSED)
    await plan.held_for("paused")

    robot._end_session(completed=True)
    robot.arrive_at_dock()

    expect_finished(await plan.outcome(), *UNPROVEN)
    assert len(plan.coverage_commands()) == 1


async def test_a_clean_that_finished_out_of_reach_keeps_its_credit(
    plan: PlanRun, robot: SimulatedRobot, simulator: RunningSimulator
) -> None:
    """The robot goes offline during a pause and is home when it is back."""
    await plan.start()
    robot._set_phase(Phase.PAUSED)
    await plan.held_for("paused")
    simulator.link.cut()

    robot._set_phase(Phase.CLEANING)
    robot.finish_room()
    robot.finish_room()
    robot.finish_session()
    robot.arrive_at_dock()
    await asyncio.sleep(1)
    simulator.link.restore()

    expect_finished(
        await plan.outcome(), "completed", "all_rooms_verified", 2, "docked"
    )
    assert len(plan.coverage_commands()) == 1
