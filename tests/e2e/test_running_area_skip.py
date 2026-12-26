"""Skipping the custom area a plan run is cleaning.

The run saves the skip, stops the area's own mission and goes on with its
next leg, without docking in between. These check the simulator only.
"""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import ServiceValidationError

from custom_components.matic_robot.const import DOMAIN

from .hermes_sim import DOCK_PAYLOAD, STOP_PAYLOAD, Phase, SimulatedRobot
from .plan_run import PlanRun, expect_finished
from .test_area_queue_changes import _finish_leg, _save_areas, _wait_for_leg

EVENTS = (
    "queue_changed",
    "room_completed",
    "area_started",
    "area_finished",
    "area_failed",
    "area_skipped",
)


async def _start(plan: PlanRun, hass: HomeAssistant, *steps: dict[str, str]):
    await _save_areas(plan)
    await plan.call(
        DOMAIN,
        "save_plan",
        plan_id="mixed",
        name="Mixed",
        run_behavior="ordered",
        rooms=list(steps),
    )
    events: list[tuple[str, Any]] = []
    for name in EVENTS:
        hass.bus.async_listen(
            f"{DOMAIN}_{name}",
            callback(lambda event, name=name: events.append((name, dict(event.data)))),
        )
    await plan.start_service("run_selected_plan", plan="mixed")
    return events


KITCHEN_RUG_STUDY = (
    {"room": "Kitchen", "cleaning_mode": "vacuum"},
    {"area": "Rug"},
    {"room": "Study", "cleaning_mode": "vacuum"},
)


async def _on_rug(plan: PlanRun, robot: SimulatedRobot, events: list[Any]) -> None:
    """Finish Kitchen and wait until the run owns the Rug's mission."""
    await _finish_leg(plan, robot, events, 1)
    await _wait_for_leg(plan, robot, 2)
    await plan.wait_for_area_accepted("area-rug")


async def _wait_for_stop(plan: PlanRun, robot: SimulatedRobot, count: int) -> None:
    async with asyncio.timeout(30):
        while robot.received().count(STOP_PAYLOAD) < count:
            await plan.poll()


def _results(events: list[tuple[str, Any]]) -> list[tuple[str, object]]:
    return [
        (name, data.get("action"), data.get("room") or data.get("area"))
        for name, data in events
        if name != "area_started"
    ]


async def _finish_study(
    plan: PlanRun, robot: SimulatedRobot, events: list[Any]
) -> dict[str, Any]:
    await _wait_for_leg(plan, robot, 3)
    # Receipt of the command can precede confirmation of the room, especially
    # after a restart. Let the plan observe Study before the simulator ends it.
    history = plan.entry.runtime_data.cleaning_plans.history
    async with asyncio.timeout(10):
        while True:
            timing = history.current_room_timing(robot.serial_number)
            if timing and timing["room"] == "Study" and timing["status"] == "running":
                break
            await plan.poll()
    await _finish_leg(plan, robot, events, 2)
    return await plan.outcome()


def _expect_rug_skipped(plan: PlanRun, finished: dict[str, Any]) -> None:
    expect_finished(finished, "completed", "all_rooms_verified", 2, "docked")
    manager = plan.entry.runtime_data.cleaning_plans
    serial = plan.entry.runtime_data.session.info.serial_number
    (entry,) = manager.history.run_history(serial)
    assert entry["rooms"] == [
        {"name": "Kitchen", "result": "completed"},
        {"name": "Study", "result": "completed"},
    ]
    assert entry["areas"] == [{"name": "Rug", "result": "skipped"}]
    # No credit: the area keeps its turn in the rotation.
    record = manager.repository.robot(serial)["rotations"]["mixed"]["areas"]
    assert record["area-rug"]["last_result"] == "interrupted"
    assert "last_completed_run_id" not in record["area-rug"]
    # The skip's STOP is not the owner's Stop: no stop fence is left.
    assert not manager.control.stop_pending(serial)


