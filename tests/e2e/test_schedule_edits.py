"""Turn the robot's own schedules on or off, or remove them, over its real wire."""

from __future__ import annotations

import asyncio
from http import HTTPStatus
from uuid import UUID

import pytest
from grpclib.const import Status
from homeassistant.core import HomeAssistant
from pytest_homeassistant.common import MockConfigEntry
from pytest_homeassistant.typing import ClientSessionGenerator

from custom_components.matic_robot.client import MaticHermesClient, schedule_edits
from custom_components.matic_robot.http import SCHEDULES_API_URL

from .hermes_sim import SimulatedRobot
from .sim_mission import SimFloor, schedule_event, schedule_key
from .sim_schedules import refill_key

pytestmark = pytest.mark.usefixtures("frontend")

MORNING = UUID("11111111-2222-4333-8444-555555555555")
EVENING = UUID("66666666-7777-4888-9999-aaaaaaaaaaaa")
ALL_WEEK = (1, 2, 3, 4, 5, 6, 7)


@pytest.fixture
def robot(floor: SimFloor) -> SimulatedRobot:
    """Start with one schedule that is on and one that is off."""
    robot = SimulatedRobot()
    robot.set_floor(floor)
    # A refill this version can't read. An empty collection takes 3 s to read.
    robot.set_collection("sink_summons", [(refill_key(EVENING), b"\x08\x01")])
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
        "kind": "cleaning",
        "name": "Morning",
        "enabled": True,
        "suggested": False,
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
    assert [item.get("name") for item in body["schedules"]] == ["Evening", None]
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

    async def stalled(self, collection: str, **options):
        sent = robot.received("edit_schedule") and collection == "schedule_events"
        return () if sent else await real(self, collection, **options)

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
    # A rename doesn't get around that, and neither does one made in the app.
    renamed = _edit(row, weekdays=row["weekdays"], minute=480, name="Early")
    assert await api("PUT", renamed) == unconfirmed
    entries = dict(robot.entries("schedule_events"))
    key = bytes.fromhex(row["id"])
    entries[key] = entries[key].replace(b"\x07Morning", b"\x07Mornink")
    robot.set_collection("schedule_events", entries.items())
    row = await _named(api, "Mornink")
    assert await api("PUT", _edit(row, enabled=False)) == unconfirmed
    assert len(robot.received("edit_schedule")) == 1

    # Long after, the robot plainly didn't act on it.
    robot.ignore_schedule_edits = False
    real = schedule_edits.time
    monkeypatch.setattr(schedule_edits, "time", lambda: real() + 121)
    assert await api("PUT", _edit(row, enabled=False)) == (204, None)
    assert len(robot.received("edit_schedule")) == 2


async def test_a_switch_that_lands_late_can_be_switched_back(
    api, robot: SimulatedRobot, quick_readback: None
) -> None:
    row = await _named(api, "Morning")
    robot.ignore_schedule_edits = True
    assert (await api("PUT", _edit(row, enabled=False)))[0] == 504
    robot.ignore_schedule_edits = False
    robot.apply_command("edit_schedule", robot.received("edit_schedule")[0])
    row = await _named(api, "Morning")
    assert row["enabled"] is False
    assert await api("PUT", _edit(row, enabled=True)) == (204, None)


async def test_an_unreadable_robot_gets_no_edit(api, robot: SimulatedRobot) -> None:
    row = await _named(api, "Morning")
    robot.faults.refuse("schedule_events", Status.UNAVAILABLE)
    unavailable = (503, {"error": "robot_unavailable"})
    assert await api("GET") == unavailable
    assert await api("PUT", _edit(row, enabled=False)) == unavailable
    assert await api("DELETE", _edit(row)) == unavailable
    assert robot.received("edit_schedule") == []


WEEKDAYS = ["monday", "wednesday"]
NEW_REFILL = {"kind": "refill", "weekdays": WEEKDAYS, "minute": 450}


