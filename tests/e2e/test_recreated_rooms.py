"""Rooms the Matic app re-created: plans and Areas follow without a Repair."""

from __future__ import annotations

import asyncio
from copy import deepcopy
from typing import Any
from uuid import UUID

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.helpers import area_registry as ar
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import issue_registry as ir

from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.room_identity import room_cadence_identity

from .hermes_sim import SimulatedRobot
from .plan_run import PlanRun
from .sim_mission import SimFloor, SimRoom, three_room_floor


@pytest.fixture
def floor(hass: HomeAssistant) -> SimFloor:
    """Create the Areas first, so setup maps each room to its own."""
    for name in ("Kitchen", "Study", "Hall"):
        ar.async_get(hass).async_create(name)
    return three_room_floor()


def _renumbered(room: SimRoom, digit: str) -> SimRoom:
    new_id = UUID(f"{digit * 8}-{digit * 4}-4{digit * 3}-8{digit * 3}-{digit * 12}")
    return SimRoom(new_id, room.name, room.outline)


async def _show(
    hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot, floor: SimFloor
) -> dict[str, str]:
    """Put a map on the robot and return its room IDs by name once it is read."""
    session = plan.entry.runtime_data.session
    before = session.floor.value
    robot.set_floor(floor)
    await session.heartbeat.async_request_floor_plan_refresh(floor.mission_id)
    async with asyncio.timeout(20):
        while session.floor.value is before:
            await plan.poll()
    for _ in range(3):
        await hass.async_block_till_done(wait_background_tasks=False)
        await plan.poll()
    return {room.name: room.id for room in session.floor.value.rooms}


async def test_plans_and_areas_follow_recreated_rooms(
    hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot, floor: SimFloor
) -> None:
    runtime = plan.entry.runtime_data
    async with asyncio.timeout(20):
        while runtime.session.floor.value is None:
            await plan.poll()
    study_policy = {"coverage_every_n": 3, "periodic_coverage_setting": "heavy_duty"}
    await plan.call(
        DOMAIN,
        "save_plan",
        plan_id="weekly",
        name="Weekly",
        rooms=[
            {"room": "Kitchen"},
            {"room": "Study", "cadence": study_policy},
            {"room": "Hall"},
        ],
    )
    serial = runtime.session.info.serial_number
    vacuum = er.async_entries_for_config_entry(er.async_get(hass), plan.entry.entry_id)
    entity_id = next(entry.entity_id for entry in vacuum if entry.domain == "vacuum")

    def areas() -> dict[str, list[str]]:
        entry = er.async_get(hass).async_get(entity_id)
        assert entry is not None
        return entry.options["vacuum"]["area_mapping"]

    def plan_rooms() -> list[str]:
        saved = runtime.cleaning_plans.catalog.plan(serial, "weekly")
        return [room["room_id"] for room in saved["rooms"]]

    def repairs() -> set[str]:
        wanted = {"segments_changed", "plan_room_relink", "plan_room_missing"}
        return {
            str(issue.translation_key)
            for issue in ir.async_get(hass).issues.values()
            if issue.active and issue.translation_key in wanted
        }

    kitchen, study, hall = plan_rooms()
    assert areas() == {"kitchen": [kitchen], "study": [study], "hall": [hall]}

    # The study comes back under a new ID; the hall is gone.
    sim_kitchen, sim_study, sim_hall = floor.rooms
    new_study = _renumbered(sim_study, "4")
    edited = SimFloor(floor.mission_id, floor.partition_id, (sim_kitchen, new_study))
    rooms = await _show(hass, plan, robot, edited)
    assert rooms["Study"] != study
    assert plan_rooms() == [kitchen, rooms["Study"], hall]
    moved = runtime.cleaning_plans.catalog.plan(serial, "weekly")["rooms"][1]
    assert moved["cadence"]["coverage_every_n"] == 3
    assert areas()["study"] == [rooms["Study"]]
    # Only the hall needs the user, for the plan and for its Area.
    assert repairs() == {"segments_changed", "plan_room_missing"}

    # An unload takes both Repairs back; the next load asks again.
    assert await hass.config_entries.async_unload(plan.entry.entry_id)
    assert repairs() == set()
    assert await hass.config_entries.async_setup(plan.entry.entry_id)
    runtime = plan.entry.runtime_data
    async with asyncio.timeout(20):
        while runtime.session.floor.value is None:
            await plan.poll()
    await hass.async_block_till_done(wait_background_tasks=False)
    assert repairs() == {"segments_changed", "plan_room_missing"}

    # Both Repairs clear by themselves once the app has a hall again.
    restored = SimFloor(
        floor.mission_id,
        floor.partition_id,
        (sim_kitchen, new_study, _renumbered(sim_hall, "5")),
    )
    rooms = await _show(hass, plan, robot, restored)
    assert plan_rooms() == [kitchen, rooms["Study"], rooms["Hall"]]
    assert areas() == {
        "kitchen": [kitchen],
        "study": [rooms["Study"]],
        "hall": [rooms["Hall"]],
    }
    assert repairs() == set()