async def test_skipping_the_running_area_stops_it_and_runs_the_next_leg(
    plan: PlanRun, robot: SimulatedRobot, hass: HomeAssistant
) -> None:
    events = await _start(plan, hass, *KITCHEN_RUG_STUDY)
    await _on_rug(plan, robot, events)
    assert robot.session is not None and robot.session.current_visit is not None
    assert robot.session.current_visit.custom_area

    await plan.call(DOMAIN, "skip_room", room="Rug")
    await _wait_for_stop(plan, robot, 1)
    finished = await _finish_study(plan, robot, events)

    _expect_rug_skipped(plan, finished)
    run_id = finished["run_id"]
    assert _results(events) == [
        ("room_completed", None, "Kitchen"),
        ("area_skipped", None, "Rug"),
        ("queue_changed", "skip", "Rug"),
        ("room_completed", None, "Study"),
    ]
    changed = next(data for name, data in events if name == "queue_changed")
    assert (changed["area_id"], changed["run_id"]) == ("area-rug", run_id)
    # The robot was told: Kitchen, Rug, STOP, Study; it never docked between.
    commands = [
        payload
        for payload in robot.received()
        if payload in {STOP_PAYLOAD, DOCK_PAYLOAD}
        or payload in plan.coverage_commands()
    ]
    assert len(commands) == 4
    assert commands[2] == STOP_PAYLOAD
    assert DOCK_PAYLOAD not in robot.received()


async def test_skipping_the_only_area_left_is_refused(
    plan: PlanRun, robot: SimulatedRobot, hass: HomeAssistant
) -> None:
    events = await _start(
        plan, hass, {"room": "Kitchen", "cleaning_mode": "vacuum"}, {"area": "Rug"}
    )
    await _on_rug(plan, robot, events)

    with pytest.raises(ServiceValidationError) as refused:
        await plan.call(DOMAIN, "skip_room", room="Rug")
    assert refused.value.translation_key == "queue_last_area"
    assert STOP_PAYLOAD not in robot.received()
    await _finish_leg(plan, robot, events, 2)
    expect_finished(
        await plan.outcome(), "completed", "all_rooms_verified", 1, "docked", rooms=1
    )


async def test_a_restart_before_the_skipped_area_stops_sends_stop_again(
    plan: PlanRun, robot: SimulatedRobot, hass: HomeAssistant
) -> None:
    events = await _start(plan, hass, *KITCHEN_RUG_STUDY)
    await _on_rug(plan, robot, events)
    # The robot takes STOP late, so the area still runs through the restart.
    robot.hold_commands()
    await plan.call(DOMAIN, "skip_room", room="Rug")
    await _wait_for_stop(plan, robot, 1)
    assert robot.phase is Phase.CLEANING

    assert await hass.config_entries.async_reload(plan.entry.entry_id)
    await plan.wait_for_recovery()
    # The resumed leg stops the area it finds skipped.
    await _wait_for_stop(plan, robot, 2)
    robot.release_commands()
    finished = await _finish_study(plan, robot, events)

    _expect_rug_skipped(plan, finished)
    assert [name for name, *_ in _results(events)] == [
        "room_completed",
        "area_skipped",
        "queue_changed",
        "room_completed",
    ]


async def test_a_restart_after_the_skipped_area_stopped_goes_on(
    plan: PlanRun, robot: SimulatedRobot, hass: HomeAssistant
) -> None:
    events = await _start(plan, hass, *KITCHEN_RUG_STUDY)
    await _on_rug(plan, robot, events)
    # The stopped area's record lands late, so the run waits for it on the Rug.
    robot.hold_history()
    await plan.call(DOMAIN, "skip_room", room="Rug")
    await _wait_for_stop(plan, robot, 1)
    assert robot.phase is Phase.STOPPED

    assert await hass.config_entries.async_reload(plan.entry.entry_id)
    # Recovery reads the area's own record before it goes on.
    robot.release_history()
    await plan.wait_for_recovery()
    finished = await _finish_study(plan, robot, events)

    _expect_rug_skipped(plan, finished)
    assert robot.received().count(STOP_PAYLOAD) == 1
    assert DOCK_PAYLOAD not in robot.received()
