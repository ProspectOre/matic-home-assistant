"""Turn the robot's own schedules on or off, or remove them, over its real wire."""

from __future__ import annotations

import asyncio
from http import HTTPStatus
from uuid import UUID

import pytest
from grpclib.const import Status
from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import MockConfigEntry
from pytest_homeassistant_custom_component.typing import ClientSessionGenerator

from custom_components.matic_robot.client import MaticHermesClient, schedule_edits
from custom_components.matic_robot.http import SCHEDULES_API_URL

from .hermes_sim import SimulatedRobot
from .sim_mission import SimFloor, schedule_event, schedule_key

pytestmark = pytest.mark.usefixtures("frontend")

MORNING = UUID("11111111-2222-4333-8444-555555555555")
EVENING = UUID("66666666-7777-4888-9999-aaaaaaaaaaaa")
ALL_WEEK = (1, 2, 3, 4, 5, 6, 7)


@pytest.fixture
def robot(floor: SimFloor) -> SimulatedRobot:
    """Start with one schedule that is on and one that is off."""
    robot = SimulatedRobot()
    robot.set_floor(floor)
    robot.set_native_schedules(
        [
            schedule_event(
                name="Morning",
                weekdays=ALL_WEEK,
                minute_of_day=8 * 60,
                room_ids=(floor.rooms[0].id, MORNING),
                cleaning_mode="vacuum",
                event_id=MORNING,
            ),
            schedule_event(
                name="Evening",
                weekdays=(1,),
                minute_of_day=18 * 60,
                enabled=False,
                event_id=EVENING,
            ),
        ]
    )
    return robot


