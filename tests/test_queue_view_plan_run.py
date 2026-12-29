"""The Home queue of a plan run: the part it is on, then its later parts."""

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from aiohttp.test_utils import make_mocked_request
from homeassistant.helpers.http import KEY_HASS

from custom_components.matic_robot.client import CleaningMode, CoverageSetting
from custom_components.matic_robot.client.models import Room
from custom_components.matic_robot.client.queue_progress import RoomsLeft
from custom_components.matic_robot.client.queue_snapshot import QueueRoom, QueueSnapshot
from custom_components.matic_robot.plan_records import RecoveryCheckpoint
from custom_components.matic_robot.queue_steps import run_steps
from custom_components.matic_robot.queue_view import MaticQueueView

KITCHEN_ID = "11111111-1111-4111-8111-111111111111"
STUDY_ID = "22222222-2222-4222-8222-222222222222"
HALL_ID = "33333333-3333-4333-8333-333333333333"
FINGERPRINT = "a" * 64

ROOMS = {
    "room-kitchen": ("Kitchen", "vacuum", "standard"),
    "room-study": ("Study", "mop", "quick"),
    "room-hall": ("Hall", "vacuum", "heavy_duty"),
}


def _area(area_id, name, mode="vacuum", coverage="standard"):
    return {
        "kind": "area",
        "area_id": area_id,
        "name": name,
        "cleaning_mode": mode,
        "coverage_setting": coverage,
        "fingerprint": FINGERPRINT,
    }


RUG = _area("area-rug", "Rug")
MAT = _area("area-mat", "Mat", "mop", "quick")


def _room(room_id):
    return {"kind": "room", "room_id": room_id}


def _checkpoint(entries, *, rooms=None, **fields):
    """A run's checkpoint whose rooms are the room entries, in their order."""
    room_ids = rooms or [entry["room_id"] for entry in entries if "room_id" in entry]
    return RecoveryCheckpoint.parse(
        {
            "rooms": [
                {
                    "room_id": room_id,
                    "name": ROOMS[room_id][0],
                    "cleaning_mode": ROOMS[room_id][1],
                    "coverage_setting": ROOMS[room_id][2],
                }
                for room_id in room_ids
            ],
            "entries": entries,
            **fields,
        }
    )


def _floor_room(protocol_id, name, room_id):
    return Room(
        room_id, name, protocol_id, bytes.fromhex(protocol_id.replace("-", "")), ()
    )


def _runtime(checkpoint, *, current_area="Rug", queue=None, skipped=(), left=()):
    floor = SimpleNamespace(
        mission_id=1,
        partition_id_wire=b"floor",
        partition_protocol_id="floor",
        rooms=[
            _floor_room(KITCHEN_ID, "Kitchen", "room-kitchen"),
            _floor_room(STUDY_ID, "Study", "room-study"),
            _floor_room(HALL_ID, "Hall", "room-hall"),
        ],
    )
    operational = SimpleNamespace(
        cleaning=True,
        current_area=current_area,
        native_session_activity=lambda: True,
    )
    run = SimpleNamespace(
        run_id="run-1",
        live_checkpoint=checkpoint,
        skipped_room_ids=frozenset(skipped),
        rooms_left=RoomsLeft("session", dict.fromkeys(left)) if left else None,
    )
    history = SimpleNamespace(running_run=lambda _serial: run)
    editor = SimpleNamespace(
        run=SimpleNamespace(
            run_id=run.run_id, progress=SimpleNamespace(checkpoint=checkpoint)
        )
    )
    actor = SimpleNamespace(queue_editor=editor)
    return SimpleNamespace(
        session=SimpleNamespace(
            floor=SimpleNamespace(value=floor),
            info=SimpleNamespace(serial_number="private-serial"),
            state=SimpleNamespace(value=SimpleNamespace(operational=operational)),
        ),
        slam_map=SimpleNamespace(floor_plan_is_current=lambda _floor: True),
        cleaning_plans=SimpleNamespace(
            history=history, control=SimpleNamespace(actor=lambda _serial: actor)
        ),
        client=SimpleNamespace(async_get_active_queue=AsyncMock(return_value=queue)),
    )


async def _read(monkeypatch, runtime):
    monkeypatch.setattr(
        "custom_components.matic_robot.queue_view.runtime_for_entry",
        lambda *_: runtime,
    )
    request = make_mocked_request("GET", "/queue", app={KEY_HASS: SimpleNamespace()})
    request["hass_user"] = SimpleNamespace(is_admin=True)
    response = await MaticQueueView().get(request, "entry-1")
    assert "private-serial" not in response.text
    return json.loads(response.body)


def _rows(body):
    return [
        (step["kind"], step["id"], step["position"], step["source"])
        for step in body["steps"]
    ]


