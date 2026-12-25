"""A managed clean through an open lid."""

from __future__ import annotations

import pytest
from homeassistant.exceptions import ServiceValidationError

from .hermes_sim import SimulatedRobot
from .plan_run import VACUUM, PlanRun, expect_finished, state_becomes
from .sim_lid import clean_edges, leave_recording, lose_task_flag, open_lid

ALERT = "sensor.simulated_matic_robot_alert"


async def _finish(plan: PlanRun, robot: SimulatedRobot) -> None:
    leave_recording(robot)
    await plan.poll()
    robot.finish_room()
    await plan.poll()
    robot.finish_room()
    robot.finish_session()
    await plan.poll()
    robot.arrive_at_dock()
    expect_finished(
        await plan.wait_for_finished(), "completed", "all_rooms_verified", 2, "docked"
    )


async def test_an_open_lid_shows_at_once_and_the_run_carries_on(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await plan.start()
    clean_edges(robot)
    await plan.poll()
    sent = robot.received()
    run_id = plan.run_id

    # Nothing asks the robot here: its own report is enough.
    open_lid(robot)
    await state_becomes(plan.hass, VACUUM, "paused")
    await state_becomes(plan.hass, ALERT, "lid_open")
    for _sighting in range(3):
        await plan.poll()
        assert plan.hass.states.get(VACUUM).state == "paused"
        assert plan.hass.states.get(ALERT).state == "lid_open"
        assert plan.held() is None
    with pytest.raises(ServiceValidationError) as refused:
        await plan.call("vacuum", "start")
    assert refused.value.translation_key == "lid_open_during_clean"

    clean_edges(robot)
    await state_becomes(plan.hass, VACUUM, "cleaning")
    await state_becomes(plan.hass, ALERT, "none")
    assert plan.finished == []
    assert plan.run_id == run_id
    assert robot.received() == sent
    await _finish(plan, robot)
    assert robot.received() == sent


async def test_an_open_lid_without_the_task_flag_does_not_end_the_run(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await plan.start()
    sent = robot.received()
    lose_task_flag(robot)
    for _sighting in range(3):
        await plan.poll()
        assert plan.finished == []
    await _finish(plan, robot)
    assert robot.received() == sent
