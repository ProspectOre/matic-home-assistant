"""Skip, clean next and clean again for custom areas in a running plan.

Each custom area runs as a native mission of its own, so these change the
plan run's waiting legs and send the robot nothing.
"""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import ServiceValidationError

from custom_components.matic_robot.area_binding import binding_for_area
from custom_components.matic_robot.area_binding_formats import AREA_SCHEMA_VERSION
from custom_components.matic_robot.const import DOMAIN

from .hermes_sim import SimulatedRobot
from .plan_run import PlanRun, expect_finished

RUG = ("area-rug", "Rug", {"x": 1.0, "y": 0.75, "radius": 0.25})
MAT = ("area-mat", "Mat", {"x": 3.0, "y": 0.75, "radius": 0.25})


async def _save_areas(plan: PlanRun) -> None:
    session = plan.entry.runtime_data.session
    async with asyncio.timeout(20):
        while session.floor.value is None:
            await plan.poll()
    floor_plan = session.floor.value
    for area_id, name, circle in (RUG, MAT):
        await plan.entry.runtime_data.cleaning_plans.catalog.async_save_area(
            session.info.serial_number,
            area_id,
            {
                "schema_version": AREA_SCHEMA_VERSION,
                "name": name,
                "circles": [circle],
                "cleaning_mode": "vacuum",
                "coverage_setting": "standard",
                "map_binding": binding_for_area(floor_plan, [circle]),
            },
        )


async def _refused(plan: PlanRun, service: str, target: str) -> str | None:
    with pytest.raises(ServiceValidationError) as raised:
        await plan.call(DOMAIN, service, room=target)
    return raised.value.translation_key


async def _finish_leg(
    plan: PlanRun, robot: SimulatedRobot, events: list[tuple[str, Any]], done: int
) -> None:
    """End the leg the robot is on, then wait for the run to record it."""
    robot.finish_room()
    await plan.poll()
    robot.finish_session()
    await plan.poll()
    robot.arrive_at_dock()
    async with asyncio.timeout(30):
        while (
            sum(name in {"room_completed", "area_finished"} for name, _ in events)
            < done
        ):
            await plan.poll()


async def _wait_for_leg(plan: PlanRun, robot: SimulatedRobot, legs: int) -> None:
    async with asyncio.timeout(30):
        while not (
            len(plan.coverage_commands()) >= legs
            and robot.session is not None
            and robot.session.current_visit is not None
        ):
            await plan.poll()