async def test_plans_follow_with_the_vacuum_entity_disabled(
    hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot, floor: SimFloor
) -> None:
    """The entity keeps the Areas; the plans do not depend on it."""
    runtime = plan.entry.runtime_data
    async with asyncio.timeout(20):
        while runtime.session.floor.value is None:
            await plan.poll()
    await plan.call(
        DOMAIN, "save_plan", plan_id="daily", name="Daily", rooms=[{"room": "Study"}]
    )
    registry = er.async_get(hass)
    entity_id = next(
        entry.entity_id
        for entry in er.async_entries_for_config_entry(registry, plan.entry.entry_id)
        if entry.domain == "vacuum"
    )
    assert await hass.config_entries.async_unload(plan.entry.entry_id)
    registry.async_update_entity(entity_id, disabled_by=er.RegistryEntryDisabler.USER)
    assert await hass.config_entries.async_setup(plan.entry.entry_id)
    runtime = plan.entry.runtime_data
    async with asyncio.timeout(20):
        while runtime.session.floor.value is None:
            await plan.poll()

    sim_kitchen, sim_study, sim_hall = floor.rooms
    edited = SimFloor(
        floor.mission_id,
        floor.partition_id,
        (sim_kitchen, _renumbered(sim_study, "4"), sim_hall),
    )
    rooms = await _show(hass, plan, robot, edited)

    serial = runtime.session.info.serial_number
    saved = runtime.cleaning_plans.catalog.plan(serial, "daily")
    assert [room["room_id"] for room in saved["rooms"]] == [rooms["Study"]]


async def test_room_sensors_keep_their_entity_and_history(
    hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot, floor: SimFloor
) -> None:
    """Enabled sensors follow a re-created room, live and at the next start."""
    registry = er.async_get(hass)

    async def reload() -> None:
        assert await hass.config_entries.async_reload(plan.entry.entry_id)
        async with asyncio.timeout(20):
            while plan.entry.runtime_data.session.floor.value is None:
                await plan.poll()
        await hass.async_block_till_done(wait_background_tasks=False)

    async with asyncio.timeout(20):
        while plan.entry.runtime_data.session.floor.value is None:
            await plan.poll()
    serial = plan.entry.runtime_data.session.info.serial_number
    study = next(
        room
        for room in plan.entry.runtime_data.session.floor.value.rooms
        if room.name == "Study"
    )

    def sensor(room_id: str, suffix: str = "last_cleaned") -> str | None:
        return registry.async_get_entity_id(
            "sensor", DOMAIN, f"{serial}_room_{room_id}_{suffix}"
        )

    entity_id = sensor(study.id)
    assert entity_id is not None
    registry.async_update_entity(entity_id, disabled_by=None)
    await reload()
    last_cleaned = hass.states.get(entity_id).state
    assert last_cleaned not in ("unknown", "unavailable")

    # Live: the loaded sensor reads the new room, and gets no disabled twin.
    kitchen, sim_study, hall = floor.rooms
    first = SimFloor(
        floor.mission_id,
        floor.partition_id,
        (kitchen, _renumbered(sim_study, "4"), hall),
    )
    rooms = await _show(hass, plan, robot, first)
    assert sensor(rooms["Study"]) == entity_id
    assert sensor(study.id) is None
    assert hass.states.get(entity_id).state == last_cleaned
    # Its siblings, still disabled, follow too.
    assert sensor(rooms["Study"], "wifi_signal") is not None

    # The new ID can come first on a map too incomplete to show the move.
    unclear = SimRoom(hall.id, hall.name, hall.outline[:2])
    study_again = _renumbered(sim_study, "5")
    for last_room in (unclear, hall):
        edited = SimFloor(
            floor.mission_id, floor.partition_id, (kitchen, study_again, last_room)
        )
        rooms = await _show(hass, plan, robot, edited)
        assert sensor(rooms["Study"]) is not None
    assert sensor(rooms["Study"]) == entity_id
    assert hass.states.get(entity_id).state == last_cleaned

    # A release that did not follow left the sensor behind a disabled twin.
    registry.async_update_entity(
        entity_id, new_unique_id=f"{serial}_room_{study.id}_last_cleaned"
    )
    twin = registry.async_get_or_create(
        "sensor",
        DOMAIN,
        f"{serial}_room_{rooms['Study']}_last_cleaned",
        config_entry=plan.entry,
        disabled_by=er.RegistryEntryDisabler.INTEGRATION,
    ).entity_id
    await reload()
    assert sensor(rooms["Study"]) == entity_id
    assert registry.async_get(twin) is None
    assert hass.states.get(entity_id).state != "unavailable"

    # A twin the user enabled is theirs to keep.
    registry.async_update_entity(
        entity_id, new_unique_id=f"{serial}_room_{study.id}_last_cleaned"
    )
    kept = registry.async_get_or_create(
        "sensor",
        DOMAIN,
        f"{serial}_room_{rooms['Study']}_last_cleaned",
        config_entry=plan.entry,
    ).entity_id
    registry.async_update_entity(kept, disabled_by=None)
    await reload()
    assert sensor(rooms["Study"]) == kept
    assert sensor(study.id) == entity_id

    # The next ID goes to that one, not to the sensor left behind.
    edited = SimFloor(
        floor.mission_id,
        floor.partition_id,
        (kitchen, _renumbered(sim_study, "7"), hall),
    )
    rooms = await _show(hass, plan, robot, edited)
    assert sensor(rooms["Study"]) == kept
    assert hass.states.get(kept).state != "unavailable"

    # One the user turned off before the move was known stays off.
    held = rooms["Study"]
    study_third = _renumbered(sim_study, "6")
    for last_room in (unclear, hall):
        edited = SimFloor(
            floor.mission_id, floor.partition_id, (kitchen, study_third, last_room)
        )
        rooms = await _show(hass, plan, robot, edited)
        off = sensor(rooms["Study"])
        assert off is not None
        registry.async_update_entity(off, disabled_by=er.RegistryEntryDisabler.USER)
    assert off != kept
    assert sensor(held) == kept
    assert hass.states.get(kept).state == "unavailable"


