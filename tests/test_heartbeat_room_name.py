"""The room name the heartbeat shows between a rename and the robot's answer."""

from __future__ import annotations

import asyncio
from dataclasses import replace

import pytest

from custom_components.matic_robot.client import FloorPlan, Room
from custom_components.matic_robot.client.exceptions import CannotConnectError
from custom_components.matic_robot.session import RobotSession
from tests.session_fakes import idle_client, start_session

OLD = FloorPlan(
    7,
    "partition",
    b"",
    tuple(Room(n, n.title(), n, b"", ()) for n in ("kitchen", "study")),
)
NEW = replace(OLD, rooms=(OLD.rooms[0], replace(OLD.rooms[1], name="Den")))


async def _session(hass, plan: FloorPlan | None = OLD) -> RobotSession:
    client = idle_client()
    client.async_get_floor_plan.return_value = plan
    session = await start_session(hass, client)
    assert session.floor.value == plan
    return session


async def test_reads_keep_a_sent_room_name_until_it_is_settled(hass) -> None:
    session = await _session(hass)
    heartbeat = session.heartbeat
    client = session.client
    reading, answer = asyncio.Event(), asyncio.Event()

    async def slow_read(**_kwargs: object) -> FloorPlan:
        reading.set()
        await answer.wait()
        return OLD

    # One read is under way when the name is sent.
    client.async_get_floor_plan.side_effect = slow_read
    heartbeat._map_refresh_due = 0.0
    read = asyncio.create_task(heartbeat.async_refresh())
    await reading.wait()
    heartbeat.async_show_room_name(7, "study", "Den")
    assert session.floor.value == NEW
    answer.set()
    await read
    assert session.floor.value == NEW

    # The next one publishes the cached floor plan.
    await heartbeat.async_refresh()
    assert session.floor.value == NEW

    client.async_get_floor_plan.side_effect = None
    client.async_get_floor_plan.return_value = NEW
    await heartbeat.async_settle_room_name(confirmed=True)
    assert session.floor.value == NEW

    # From then on the robot's own answer counts, as after a rename in its app.
    client.async_get_floor_plan.return_value = OLD
    heartbeat._map_refresh_due = 0.0
    await heartbeat.async_refresh()
    assert session.floor.value == OLD


@pytest.mark.parametrize(("confirmed", "shown"), [(True, NEW), (False, OLD)])
async def test_a_settled_room_name_survives_a_failed_read_only_if_confirmed(
    hass, confirmed: bool, shown: FloorPlan
) -> None:
    session = await _session(hass)
    session.heartbeat.async_show_room_name(7, "study", "Den")
    session.client.async_get_floor_plan.side_effect = CannotConnectError()
    await session.heartbeat.async_settle_room_name(confirmed=confirmed)
    assert session.floor.value == shown


@pytest.mark.parametrize("plan", [None, replace(OLD, mission_id=8)])
async def test_a_sent_room_name_leaves_other_floors_alone(
    hass, plan: FloorPlan | None
) -> None:
    session = await _session(hass, plan)
    session.heartbeat.async_show_room_name(7, "study", "Den")
    assert session.floor.value == plan