async def _listed(api, kind: str) -> list[dict]:
    status, body = await api("GET")
    assert status == HTTPStatus.OK
    return [row for row in body["schedules"] if row["kind"] == kind and row["editable"]]


async def test_a_refill_schedule_is_added_moved_switched_and_removed(
    api, robot: SimulatedRobot, quick_readback: None
) -> None:
    # The app needs a sink location for this floor first, and so does this.
    assert (await api("GET"))[1]["can_add_refill"] is False
    assert (await api("POST", NEW_REFILL))[0] == 503
    robot.save_sink(b"\x0a\x00")
    robot.set_property("time_zone", b"\x0a\x0b\x12\x05Tokyo\x18\x90\xfd\x01")
    assert (await api("GET"))[1]["can_add_refill"] is True

    assert await api("POST", NEW_REFILL) == (204, None)
    (row,) = await _listed(api, "refill")
    assert (row["weekdays"], row["minute"], row["enabled"]) == (WEEKDAYS, 450, True)
    # The home's own zone message goes in as the robot has it.
    assert row["timezone"] == "Tokyo"
    (_unread, (_key, event)) = robot.entries("sink_summons")
    assert b"\x12\x05Tokyo\x18\x90\xfd\x01" in event

    moved = _edit(row, weekdays=["sunday"], minute=0)
    assert await api("PUT", moved) == (204, None)
    (row,) = await _listed(api, "refill")
    assert (row["weekdays"], row["minute"], row["enabled"]) == (["sunday"], 0, True)
    for enabled in (False, True):
        assert await api("PUT", _edit(row, enabled=enabled)) == (204, None)
        (row,) = await _listed(api, "refill")
        assert row["enabled"] is enabled
    # What the robot already has is not sent again.
    sent = len(robot.received("edit_sink_summon_schedule"))
    assert await api("PUT", _edit(row, enabled=True)) == (204, None)
    assert len(robot.received("edit_sink_summon_schedule")) == sent

    assert await api("DELETE", _edit(row)) == (204, None)
    assert await _listed(api, "refill") == []
    assert robot.received() == []


async def test_a_refill_this_version_cannot_read_is_listed_but_left_alone(
    api, robot: SimulatedRobot
) -> None:
    _status, body = await api("GET")
    (row,) = [row for row in body["schedules"] if row["kind"] == "refill"]
    assert (row["enabled"], row["editable"], row["minute"]) == (None, False, None)
    changed = (409, {"error": "schedule_changed"})
    assert await api("PUT", _edit(row, enabled=False)) == changed
    assert robot.received("edit_sink_summon_schedule") == []


async def test_adding_again_after_no_answer_does_not_make_two(
    api, robot: SimulatedRobot, quick_readback: None
) -> None:
    robot.save_sink(b"\x0a\x00")
    robot.ignore_schedule_edits = True
    unconfirmed = (504, {"error": "schedule_unconfirmed"})
    assert await api("POST", NEW_REFILL) == unconfirmed
    robot.ignore_schedule_edits = False
    assert await api("POST", {**NEW_REFILL, "minute": 500}) == (204, None)
    # The robot takes the first one late.
    first, second = robot.received("edit_sink_summon_schedule")
    robot.apply_command("edit_sink_summon_schedule", first)
    robot.apply_command("edit_sink_summon_schedule", second)
    assert [row["minute"] for row in await _listed(api, "refill")] == [500]
    # The next one is its own schedule.
    assert await api("POST", NEW_REFILL) == (204, None)
    assert len(await _listed(api, "refill")) == 2


