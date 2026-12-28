"""Merge, split and delete rooms on the simulated robot.

The simulator reads each message with its own reader. It is not evidence of
what a real robot does with one.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import replace
from typing import Any
from unittest.mock import AsyncMock, PropertyMock, patch
from uuid import UUID

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from pytest_homeassistant.typing import ClientSessionGenerator

from custom_components.matic_robot.client import (
    CannotConnectError,
    FloorPlan,
    room_edits,
)
from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.photo_tours import PhotoTours
from custom_components.matic_robot.slam_view_data import map_session_key

from . import sim_edits
from .hermes_sim import Phase, SimulatedRobot
from .plan_run import PlanRun
from .sim_mission import SimFloor, SimRoom, three_room_floor

pytestmark = pytest.mark.usefixtures("frontend")

GONE = CannotConnectError("gone")
CHANNEL = "rename_area_command"
type Answer = tuple[int, str | None]
type Ask = Callable[..., Awaitable[Answer]]


@pytest.fixture
def floor() -> SimFloor:
    """Three rooms in a row, and a shed that touches none of them."""
    floor = three_room_floor()
    shed = SimRoom(
        UUID("44444444-4444-4444-8444-444444444444"),
        "Shed",
        ((0.0, 3.0), (1.0, 3.0), (1.0, 4.0), (0.0, 4.0)),
    )
    return replace(floor, rooms=(*floor.rooms, shed))


@pytest.fixture(autouse=True)
def quick_readback(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(room_edits, "_READBACK_TIMEOUT_SECONDS", 1.0)
    monkeypatch.setattr(room_edits, "_READBACK_INTERVAL_SECONDS", 0.01)


@pytest.fixture
async def ask(plan: PlanRun, hass_client: ClientSessionGenerator) -> Ask:
    """Send one edit as Matic Map does; return the status and any reason."""
    http = await hass_client()
    async with asyncio.timeout(20):
        while map_session_key(plan.entry.runtime_data) is None:
            await plan.poll()

    async def send(action: str, *names: str, **fields: Any) -> Answer:
        ids = [_ids(plan).get(name, name) for name in names]
        body = {
            "action": action,
            "map_session_key": map_session_key(plan.entry.runtime_data),
            **({"rooms": ids} if action == "merge" else {"room": ids[0]}),
        } | fields
        url = f"/api/matic_robot/rooms/{plan.entry.entry_id}"
        response = await http.post(url, json=body)
        assert response.headers["Cache-Control"] == "private, no-store, max-age=0"
        if response.status == 204:
            return 204, None
        return response.status, (await response.json())["error"]

    return send


def _shown(plan: PlanRun) -> FloorPlan:
    floor_plan = plan.entry.runtime_data.session.floor.value
    assert floor_plan is not None
    return floor_plan


def _ids(plan: PlanRun) -> dict[str, str]:
    return {room.name: room.id for room in _shown(plan).rooms}


def _line(x1: float, y1: float, x2: float, y2: float) -> dict[str, Any]:
    return {"start": {"x": x1, "y": y1}, "end": {"x": x2, "y": y2}}


async def test_rooms_are_merged_split_and_deleted(
    plan: PlanRun, robot: SimulatedRobot, ask: Ask
) -> None:
    assert await ask("merge", "Kitchen", "Study", name="Den") == (204, None)
    # Shown at once, without waiting for the next slow read.
    assert set(_ids(plan)) == {"Den", "Hall", "Shed"}
    # Across the middle, from beyond one wall to beyond the other.
    assert await ask("split", "Den", **_line(2, -0.1, 2, 1.6)) == (204, None)
    assert len(_shown(plan).rooms) == 4
    assert await ask("delete", "Hall") == (204, None)
    assert "Hall" not in _ids(plan)
    assert len(robot.received(CHANNEL)) == 3
    # No edit moved the robot.
    assert robot.received() == []


async def test_a_plan_follows_the_name_a_merged_room_keeps(
    hass: HomeAssistant, plan: PlanRun, ask: Ask
) -> None:
    await plan.call(
        DOMAIN, "save_plan", plan_id="daily", name="Daily", rooms=[{"room": "Kitchen"}]
    )
    old = _ids(plan)["Kitchen"]
    assert await ask("merge", "Kitchen", "Study", name="Kitchen") == (204, None)
    new = _ids(plan)["Kitchen"]
    assert new != old
    runtime = plan.entry.runtime_data
    catalog = runtime.cleaning_plans.catalog
    serial = runtime.session.info.serial_number
    async with asyncio.timeout(20):
        while catalog.plans(serial)["daily"]["rooms"][0]["room_id"] != new:
            await plan.poll()


async def test_an_edit_that_makes_no_sense_is_not_sent(
    plan: PlanRun, robot: SimulatedRobot, ask: Ask
) -> None:
    refusals = [
        (await ask("merge", "Kitchen", "Study", name="the hall"), "name_taken"),
        (await ask("merge", "Kitchen", "Hall", name="Den"), "rooms_not_adjacent"),
        (await ask("merge", "Kitchen", "Shed", name="Den"), "rooms_not_adjacent"),
        (await ask("split", "Kitchen", **_line(1, 0.5, 1, 1)), "line_not_across"),
        (await ask("split", "Kitchen", **_line(1, 0.5, 1, 2)), "line_not_across"),
        (await ask("delete", "room_gone"), "map_changed"),
        (await ask("delete", "Hall", map_session_key="old"), "map_changed"),
    ]
    assert [answer for answer, _ in refusals] == [(409, why) for _, why in refusals]
    assert robot.received(CHANNEL) == []


async def test_the_only_room_stays(
    plan: PlanRun, robot: SimulatedRobot, floor: SimFloor, ask: Ask
) -> None:
    for name in ("Shed", "Hall", "Study"):
        assert await ask("delete", name) == (204, None)
    assert await ask("delete", "Kitchen") == (409, "only_room")
    assert len(robot.received(CHANNEL)) == 3


async def test_a_map_the_app_changed_is_read_again_before_an_edit(
    plan: PlanRun, robot: SimulatedRobot, floor: SimFloor, ask: Ask
) -> None:
    smaller = replace(floor, rooms=floor.rooms[:2])
    robot.set_floor(smaller)
    assert await ask("delete", "Kitchen") == (409, "map_changed")
    assert set(_ids(plan)) == {"Kitchen", "Study"}
    assert robot.received(CHANNEL) == []


async def test_a_map_that_changes_during_the_checks_is_left_alone(
    plan: PlanRun, robot: SimulatedRobot, ask: Ask
) -> None:
    session = plan.entry.runtime_data.session
    client = plan.entry.runtime_data.client
    read = client.async_get_state

    async def state() -> Any:
        shown = _shown(plan)
        session.floor.set(replace(shown, rooms=shown.rooms[:2]))
        return await read()

    with patch.object(client, "async_get_state", state):
        assert await ask("delete", "Kitchen") == (409, "map_changed")
    assert robot.received(CHANNEL) == []


async def test_rooms_that_cannot_be_read_are_not_edited(
    plan: PlanRun, robot: SimulatedRobot, ask: Ask
) -> None:
    client = plan.entry.runtime_data.client
    incomplete = replace(_shown(plan), room_inventory_complete=False)
    for read in (AsyncMock(side_effect=GONE), AsyncMock(return_value=incomplete)):
        with patch.object(client, "async_get_floor_plan", read):
            assert await ask("delete", "Kitchen") == (409, "map_unreadable")
    assert robot.received(CHANNEL) == []


async def test_a_busy_robot_keeps_its_rooms(
    plan: PlanRun, robot: SimulatedRobot, ask: Ask
) -> None:
    runtime = plan.entry.runtime_data
    with patch.object(PhotoTours, "running", PropertyMock(return_value=True)):
        assert await ask("delete", "Hall") == (409, "robot_busy")
    # A plan that is starting holds the runner's lock before it has a run.
    async with runtime.cleaning_plans.control.lock(runtime.session.info.serial_number):
        assert await ask("delete", "Hall") == (409, "robot_busy")
    robot.phase = Phase.CLEANING
    robot.set_property("kabuki_state", robot.kabuki_state())
    assert await ask("delete", "Hall") == (409, "robot_busy")
    with patch.object(runtime.client, "async_get_state", side_effect=GONE):
        assert await ask("delete", "Hall") == (409, "not_sent")
    with patch.object(
        runtime.cleaning_plans.control,
        "external_command",
        side_effect=HomeAssistantError(),
    ):
        assert await ask("delete", "Hall") == (409, "not_sent")
    assert robot.received(CHANNEL) == []


async def test_an_edit_that_never_left_differs_from_one_that_may_have(
    plan: PlanRun,
    robot: SimulatedRobot,
    ask: Ask,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = plan.entry.runtime_data.client
    send = client.async_send_room_edit
    with patch.object(client, "async_send_room_edit", side_effect=GONE):
        assert await ask("delete", "Hall") == (409, "not_sent")

    async def cut_off(*args: Any, **kwargs: Any) -> None:
        await send(*args, **kwargs)
        raise GONE

    # The robot took it, so its map decides.
    with patch.object(client, "async_send_room_edit", cut_off):
        assert await ask("delete", "Hall") == (204, None)

    # A robot that ignores the edit leaves it unconfirmed, and gets it once.
    monkeypatch.setattr(sim_edits, "_with_room_edit", lambda floor, _payload: floor)
    assert await ask("delete", "Study") == (409, "room_unconfirmed")
    assert len(robot.received(CHANNEL)) == 2
    assert "Study" in _ids(plan)