async def test_an_area_being_cleaned_leads_the_run_without_a_robot_read(monkeypatch):
    checkpoint = _checkpoint(
        [_room("room-kitchen"), RUG, _room("room-study"), MAT], leg_index=1
    )
    runtime = _runtime(checkpoint)

    body = await _read(monkeypatch, runtime)

    assert body["source"] == "executor"
    assert body["current_room_id"] is None
    assert _rows(body) == [
        ("area", "area-rug", "current", "executor"),
        ("room", "room-study", "waiting", "executor"),
        ("area", "area-mat", "waiting", "executor"),
    ]
    assert body["steps"][0]["name"] == "Rug"
    assert body["steps"][2]["cleaning_mode"] == "mop"
    assert body["steps"][2]["coverage_setting"] == "quick"
    assert body["areas"] == [
        {
            "id": "area-rug",
            "name": "Rug",
            "cleaning_mode": "vacuum",
            "coverage_setting": "standard",
        },
        {
            "id": "area-mat",
            "name": "Mat",
            "cleaning_mode": "mop",
            "coverage_setting": "quick",
        },
    ]
    runtime.client.async_get_active_queue.assert_not_awaited()


@pytest.mark.parametrize("ended", ["finished_area_legs", "skipped_area_legs"])
async def test_an_ended_area_is_left_out_while_the_run_moves_on(monkeypatch, ended):
    checkpoint = _checkpoint([RUG, _room("room-study")], leg_index=0, **{ended: [0]})

    body = await _read(monkeypatch, _runtime(checkpoint))

    assert body["source"] == "executor"
    assert _rows(body) == [("room", "room-study", "waiting", "executor")]


async def test_the_last_area_ended_leaves_nothing_to_show(monkeypatch):
    checkpoint = _checkpoint(
        [_room("room-kitchen"), RUG], leg_index=1, finished_area_legs=[1]
    )

    body = await _read(monkeypatch, _runtime(checkpoint))

    assert body["source"] == "unavailable"
    assert body["steps"] == []
    assert [area["id"] for area in body["areas"]] == ["area-rug"]


async def test_the_robot_queue_leads_and_later_parts_follow(monkeypatch):
    checkpoint = _checkpoint(
        [_room("room-kitchen"), RUG, _room("room-study"), RUG],
        leg_index=0,
        room_leg_breaks=["room-kitchen"],
    )
    queue = QueueSnapshot(
        current_region_id=KITCHEN_ID,
        rooms=(QueueRoom(KITCHEN_ID, CleaningMode.VACUUM, CoverageSetting.QUICK),),
    )
    runtime = _runtime(checkpoint, current_area="Kitchen", queue=queue)

    body = await _read(monkeypatch, runtime)

    assert body["source"] == "robot"
    assert body["current_room_id"] == "room-kitchen"
    assert _rows(body) == [
        ("room", "room-kitchen", "current", "robot"),
        ("area", "area-rug", "waiting", "executor"),
        ("room", "room-study", "waiting", "executor"),
        ("area", "area-rug", "waiting", "executor"),
    ]
    # The robot's own settings, not the plan's, for the part it is on.
    assert body["steps"][0]["coverage_setting"] == "quick"
    assert [area["id"] for area in body["areas"]] == ["area-rug"]


async def test_only_the_current_room_and_later_legs_are_known_when_the_robot_read_fails(
    monkeypatch,
):
    checkpoint = _checkpoint(
        [_room("room-kitchen"), _room("room-hall"), MAT, _room("room-study")],
        leg_index=0,
        settled_room_ids=["room-hall"],
    )
    runtime = _runtime(checkpoint, current_area="Kitchen")

    body = await _read(monkeypatch, runtime)

    assert body["source"] == "current_room"
    assert _rows(body) == [
        ("room", "room-kitchen", "current", "current_room"),
        ("area", "area-mat", "waiting", "executor"),
        ("room", "room-study", "waiting", "executor"),
    ]


async def test_a_current_room_outside_the_part_keeps_later_parts(monkeypatch):
    checkpoint = _checkpoint([_room("room-kitchen"), RUG], leg_index=0)
    runtime = _runtime(checkpoint, current_area="Hall")

    body = await _read(monkeypatch, runtime)

    assert body["source"] == "current_room"
    assert _rows(body) == [
        ("room", "room-hall", "current", "current_room"),
        ("area", "area-rug", "waiting", "executor"),
    ]