async def test_a_recreated_room_keeps_its_clean_history(
    hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot, floor: SimFloor
) -> None:
    """Its last clean, plan records and daily limit follow the new ID."""
    entry = plan.entry
    registry = er.async_get(hass)
    async with asyncio.timeout(20):
        while entry.runtime_data.session.floor.value is None:
            await plan.poll()
    serial = entry.runtime_data.session.info.serial_number
    rooms = {
        room.name: room.id for room in entry.runtime_data.session.floor.value.rooms
    }
    old = rooms["Study"]
    entity_ids = []
    for suffix in ("last_cleaned", "clean_duration"):
        entity_id = registry.async_get_entity_id(
            "sensor", DOMAIN, f"{serial}_room_{old}_{suffix}"
        )
        assert entity_id is not None
        registry.async_update_entity(entity_id, disabled_by=None)
        entity_ids.append(entity_id)

    async def reload() -> None:
        assert await hass.config_entries.async_reload(entry.entry_id)
        async with asyncio.timeout(20):
            while entry.runtime_data.session.floor.value is None:
                await plan.poll()
        for _ in range(3):
            await hass.async_block_till_done(wait_background_tasks=False)
            await plan.poll()

    def shown() -> list[str]:
        return [hass.states.get(entity_id).state for entity_id in entity_ids]

    def identity(room_id: str) -> str:
        return room_cadence_identity(entry.runtime_data.session.floor.value, room_id)

    def daily_limit(room_id: str) -> dict[str, Any]:
        return entry.runtime_data.cleaning_plans.cadence.daily_limit_state(
            serial, room_id, identity(room_id)
        )

    def stored() -> tuple[dict[str, Any], dict[str, Any]]:
        robot_data = entry.runtime_data.cleaning_plans.repository.robot(serial)
        (rotation,) = robot_data["rotations"].values()
        return deepcopy((robot_data["rooms"], rotation["rooms"]))

    await reload()
    await plan.start()
    robot.finish_room()
    await plan.poll()
    robot.finish_room()
    robot.finish_session()
    await plan.poll()
    robot.arrive_at_dock()
    await plan.outcome()
    await plan.wait_for_docked()
    limit = await entry.runtime_data.cleaning_plans.cadence.async_set_daily_limit(
        serial,
        old,
        room_identity=identity(old),
        limit=1,
        require_current=lambda: True,
    )
    # Whether that clean was today is not this test's to say near midnight.
    assert limit["limit"] == 1
    before = shown()
    assert before[1] == "10.0"
    room_history, plan_history = stored()
    study, study_in_plan = room_history[old], plan_history[old]
    kitchen = room_history[rooms["Kitchen"]]

    sim_kitchen, sim_study, sim_hall = floor.rooms
    edited = SimFloor(
        floor.mission_id,
        floor.partition_id,
        (sim_kitchen, _renumbered(sim_study, "4"), sim_hall),
    )
    new = (await _show(hass, plan, robot, edited))["Study"]

    assert new != old
    assert daily_limit(new) == limit
    room_history, plan_history = stored()
    assert room_history[new]["last_completed"] == study["last_completed"]
    assert room_history[new]["completed_runs"] == 1
    assert room_history[old] == {"name": "Study"}
    assert room_history[rooms["Kitchen"]] == kitchen
    assert old not in plan_history
    assert plan_history[new] == {**study_in_plan, "room_id": new}
    assert shown() == before
    await reload()
    assert shown() == before
