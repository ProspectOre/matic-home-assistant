"""Map a floor, add a room, let the robot find itself and label rooms anew."""

from __future__ import annotations

import asyncio
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest
import voluptuous as vol
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)
from pytest_homeassistant.common import MockConfigEntry, MockUser

from custom_components.matic_robot.client import send_once
from custom_components.matic_robot.client.mapping import RobotMapping
from custom_components.matic_robot.client.mission import MissionGround
from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.slam_view_data import map_session_key

from . import sim_mapping
from .hermes_sim import Phase, SimulatedRobot
from .plan_run import poll
from .sim_mapping import stand_on
from .sim_mission import SimFloor

pytestmark = pytest.mark.usefixtures("frontend", "fast_empty_reads", "quick_readback")

VACUUM = "vacuum.simulated_matic"
EXPLORE = bytes.fromhex("7a0a0a082a060a021a001002")
FIND_ITSELF = bytes.fromhex("7a0e0a0c2a0a0a02220010031a020a00")


@pytest.fixture
def quick_readback(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(send_once, "READBACK_TIMEOUT_SECONDS", 1.5)
    monkeypatch.setattr(send_once, "READBACK_INTERVAL_SECONDS", 0.05)


@pytest.fixture(autouse=True)
def readable_zones(robot: SimulatedRobot) -> None:
    """Serve the robot's zones, which a spot is checked against."""
    robot.set_collection("zones", [])


async def _act(hass: HomeAssistant, action: str, **data: Any) -> None:
    await hass.services.async_call(
        DOMAIN, action, {"entity_id": VACUUM, **data}, blocking=True
    )


async def _shows(
    hass: HomeAssistant,
    entry: MockConfigEntry,
    robot: SimulatedRobot,
    stage: str | None,
) -> None:
    """Wait until the robot's vacuum shows this stage."""
    async with asyncio.timeout(5):
        while (state := hass.states.get(VACUUM)) is None or (
            state.attributes.get("mapping", "missing") != stage
        ):
            await poll(hass, entry, robot)
            await asyncio.sleep(0.02)


def _key(floor: SimFloor) -> bytes:
    return b"\x15" + floor.mission_id.to_bytes(4, "little")


def _sent(robot: SimulatedRobot) -> list[bytes]:
    """Return every command that maps, drives or labels."""
    return [
        payload
        for channel in ("floor_command", "user_command", "build_regions")
        for payload in robot.received(channel)
    ]


async def test_mapping_a_new_floor(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    floor: SimFloor,
) -> None:
    await _shows(hass, loaded_entry, robot, None)
    with pytest.raises(ServiceValidationError) as refused:
        await _act(hass, "start_mapping")
    assert refused.value.translation_key == "mapping_floor_known"
    with pytest.raises(ServiceValidationError) as refused:
        await _act(hass, "find_on_map")
    assert refused.value.translation_key == "mapping_place_known"
    assert not robot.received("floor_command")

    stand_on(robot, None, shown=floor, explored=False)
    await _shows(hass, loaded_entry, robot, "new_area")
    await _act(hass, "start_mapping")

    assert robot.received("floor_command") == [b"\x0a\x02\x12\x00"]
    assert robot.received()[-1] == EXPLORE
    await _shows(hass, loaded_entry, robot, "mapping")
    await hass.services.async_call(
        "vacuum", "stop", {"entity_id": VACUUM}, blocking=True
    )
    await _shows(hass, loaded_entry, robot, "new_area")


async def test_finishing_a_map_that_was_never_finished(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    floor: SimFloor,
) -> None:
    stand_on(robot, floor, explored=False)
    await _shows(hass, loaded_entry, robot, "unmapped")

    await _act(hass, "start_mapping")

    assert robot.received("floor_command") == [b"\x0a\x07\x0a\x05" + _key(floor)]
    assert robot.received()[-1] == EXPLORE


async def test_the_robot_looks_for_its_place(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    floor: SimFloor,
) -> None:
    stand_on(robot, None, shown=floor)
    await _shows(hass, loaded_entry, robot, "new_area")

    await _act(hass, "find_on_map")

    assert not robot.received("floor_command")
    assert robot.received() == [FIND_ITSELF]


async def test_mapping_on_from_a_spot(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    floor: SimFloor,
) -> None:
    room = floor.rooms[0]
    x, y = 1.0, 0.75
    spot = {
        "room": room.name,
        "x": x,
        "y": y,
        "map_session_key": map_session_key(loaded_entry.runtime_data),
    }
    with pytest.raises(ServiceValidationError) as refused:
        await _act(hass, "start_mapping", **{**spot, "x": x + 500})
    assert refused.value.translation_key == "spot_outside_room"

    await _act(hass, "start_mapping", **spot)

    assert robot.received("floor_command") == [b"\x0a\x07\x0a\x05" + _key(floor)]
    command = robot.received()[-1]
    assert command.startswith(b"\x12")
    assert command.endswith(EXPLORE)


async def test_a_robot_moved_since_the_tap_stays_where_it_is(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    floor: SimFloor,
) -> None:
    spot = {
        "room": floor.rooms[0].name,
        "x": 1.0,
        "y": 0.75,
        "map_session_key": map_session_key(loaded_entry.runtime_data),
    }
    # Carried off just now: Home Assistant still shows the floor before.
    with patch.object(
        RobotMapping,
        "async_get_ground",
        AsyncMock(return_value=MissionGround(None, floor.mission_id, True)),
    ):
        with pytest.raises(ServiceValidationError) as refused:
            await _act(hass, "start_mapping", **spot)
    assert refused.value.translation_key == "mapping_floor_changed"
    assert not robot.received("floor_command") + robot.received()


async def test_a_spot_needs_all_its_parts(
    hass: HomeAssistant, loaded_entry: MockConfigEntry
) -> None:
    with pytest.raises(vol.Invalid, match="a spot needs its room"):
        await _act(hass, "start_mapping", room="Kitchen")


@pytest.mark.parametrize("answers", [[], [(b"current", b"\xff")]])
async def test_a_robot_that_does_not_say_where_it_is_stays_there(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    answers: list[tuple[bytes, bytes]],
) -> None:
    robot.set_collection("displayed_mission", answers)
    with pytest.raises(HomeAssistantError):
        await _act(hass, "start_mapping")
    assert not robot.received("floor_command") + robot.received()


async def test_rooms_labeled_before_anyone_looked_count(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sim_mapping, "LABELING_ROOMS", 110)
    await _act(hass, "regenerate_room_labels")
    assert len(robot.received("build_regions")) == 1


async def test_labeling_rooms_anew(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    floor: SimFloor,
) -> None:
    await _act(hass, "regenerate_room_labels")

    (command,) = robot.received("build_regions")
    assert command.startswith(b"\x0a\x05" + _key(floor))
    assert command.endswith(bytes.fromhex("1a060a020a001001"))
    await _shows(hass, loaded_entry, robot, "labeling_rooms")


@pytest.mark.parametrize(
    "action", ["start_mapping", "find_on_map", "regenerate_room_labels"]
)
async def test_a_busy_robot_a_plan_and_a_photo_trip_are_left_alone(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    floor: SimFloor,
    monkeypatch: pytest.MonkeyPatch,
    action: str,
) -> None:
    if action != "regenerate_room_labels":
        stand_on(robot, floor, shown=floor, explored=False)
        if action == "find_on_map":
            stand_on(robot, None, shown=floor, explored=False)
    robot._set_phase(Phase.CLEANING)
    with pytest.raises(HomeAssistantError) as busy:
        await _act(hass, action)
    assert busy.value.translation_key == "robot_busy"

    robot._set_phase(Phase.DOCKED)
    control = loaded_entry.runtime_data.cleaning_plans.control
    monkeypatch.setattr(control, "has_managed_task", lambda _serial: True)
    with pytest.raises(HomeAssistantError) as busy:
        await _act(hass, action)
    assert busy.value.translation_key == "robot_busy"

    monkeypatch.undo()
    loaded_entry.runtime_data.photo_tours.active.set(True)
    with pytest.raises(HomeAssistantError) as busy:
        await _act(hass, action)
    assert busy.value.translation_key == "robot_busy"
    assert not _sent(robot)


@pytest.mark.parametrize("trip", ["plan", "photos"])
async def test_a_trip_that_starts_while_mapping_waits_goes_on(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    floor: SimFloor,
    monkeypatch: pytest.MonkeyPatch,
    trip: str,
) -> None:
    stand_on(robot, floor, shown=floor, explored=False)
    runtime = loaded_entry.runtime_data
    async with runtime.map_edits:
        mapping = hass.async_create_task(_act(hass, "start_mapping"))
        await asyncio.sleep(0.05)
        if trip == "plan":
            control = runtime.cleaning_plans.control
            monkeypatch.setattr(control, "has_managed_task", lambda _serial: True)
        else:
            runtime.photo_tours.active.set(True)
    with pytest.raises(HomeAssistantError) as busy:
        await mapping
    assert busy.value.translation_key == "robot_busy"
    assert not _sent(robot)


async def test_a_photo_trip_that_starts_before_the_command_goes_on(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    floor: SimFloor,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    stand_on(robot, floor, shown=floor, explored=False)
    runtime = loaded_entry.runtime_data
    read_ground = runtime.client.mapping.async_get_ground

    async def start_trip_meanwhile():
        runtime.photo_tours.active.set(True)
        return await read_ground()

    monkeypatch.setattr(
        runtime.client.mapping, "async_get_ground", start_trip_meanwhile
    )
    with pytest.raises(HomeAssistantError) as busy:
        await _act(hass, "start_mapping")
    assert busy.value.translation_key == "robot_busy"
    assert not _sent(robot)


async def test_only_an_administrator_changes_the_map(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    hass_read_only_user: MockUser,
) -> None:
    hass_read_only_user.mock_policy({"entities": True})
    from homeassistant.core import Context

    with pytest.raises(Unauthorized):
        await hass.services.async_call(
            DOMAIN,
            "regenerate_room_labels",
            {"entity_id": VACUUM},
            blocking=True,
            context=Context(user_id=hass_read_only_user.id),
        )
    assert not robot.received("build_regions")
