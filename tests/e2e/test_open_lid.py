"""A managed clean through an open lid."""

from __future__ import annotations

import asyncio
from datetime import timedelta

import pytest
from homeassistant.exceptions import ServiceValidationError
from homeassistant.util import dt as dt_util

from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.plan_timing import duration_profile_key

from .hermes_sim import DOCK_PAYLOAD, STOP_PAYLOAD, SimulatedRobot
from .plan_run import VACUUM, PlanRun, expect_finished, state_becomes
from .sim_lid import LID_OPEN, clean_edges, leave_recording, lose_task_flag, open_lid

ALERT = "sensor.simulated_matic_robot_alert"
PROBLEM = "binary_sensor.simulated_matic_problem"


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
    assert plan.hass.states.get(PROBLEM).state == "on"
    await plan.held_for("paused")
    with pytest.raises(ServiceValidationError) as refused:
        await plan.call("vacuum", "start")
    assert refused.value.translation_key == "lid_open_during_clean"

    clean_edges(robot)
    await state_becomes(plan.hass, VACUUM, "cleaning")
    await state_becomes(plan.hass, ALERT, "none")
    await plan.held_for(None)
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


async def test_the_time_the_lid_is_open_does_not_count_toward_smart_stop(
    plan: PlanRun, robot: SimulatedRobot, monkeypatch: pytest.MonkeyPatch
) -> None:
    await plan.call(
        DOMAIN,
        "save_plan",
        plan_id="evening",
        name="Evening",
        run_behavior="ordered",
        rooms=[
            {"room": room, "smart_stop": True, "smart_stop_threshold": 50}
            for room in ("Kitchen", "Study")
        ],
    )
    await plan.start_service("run_selected_plan", plan="evening")
    clean_edges(robot)
    await plan.poll()
    manager = plan.entry.runtime_data.cleaning_plans
    serial = robot.serial_number
    rotation = manager.repository.robot(serial)["rotations"]["evening"]
    record = rotation["rooms"][plan.room_id]
    key = duration_profile_key(record)
    assert key is not None
    # The room takes ten minutes.
    record["duration_profiles"] = {
        key: {"duration_history_seconds": [600] * 3, "duration_samples": 3}
    }

    open_lid(robot)
    await plan.held_for("paused")
    now = dt_util.utcnow
    monkeypatch.setattr(dt_util, "utcnow", lambda: now() + timedelta(hours=1))
    await plan.poll()
    clean_edges(robot)
    await plan.held_for(None)
    leave_recording(robot)
    await plan.poll()
    timing = manager.history.current_room_timing(serial)
    assert timing is not None
    assert timing["estimated_percent"] < 50

    sent = len(robot.received())
    await plan.hass.services.async_call(
        DOMAIN, "stop_intelligent_cleaning", {"entity_id": VACUUM}, blocking=True
    )
    async with asyncio.timeout(10):
        while DOCK_PAYLOAD not in robot.received()[sent:]:
            await plan.poll()
    assert robot.received()[sent:] == [STOP_PAYLOAD, DOCK_PAYLOAD]


async def test_a_robot_error_beside_an_open_lid_still_ends_the_run(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await plan.start()
    robot.state_codes = (101, 212)
    robot.set_errors(LID_OPEN, 326)
    expect_finished(await plan.outcome(), "failed", "robot_error", 0, "error")