async def test_a_run_that_reaches_an_area_during_the_read_is_withheld(monkeypatch):
    entries = [_room("room-kitchen"), RUG]
    before = _checkpoint(entries, leg_index=0)
    after = _checkpoint(entries, leg_index=1, completed_room_ids=["room-kitchen"])
    runtime = _runtime(before, current_area="Kitchen")
    actor = runtime.cleaning_plans.control.actor("private-serial")

    async def area_starts(_floor):
        actor.queue_editor.run.progress.checkpoint = after

    runtime.client.async_get_active_queue.side_effect = area_starts

    body = await _read(monkeypatch, runtime)

    assert body["source"] == "unavailable"
    assert body["steps"] == []
    assert _past(body) == [("room", "room-kitchen", True)]


def _past(body):
    return [(item["kind"], item["id"], item["confirmed"]) for item in body["past"]]


async def test_an_area_the_robot_gave_up_is_not_listed_as_done(monkeypatch):
    checkpoint = _checkpoint(
        [RUG, MAT, _room("room-study")],
        leg_index=2,
        finished_area_legs=[0, 1],
        uncleaned_area_legs=[0],
    )
    body = await _read(monkeypatch, _runtime(checkpoint))

    assert _past(body) == [("area", "area-mat", True)]


async def test_what_the_run_is_past_stays_listed(monkeypatch):
    checkpoint = _checkpoint(
        [_room("room-kitchen"), RUG, MAT, _room("room-study"), _room("room-hall")],
        leg_index=3,
        completed_room_ids=["room-kitchen"],
        finished_area_legs=[1, 2],
        skipped_area_legs=[2],
    )
    queue = QueueSnapshot(
        current_region_id=HALL_ID,
        rooms=(QueueRoom(HALL_ID, CleaningMode.VACUUM, CoverageSetting.QUICK),),
    )
    runtime = _runtime(checkpoint, current_area="Hall", queue=queue)

    body = await _read(monkeypatch, runtime)

    # The skipped area is not done, and the robot dropped Study before the run
    # had a result for it.
    assert _past(body) == [
        ("room", "room-kitchen", True),
        ("area", "area-rug", True),
        ("room", "room-study", False),
    ]
    assert body["past"][0] == {
        "kind": "room",
        "id": "room-kitchen",
        "name": "Kitchen",
        "confirmed": True,
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
    }


@pytest.mark.parametrize("cleaned", [False, True])
async def test_a_room_after_the_current_one_waits_until_the_robot_cleaned_it(
    monkeypatch, cleaned
):
    """A clean paused right after its start can leave its next rooms out."""
    checkpoint = _checkpoint(
        [_room("room-kitchen"), _room("room-study"), _room("room-hall"), RUG],
        leg_index=0,
    )
    queue = QueueSnapshot(
        current_region_id=STUDY_ID,
        rooms=(QueueRoom(STUDY_ID, CleaningMode.VACUUM, CoverageSetting.QUICK),),
        cleaned=frozenset({HALL_ID, "not-on-this-map"} if cleaned else ()),
    )

    body = await _read(
        monkeypatch, _runtime(checkpoint, current_area="Study", queue=queue)
    )

    before = ("room", "room-kitchen", False)
    assert _past(body) == (
        [before, ("room", "room-hall", False)] if cleaned else [before]
    )
    hall = [("room", "room-hall", "waiting", "executor")]
    assert _rows(body) == [
        ("room", "room-study", "current", "robot"),
        *([] if cleaned else hall),
        ("area", "area-rug", "waiting", "executor"),
    ]


@pytest.mark.parametrize("readded", [False, True])
async def test_a_room_skipped_in_the_current_part_is_left_out(monkeypatch, readded):
    checkpoint = _checkpoint(
        [_room("room-kitchen"), _room("room-study"), _room("room-hall")], leg_index=0
    )
    queued = [HALL_ID, STUDY_ID] if readded else [HALL_ID]
    queue = QueueSnapshot(
        current_region_id=HALL_ID,
        rooms=tuple(
            QueueRoom(region, CleaningMode.VACUUM, CoverageSetting.QUICK)
            for region in queued
        ),
    )
    runtime = _runtime(
        checkpoint, current_area="Hall", queue=queue, skipped=["room-study"]
    )

    body = await _read(monkeypatch, runtime)

    # Kitchen left the robot's queue on its own, so it still waits for a result.
    assert _past(body) == [("room", "room-kitchen", False)]
    assert [step["id"] for step in body["steps"]] == (
        ["room-hall", "room-study"] if readded else ["room-hall"]
    )


async def test_finished_rooms_stay_while_the_current_room_is_unclear(monkeypatch):
    checkpoint = _checkpoint(
        [_room("room-kitchen"), _room("room-hall")],
        leg_index=0,
        completed_room_ids=["room-kitchen"],
    )

    body = await _read(monkeypatch, _runtime(checkpoint, current_area="Porch"))

    assert (body["source"], body["steps"]) == ("unavailable", [])
    assert _past(body) == [("room", "room-kitchen", True)]