async def test_an_add_that_arrives_late_is_not_replaced_by_the_next(
    api, robot: SimulatedRobot, quick_readback: None
) -> None:
    channel = "edit_sink_summon_schedule"
    robot.save_sink(b"\x0a\x00")
    robot.ignore_schedule_edits = True
    unconfirmed = (504, {"error": "schedule_unconfirmed"})
    assert await api("POST", NEW_REFILL) == unconfirmed
    robot.ignore_schedule_edits = False
    robot.apply_command(channel, robot.received(channel)[0])

    # No list was read in between, so the person hasn't seen that it arrived.
    other = {**NEW_REFILL, "minute": 500}
    assert await api("POST", other) == (409, {"error": "schedule_arrived"})
    assert len(robot.received(channel)) == 1
    assert await api("POST", other) == (204, None)
    assert [row["minute"] for row in await _listed(api, "refill")] == [450, 500]


async def test_trying_again_after_a_late_add_sends_nothing(
    api, robot: SimulatedRobot, quick_readback: None
) -> None:
    channel = "edit_sink_summon_schedule"
    robot.save_sink(b"\x0a\x00")
    robot.ignore_schedule_edits = True
    assert (await api("POST", NEW_REFILL))[0] == 504
    robot.ignore_schedule_edits = False
    robot.apply_command(channel, robot.received(channel)[0])
    assert await api("POST", NEW_REFILL) == (204, None)
    assert len(robot.received(channel)) == 1
    assert len(await _listed(api, "refill")) == 1


async def test_a_cleaning_schedule_is_added_and_moved(
    api, robot: SimulatedRobot, floor: SimFloor, quick_readback: None
) -> None:
    rooms = (await api("GET"))[1]["rooms"]
    assert [room["name"] for room in rooms] == [room.name for room in floor.rooms]
    new = {
        "kind": "cleaning",
        "name": " After dinner ",
        "weekdays": WEEKDAYS,
        "minute": 1200,
        "rooms": [room["id"] for room in rooms],
        "cleaning_mode": "vacuum_and_mop",
        "coverage_setting": "quick",
    }
    stranger = {**new, "rooms": [str(EVENING)]}
    assert (await api("POST", stranger))[0] == 400
    assert robot.received("edit_schedule") == []

    assert await api("POST", new) == (204, None)
    row = await _named(api, "After dinner")
    assert row["rooms"] == [room.name for room in floor.rooms]
    assert (row["cleaning_mode"], row["enabled"]) == ("vacuum_and_mop", True)
    before = dict(robot.entries("schedule_events"))[bytes.fromhex(row["id"])]

    assert await api("PUT", _edit(row, weekdays=["friday"], minute=60)) == (204, None)
    row = await _named(api, "After dinner")
    assert (row["weekdays"], row["minute"]) == (["friday"], 60)
    after = dict(robot.entries("schedule_events"))[bytes.fromhex(row["id"])]
    # The rooms and their passes are the ones it had.
    assert before[before.index(b"After dinner") :] in after
    assert robot.received() == []


async def test_a_cleaning_schedule_changes_its_name_rooms_and_mode(
    api, robot: SimulatedRobot, floor: SimFloor, quick_readback: None
) -> None:
    first, second = [room["id"] for room in (await api("GET"))[1]["rooms"]][:2]
    new = {
        "kind": "cleaning",
        "name": "Dinner",
        "weekdays": WEEKDAYS,
        "minute": 1200,
        "rooms": [first],
        "cleaning_mode": "vacuum",
        "coverage_setting": "quick",
    }
    assert await api("POST", new) == (204, None)
    row = await _named(api, "Dinner")
    assert (row["room_ids"], row["coverage_setting"]) == ([first], "quick")

    def change(row: dict, **changes: object) -> dict:
        kept = {key: row[key] for key in ("weekdays", "minute", "name")}
        how = {key: row[key] for key in ("cleaning_mode", "coverage_setting")}
        return _edit(row, **{**kept, **how, "rooms": row["room_ids"], **changes})

    assert (await api("PUT", change(row, rooms=[str(EVENING)])))[0] == 400
    renamed = change(row, name="Supper", rooms=[second], cleaning_mode="vacuum_and_mop")
    assert await api("PUT", renamed) == (204, None)
    supper = await _named(api, "Supper")
    assert supper["id"] == row["id"]
    assert (supper["room_ids"], supper["cleaning_mode"]) == ([second], "vacuum_and_mop")

    # A change of coverage alone is read back too, not taken for granted.
    robot.ignore_schedule_edits = True
    heavy = change(supper, coverage_setting="heavy_duty")
    unconfirmed = (504, {"error": "schedule_unconfirmed"})
    assert await api("PUT", heavy) == unconfirmed
    robot.ignore_schedule_edits = False
    assert await api("PUT", heavy) == (204, None)
    supper = await _named(api, "Supper")
    assert supper["coverage_setting"] == "heavy_duty"
    # Its rooms can still change.
    assert await api("PUT", change(supper, rooms=[first, second])) == (204, None)
    supper = await _named(api, "Supper")
    assert (supper["room_ids"], supper["coverage_setting"]) == (
        [second, first],
        "heavy_duty",
    )
    assert robot.received() == []