@pytest.fixture
def quick_readback(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(schedule_edits, "_READBACK_TIMEOUT_SECONDS", 1.5)
    monkeypatch.setattr(schedule_edits, "_READBACK_INTERVAL_SECONDS", 0.05)


@pytest.fixture
async def api(hass_client: ClientSessionGenerator, loaded_entry: MockConfigEntry):
    """Send one request as an administrator; return its status and JSON."""
    client = await hass_client()
    url = SCHEDULES_API_URL.format(entry_id=loaded_entry.entry_id)

    async def send(method: str, body: object = None):
        response = await client.request(method, url, json=body)
        assert "no-store" in response.headers["Cache-Control"]
        empty = response.status == HTTPStatus.NO_CONTENT
        return response.status, None if empty else await response.json()

    return send


async def _named(api, name: str) -> dict:
    status, body = await api("GET")
    assert status == HTTPStatus.OK
    return next(row for row in body["schedules"] if row["name"] == name)


def _edit(row: dict, **changes: object) -> dict:
    return {"id": row["id"], "revision": row["revision"], **changes}


async def test_the_list_shows_what_the_robot_keeps(api, floor: SimFloor) -> None:
    row = await _named(api, "Morning")
    assert len(row.pop("revision")) == 64
    assert row == {
        "id": schedule_key(MORNING).hex(),
        "name": "Morning",
        "enabled": True,
        "editable": True,
        "weekdays": [
            "monday",
            "tuesday",
            "wednesday",
            "thursday",
            "friday",
            "saturday",
            "sunday",
        ],
        "minute": 480,
        "timezone": "America/Los_Angeles",
        "cleaning_mode": "vacuum",
        # The second room is not on this floor's map.
        "rooms": [floor.rooms[0].name],
        "room_count": 2,
    }


async def test_off_on_and_remove_each_send_one_edit(
    hass: HomeAssistant,
    api,
    robot: SimulatedRobot,
    loaded_entry: MockConfigEntry,
    quick_readback: None,
) -> None:
    key = schedule_key(MORNING)
    for enabled in (False, True):
        row = await _named(api, "Morning")
        assert await api("PUT", _edit(row, enabled=enabled)) == (204, None)
        assert (await _named(api, "Morning"))["enabled"] is enabled
    # Asking for what the robot already has sends nothing.
    row = await _named(api, "Morning")
    assert await api("PUT", _edit(row, enabled=True)) == (204, None)
    client = loaded_entry.runtime_data.client
    assert client.command_health["edit_schedule"] == "acknowledged"

    assert await api("DELETE", _edit(row)) == (204, None)
    _status, body = await api("GET")
    assert [item["name"] for item in body["schedules"]] == ["Evening"]
    assert robot.received("edit_schedule") == [
        b"\x22" + bytes([len(key)]) + key,
        b"\x22" + bytes([len(key)]) + key,
        b"\x1a" + bytes([len(key)]) + key,
    ]
    # Nothing here starts, stops or moves the robot.
    assert robot.received() == []
    # The full read that updates the calendar follows on its own.
    session = loaded_entry.runtime_data.session
    async with asyncio.timeout(10):
        while [item.name for item in session.telemetry.value.schedules] != ["Evening"]:
            await hass.async_block_till_done()


async def test_a_stalled_read_does_not_confirm_a_removal(
    api, robot: SimulatedRobot, monkeypatch: pytest.MonkeyPatch, quick_readback: None
) -> None:
    row = await _named(api, "Morning")
    robot.ignore_schedule_edits = True
    client = MaticHermesClient
    real = client.async_get_tracked_collection_entries

    async def stalled(self, collection: str):
        sent = robot.received("edit_schedule")
        return () if sent else await real(self, collection)

    monkeypatch.setattr(client, "async_get_tracked_collection_entries", stalled)
    unconfirmed = (504, {"error": "schedule_unconfirmed"})
    assert await api("DELETE", _edit(row)) == unconfirmed


async def test_a_schedule_changed_in_the_app_is_left_alone(
    api, robot: SimulatedRobot
) -> None:
    row = await _named(api, "Morning")
    robot.set_native_schedules(
        [
            schedule_event(
                name="Morning",
                weekdays=ALL_WEEK,
                minute_of_day=9 * 60,
                event_id=MORNING,
            )
        ]
    )
    changed = (409, {"error": "schedule_changed"})
    assert await api("PUT", _edit(row, enabled=False)) == changed
    assert await api("DELETE", _edit(row)) == changed
    assert robot.received("edit_schedule") == []


async def test_a_lost_acknowledgment_is_settled_by_the_readback(
    api, robot: SimulatedRobot, quick_readback: None
) -> None:
    row = await _named(api, "Evening")
    robot.faults.reset("edit_schedule", after=1)
    assert await api("PUT", _edit(row, enabled=True)) == (204, None)
    assert len(robot.received("edit_schedule")) == 1


async def test_an_unconfirmed_switch_is_not_sent_again(
    api,
    robot: SimulatedRobot,
    quick_readback: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    row = await _named(api, "Morning")
    robot.ignore_schedule_edits = True
    unconfirmed = (504, {"error": "schedule_unconfirmed"})
    assert await api("PUT", _edit(row, enabled=False)) == unconfirmed
    # The first may still take effect, and a second would undo it.
    assert await api("PUT", _edit(row, enabled=False)) == unconfirmed
    assert len(robot.received("edit_schedule")) == 1

    # Long after, the robot plainly didn't act on it.
    robot.ignore_schedule_edits = False
    real = schedule_edits.monotonic
    monkeypatch.setattr(schedule_edits, "monotonic", lambda: real() + 121)
    assert await api("PUT", _edit(row, enabled=False)) == (204, None)
    assert len(robot.received("edit_schedule")) == 2


async def test_an_unreadable_robot_gets_no_edit(api, robot: SimulatedRobot) -> None:
    row = await _named(api, "Morning")
    robot.faults.refuse("schedule_events", Status.UNAVAILABLE)
    unavailable = (503, {"error": "robot_unavailable"})
    assert await api("GET") == unavailable
    assert await api("PUT", _edit(row, enabled=False)) == unavailable
    assert await api("DELETE", _edit(row)) == unavailable
    assert robot.received("edit_schedule") == []