async def test_change_waiting_areas_of_a_plan_run(
    plan: PlanRun, robot: SimulatedRobot, hass: HomeAssistant
) -> None:
    await _save_areas(plan)
    await plan.call(
        DOMAIN,
        "save_plan",
        plan_id="mixed",
        name="Kitchen, Rug, Study, Mat",
        run_behavior="ordered",
        rooms=[
            {"room": "Kitchen", "cleaning_mode": "vacuum"},
            {"area": "Rug"},
            {"room": "Study", "cleaning_mode": "vacuum"},
            {"area": "Mat"},
        ],
    )
    events: list[tuple[str, Any]] = []
    for name in (
        "queue_changed",
        "room_completed",
        "area_started",
        "area_finished",
        "area_skipped",
    ):
        hass.bus.async_listen(
            f"{DOMAIN}_{name}",
            callback(lambda event, name=name: events.append((name, dict(event.data)))),
        )

    await plan.start_service("run_selected_plan", plan="mixed")
    await plan.call(DOMAIN, "clean_room_next", room="Mat")
    await plan.call(DOMAIN, "skip_room", room="Rug")
    assert await _refused(plan, "clean_room_again", "Mat") == (
        "queue_area_already_queued"
    )
    # The robot's own queue was never changed: one start, Kitchen's.
    assert len(plan.coverage_commands()) == 1

    await _finish_leg(plan, robot, events, 1)
    await _wait_for_leg(plan, robot, 2)
    assert robot.session is not None and robot.session.current_visit is not None
    assert robot.session.current_visit.custom_area
    assert await _refused(plan, "clean_room_next", "Mat") == "queue_area_running"

    await _finish_leg(plan, robot, events, 2)
    await _wait_for_leg(plan, robot, 3)
    await plan.call(DOMAIN, "clean_room_again", room="Mat")

    await _finish_leg(plan, robot, events, 3)
    await _wait_for_leg(plan, robot, 4)
    await _finish_leg(plan, robot, events, 4)
    finished = await plan.outcome()

    expect_finished(finished, "completed", "all_rooms_verified", 2, "docked")
    assert len(plan.coverage_commands()) == 4
    run_id = finished["run_id"]
    assert [
        (name, data.get("action"), data.get("room") or data.get("area"))
        for name, data in events
        if name != "area_started"
    ] == [
        ("queue_changed", "clean_next", "Mat"),
        ("area_skipped", None, "Rug"),
        ("queue_changed", "skip", "Rug"),
        ("room_completed", None, "Kitchen"),
        ("area_finished", None, "Mat"),
        ("queue_changed", "clean_again", "Mat"),
        ("room_completed", None, "Study"),
        ("area_finished", None, "Mat"),
    ]
    changed = [data for name, data in events if name == "queue_changed"]
    assert {(data["area_id"], data["run_id"]) for data in changed} == {
        ("area-mat", run_id),
        ("area-rug", run_id),
    }
    skipped = next(data for name, data in events if name == "area_skipped")
    assert skipped == {
        "entity_id": "vacuum.simulated_matic",
        "plan_id": "mixed",
        "run_id": run_id,
        "area_id": "area-rug",
        "area": "Rug",
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
        "provenance": "external_unknown",
        "reason_code": "owner_skipped",
    }

    manager = plan.entry.runtime_data.cleaning_plans
    serial = plan.entry.runtime_data.session.info.serial_number
    (entry,) = manager.history.run_history(serial)
    assert entry["areas"] == [
        {"name": "Mat", "result": "completed"},
        {"name": "Rug", "result": "skipped"},
    ]
    # The skipped area keeps its turn: it has no record from this run.
    robot_record = manager.repository.robot(serial)
    assert "area-rug" not in robot_record["rotations"]["mixed"]["areas"]
    assert "area-rug" not in robot_record["area_history"]


async def test_a_skipped_later_room_stays_skipped_after_a_restart(
    plan: PlanRun, robot: SimulatedRobot, hass: HomeAssistant
) -> None:
    await _save_areas(plan)
    await plan.call(
        DOMAIN,
        "save_plan",
        plan_id="mixed",
        name="Kitchen, Rug, Study",
        run_behavior="ordered",
        rooms=[
            {"room": "Kitchen", "cleaning_mode": "vacuum"},
            {"area": "Rug"},
            {"room": "Study", "cleaning_mode": "vacuum"},
        ],
    )
    events: list[tuple[str, Any]] = []
    for name in ("room_completed", "room_skipped", "area_finished"):
        hass.bus.async_listen(
            f"{DOMAIN}_{name}",
            callback(lambda event, name=name: events.append((name, dict(event.data)))),
        )
    await plan.start_service("run_selected_plan", plan="mixed")
    # Study waits in the run's last part, so the robot's queue isn't touched.
    await plan.call(DOMAIN, "skip_room", room="Study")
    assert len(plan.coverage_commands()) == 1

    # Reloading an enabled entry preserves the run, as a restart does.
    assert await hass.config_entries.async_reload(plan.entry.entry_id)
    await plan.wait_for_recovery()
    await _finish_leg(plan, robot, events, 1)
    await _wait_for_leg(plan, robot, 2)
    await _finish_leg(plan, robot, events, 2)
    finished = await plan.wait_for_finished()

    expect_finished(finished, "completed", "all_rooms_settled", 1, "docked")
    assert len(plan.coverage_commands()) == 2
    assert [(name, data.get("room") or data.get("area")) for name, data in events] == [
        ("room_skipped", "Study"),
        ("room_completed", "Kitchen"),
        ("area_finished", "Rug"),
    ]
    manager = plan.entry.runtime_data.cleaning_plans
    serial = plan.entry.runtime_data.session.info.serial_number
    (entry,) = manager.history.run_history(serial)
    assert entry["rooms"] == [
        {"name": "Kitchen", "result": "completed"},
        {"name": "Study", "result": "skipped"},
    ]