async def test_a_new_schedule_stored_in_another_form_is_not_added_twice(
    api,
    robot: SimulatedRobot,
    quick_readback: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rooms = [room["id"] for room in (await api("GET"))[1]["rooms"]][:1]
    apply = robot.apply_command

    def transformed(channel: str, payload: bytes) -> None:
        # A setting this version doesn't know.
        apply(channel, payload.replace(b"\x1a\x08\x08\x02", b"\x1a\x08\x08\x05"))

    monkeypatch.setattr(robot, "apply_command", transformed)
    new = {
        "kind": "cleaning",
        "name": "Odd",
        "weekdays": WEEKDAYS,
        "minute": 1200,
        "rooms": rooms,
        "cleaning_mode": "vacuum",
        "coverage_setting": "quick",
    }
    assert await api("POST", new) == (204, None)
    assert "room_ids" not in await _named(api, "Odd")


async def test_rooms_this_version_cannot_read_stay_as_they_are(
    api, robot: SimulatedRobot, floor: SimFloor, quick_readback: None
) -> None:
    row = await _named(api, "Morning")
    assert "room_ids" not in row
    before = dict(robot.entries("schedule_events"))[bytes.fromhex(row["id"])]
    renamed = _edit(row, weekdays=row["weekdays"], minute=480, name="Early")
    how = {"cleaning_mode": "mop", "coverage_setting": "quick"}
    room = (await api("GET"))[1]["rooms"][0]["id"]
    refused = await api("PUT", {**renamed, **how, "rooms": [room]})
    assert refused == (409, {"error": "schedule_app_only"})
    assert robot.received("edit_schedule") == []
    assert await api("PUT", renamed) == (204, None)
    after = dict(robot.entries("schedule_events"))[bytes.fromhex(row["id"])]
    assert after == before.replace(b"\x07Morning", b"\x05Early")


@pytest.mark.parametrize("moved", [False, True])
async def test_a_suggestion_runs_once_it_is_used(
    hass: HomeAssistant,
    api,
    robot: SimulatedRobot,
    loaded_entry: MockConfigEntry,
    quick_readback: None,
    moved: bool,
) -> None:
    stored = dict(robot.entries("schedule_events"))
    key = schedule_key(MORNING)
    stored[key] = stored[key].replace(b"\x42\x00", b"\x52\x00")
    robot.set_collection("schedule_events", stored.items())
    row = await _named(api, "Morning")
    assert (row["enabled"], row["suggested"], row["editable"]) == (False, True, True)

    changes = {"weekdays": ["friday"], "minute": 60} if moved else {"enabled": True}
    assert await api("PUT", _edit(row, **changes)) == (204, None)
    row = await _named(api, "Morning")
    assert (row["enabled"], row["suggested"]) == (True, False)
    assert row["minute"] == (60 if moved else 480)
    # A change saves the event, use alone flips it, and neither adds a second.
    (sent,) = robot.received("edit_schedule")
    assert sent[:1] == (b"\x12" if moved else b"\x22")
    assert len(robot.entries("schedule_events")) == len(stored)