@pytest.mark.parametrize("current_area", ["Porch", "Study"])
async def test_the_list_names_the_queued_room_while_the_robot_drives_elsewhere(
    monkeypatch, current_area
):
    checkpoint = _checkpoint(
        [_room("room-kitchen"), _room("room-hall")],
        leg_index=0,
        completed_room_ids=["room-kitchen"],
    )
    queue = QueueSnapshot(
        current_region_id=HALL_ID,
        rooms=(QueueRoom(HALL_ID, CleaningMode.VACUUM, CoverageSetting.QUICK),),
    )

    body = await _read(
        monkeypatch, _runtime(checkpoint, current_area=current_area, queue=queue)
    )

    assert body["current_room_id"] == "room-hall"
    assert _rows(body) == [("room", "room-hall", "current", "robot")]
    assert _past(body) == [("room", "room-kitchen", True)]


async def test_an_unread_robot_queue_reports_no_room_as_left(monkeypatch):
    checkpoint = _checkpoint(
        [_room("room-kitchen"), _room("room-hall")],
        leg_index=0,
        completed_room_ids=["room-kitchen"],
    )

    body = await _read(monkeypatch, _runtime(checkpoint, current_area="Hall"))

    assert body["source"] == "current_room"
    assert _past(body) == [("room", "room-kitchen", True)]


@pytest.mark.parametrize(
    ("current_area", "source"), [("Hall", "current_room"), ("Porch", "unavailable")]
)
async def test_an_unread_robot_queue_keeps_the_rooms_the_run_saw_it_leave(
    monkeypatch, current_area, source
):
    checkpoint = _checkpoint(
        [_room("room-kitchen"), _room("room-study"), _room("room-hall"), RUG],
        leg_index=0,
    )
    left = ["Kitchen", "Study", "Gone", *(["Hall"] if current_area == "Hall" else [])]
    runtime = _runtime(
        checkpoint, current_area=current_area, skipped=["room-study"], left=left
    )

    body = await _read(monkeypatch, runtime)

    # Study was skipped, "Gone" isn't on this map, and Hall is being cleaned again.
    assert body["source"] == source
    assert _past(body) == [("room", "room-kitchen", False)]


async def test_a_current_room_outside_the_part_keeps_the_rooms_left(monkeypatch):
    checkpoint = _checkpoint([_room("room-kitchen"), _room("room-hall")], leg_index=0)
    runtime = _runtime(checkpoint, current_area="Study", left=["Kitchen"])

    body = await _read(monkeypatch, runtime)

    assert [step["id"] for step in body["steps"]] == ["room-study"]
    assert _past(body) == [("room", "room-kitchen", False)]


def test_later_rooms_keep_their_plan_name_and_known_settings_only():
    checkpoint = RecoveryCheckpoint.parse(
        {
            "rooms": [
                {
                    "room_id": "room-kitchen",
                    "name": "Kitchen",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                },
                {
                    "room_id": "room-gone",
                    "name": "Old name",
                    "cleaning_mode": "steam",
                    "coverage_setting": "deep",
                },
            ],
            "entries": [_room("room-kitchen"), RUG, _room("room-gone")],
            "leg_index": 0,
        }
    )

    steps = run_steps(checkpoint, {"room-kitchen": "Kitchen"})

    assert steps is not None
    assert [room.room_id for room in steps.rooms] == ["room-kitchen"]
    assert steps.later[1]["name"] == "Old name"
    assert steps.later[1]["cleaning_mode"] is None
    assert steps.later[1]["coverage_setting"] is None


def test_a_leg_index_past_the_last_leg_leaves_nothing_after_it():
    steps = run_steps(_checkpoint([_room("room-kitchen"), RUG], leg_index=2), {})

    assert steps is not None
    assert (steps.rooms, steps.on_area, steps.later) == ((), False, ())


def test_a_checkpoint_without_a_leg_index_lists_its_unfinished_rooms():
    checkpoint = _checkpoint(
        [_room("room-kitchen"), _room("room-study")],
        completed_room_ids=["room-kitchen"],
    )

    steps = run_steps(checkpoint, {})

    assert steps is not None
    assert [room.room_id for room in steps.rooms] == ["room-study"]
    assert (steps.later, steps.areas) == ((), ())
    assert [item["id"] for item in steps.past] == ["room-kitchen"]


@pytest.mark.parametrize(
    "entries",
    [
        [_room("room-kitchen"), {"kind": "area", "area_id": "area-rug"}],
        [_room("room-study")],
    ],
    ids=["malformed-area", "rooms-out-of-order"],
)
def test_an_unreadable_run_has_no_steps(entries):
    checkpoint = _checkpoint(entries, rooms=["room-kitchen"], leg_index=0)

    assert run_steps(checkpoint, {}) is None
    assert run_steps(None, {}) is None
