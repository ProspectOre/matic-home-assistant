"""A managed clean through the recharge a robot low on battery makes."""

from __future__ import annotations

import pytest
from homeassistant.core import HomeAssistant

from .hermes_sim import Phase, SimulatedRobot
from .plan_run import PlanRun, expect_finished


@pytest.mark.parametrize("drive_seen", [False, True])
async def test_a_recharge_holds_the_room_and_the_clean_carries_on(
    plan: PlanRun, robot: SimulatedRobot, drive_seen: bool
) -> None:
    await plan.start()
    if drive_seen:
        # The drive home alone looks like the end of the mission.
        robot._set_phase(Phase.RETURNING)
        await plan.poll()
        assert plan.held() is None
    robot.low_charge_recharge()
    await plan.held_for("low_charge")
    robot.recharged()
    await plan.held_for(None)
    robot.finish_room()
    await plan.poll()
    robot.finish_room()
    robot.finish_session()
    await plan.poll()
    robot.arrive_at_dock()

    finished = await plan.outcome()
    expect_finished(finished, "completed", "all_rooms_verified", 2, "docked")
    assert len(plan.coverage_commands()) == 1


@pytest.mark.parametrize("restart", [False, True])
async def test_a_clean_that_ends_low_on_charge_keeps_its_credit(
    plan: PlanRun, robot: SimulatedRobot, hass: HomeAssistant, restart: bool
) -> None:
    """A robot can keep an ended task's identity for a while after it docks."""
    await plan.start()
    robot.finish_room()
    await plan.poll()
    robot.finish_room()
    robot.low_charge_recharge()
    await plan.held_for("low_charge")
    if restart:
        assert await hass.config_entries.async_reload(plan.entry.entry_id)
        await plan.wait_for_recovery()
        await plan.held_for("low_charge")
    robot.finish_session()
    robot.arrive_at_dock()

    finished = await plan.wait_for_finished()
    expect_finished(
        finished, "completed", "all_rooms_verified", 2, "docked", "charging"
    )
    assert len(plan.coverage_commands()) == 1


@pytest.mark.parametrize("rooms", [("Kitchen",), ("Kitchen", "Study")])
async def test_a_stop_while_charging_earns_no_credit(
    plan: PlanRun, robot: SimulatedRobot, rooms: tuple[str, ...]
) -> None:
    """The robot can list a stopped room as completed."""
    await plan.start(*rooms)
    for _room in rooms:
        robot.finish_room()
        await plan.poll()
    robot.low_charge_recharge()
    await plan.held_for("low_charge")
    assert robot.session is not None
    robot.session.stopped = True
    robot._end_session(completed=True)
    robot.arrive_at_dock()

    finished = await plan.outcome()
    expect_finished(
        finished,
        "unverified",
        "native_task_ended",
        0,
        "docked",
        "charging",
        rooms=len(rooms),
    )
    assert len(plan.coverage_commands()) == 1
    history = plan.entry.runtime_data.cleaning_plans.history
    for _wait in range(5):
        await plan.poll()
    credited = history.snapshot(robot.serial_number)["last_completed_by_room"]
    assert all(room["runs"] == 0 for room in credited.values())
