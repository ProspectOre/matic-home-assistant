"""Queue changes to a plan run's waiting legs, without Home Assistant."""

from __future__ import annotations

import asyncio
from dataclasses import replace

import pytest

from custom_components.matic_robot.client import QueueAction, QueueChangeError
from custom_components.matic_robot.plan_model import AreaLeg, CleaningRoom
from custom_components.matic_robot.plan_queue import (
    RunQueue,
    area_names,
    edit_run_queue,
    run_queue,
    waiting_room_ids,
)
from custom_components.matic_robot.plan_records import RecoveryCheckpoint
from custom_components.matic_robot.run_machine import (
    HandoffEntered,
    QueueEdited,
    Run,
    RunProgress,
    transition,
)

KITCHEN = CleaningRoom("room-kitchen", "Kitchen", "vacuum", "standard")
STUDY = CleaningRoom("room-study", "Study", "vacuum", "quick")
HALL = CleaningRoom("room-hall", "Hall", "mop", "standard")
FINGERPRINT = "a" * 64


def _area(area_id: str, name: str) -> dict[str, str]:
    return {
        "kind": "area",
        "area_id": area_id,
        "name": name,
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
        "fingerprint": FINGERPRINT,
    }


def _room(room: CleaningRoom) -> dict[str, str]:
    return {"kind": "room", "room_id": room.room_id}


RUG = _area("area-rug", "Rug")
MAT = _area("area-mat", "Mat")


def _queue(*entries: dict[str, str], rooms: tuple[CleaningRoom, ...] = ()) -> RunQueue:
    rooms = rooms or tuple(
        room
        for room in (KITCHEN, STUDY, HALL)
        if {"kind": "room", "room_id": room.room_id} in entries
    )
    return RunQueue(rooms, entries, frozenset(), frozenset())


def _names(queue: RunQueue) -> list[object]:
    return [
        leg.name if isinstance(leg, AreaLeg) else [room.name for room in leg]
        for leg in queue.legs()
    ]


# Kitchen, Rug, Study, Mat: four legs, the run on Kitchen's.
MIXED = _queue(_room(KITCHEN), RUG, _room(STUDY), MAT)


def test_skip_a_waiting_area() -> None:
    edited = edit_run_queue(MIXED, 0, QueueAction.SKIP, "area", "area-rug")

    assert _names(edited) == [["Kitchen"], ["Study"], "Mat"]
    assert edited.dropped_room_ids == frozenset()
    # Kitchen's leg keeps Study out of it.
    assert edited.room_leg_breaks == {"room-kitchen"}


def test_skip_a_room_in_a_later_leg_drops_it() -> None:
    edited = edit_run_queue(MIXED, 1, QueueAction.SKIP, "room", "room-study")

    assert _names(edited) == [["Kitchen"], "Rug", "Mat"]
    assert edited.dropped_room_ids == {"room-study"}
    assert edited.rooms == MIXED.rooms
    assert edited.stored()["dropped_room_ids"] == ["room-study"]


def test_clean_an_area_next() -> None:
    edited = edit_run_queue(MIXED, 0, QueueAction.CLEAN_NEXT, "area", "area-mat")

    assert _names(edited) == [["Kitchen"], "Mat", "Rug", ["Study"]]


def test_clean_a_room_next_reorders_the_rooms() -> None:
    queue = _queue(_room(KITCHEN), RUG, _room(STUDY), _room(HALL))

    edited = edit_run_queue(queue, 0, QueueAction.CLEAN_NEXT, "room", "room-hall")

    assert _names(edited) == [["Kitchen"], ["Hall"], "Rug", ["Study"]]
    assert edited.rooms == (KITCHEN, HALL, STUDY)


def test_a_dropped_room_keeps_its_place_among_reordered_rooms() -> None:
    queue = _queue(_room(KITCHEN), RUG, _room(STUDY), _room(HALL))
    skipped = edit_run_queue(queue, 0, QueueAction.SKIP, "room", "room-study")
    edited = edit_run_queue(skipped, 0, QueueAction.CLEAN_NEXT, "room", "room-hall")

    assert edited.rooms == (KITCHEN, STUDY, HALL)
    assert _names(edited) == [["Kitchen"], ["Hall"], "Rug"]


def test_a_room_moved_next_to_the_running_room_leg_stays_out_of_it() -> None:
    queue = _queue(_room(KITCHEN), RUG, _room(STUDY))

    edited = edit_run_queue(queue, 0, QueueAction.CLEAN_NEXT, "room", "room-study")

    assert _names(edited) == [["Kitchen"], ["Study"], "Rug"]
    assert edited.room_leg_breaks == {"room-kitchen"}


def test_an_area_run_leg_needs_no_break() -> None:
    edited = edit_run_queue(MIXED, 1, QueueAction.SKIP, "room", "room-study")

    assert edited.room_leg_breaks == frozenset()


def test_clean_an_area_again_adds_it_at_the_end() -> None:
    edited = edit_run_queue(MIXED, 2, QueueAction.CLEAN_AGAIN, "area", "area-rug")

    assert _names(edited) == [["Kitchen"], "Rug", ["Study"], "Mat", "Rug"]
    assert edited.entries[-1] == RUG
    # The repeat is an entry of its own: skipping it leaves the first one run.
    again = edit_run_queue(edited, 2, QueueAction.SKIP, "area", "area-rug")
    assert _names(again) == [["Kitchen"], "Rug", ["Study"], "Mat"]


def test_clean_an_area_again_with_other_settings() -> None:
    edited = edit_run_queue(
        MIXED,
        2,
        QueueAction.CLEAN_AGAIN,
        "area",
        "area-rug",
        cleaning_mode="mop",
        coverage_setting="quick",
    )

    leg = edited.legs()[-1]
    assert isinstance(leg, AreaLeg)
    assert (leg.cleaning_mode, leg.coverage_setting) == ("mop", "quick")
    assert edited.legs()[1] == MIXED.legs()[1]


def test_clean_the_area_being_cleaned_again_adds_it_at_the_end() -> None:
    edited = edit_run_queue(MIXED, 1, QueueAction.CLEAN_AGAIN, "area", "area-rug")

    assert _names(edited) == [["Kitchen"], "Rug", ["Study"], "Mat", "Rug"]
    assert edited.legs()[:2] == MIXED.legs()[:2]


@pytest.mark.parametrize(
    ("protected", "action", "kind", "target", "reason"),
    [
        (0, QueueAction.SKIP, "area", "area-other", "area_not_queued"),
        (1, QueueAction.SKIP, "area", "area-rug", "area_running"),
        (2, QueueAction.SKIP, "area", "area-rug", "area_not_queued"),
        (1, QueueAction.CLEAN_NEXT, "area", "area-rug", "area_running"),
        (0, QueueAction.CLEAN_NEXT, "area", "area-rug", "already_next"),
        (0, QueueAction.CLEAN_AGAIN, "area", "area-mat", "area_already_queued"),
        (0, QueueAction.CLEAN_AGAIN, "area", "area-other", "area_not_queued"),
        (0, QueueAction.SKIP, "room", "room-kitchen", "room_not_queued"),
        (2, QueueAction.CLEAN_NEXT, "room", "room-study", "room_not_queued"),
        (0, QueueAction.CLEAN_AGAIN, "room", "room-study", "room_already_queued"),
        (2, QueueAction.CLEAN_AGAIN, "room", "room-study", "room_not_queued"),
        (4, QueueAction.SKIP, "area", "area-mat", "no_clean_running"),
        (-1, QueueAction.SKIP, "area", "area-mat", "no_clean_running"),
    ],
    ids=lambda value: str(value),
)
def test_refusals(protected, action, kind, target, reason) -> None:
    with pytest.raises(QueueChangeError) as raised:
        edit_run_queue(MIXED, protected, action, kind, target)

    assert raised.value.reason == reason


def test_ending_after_the_current_room_is_not_a_leg_change() -> None:
    with pytest.raises(ValueError, match="unsupported"):
        edit_run_queue(MIXED, 0, QueueAction.END_AFTER_CURRENT, "area", "area-rug")


def test_waiting_rooms_and_area_names() -> None:
    assert waiting_room_ids(MIXED, 0) == {"room-study"}
    assert waiting_room_ids(MIXED, 2) == frozenset()
    assert area_names(MIXED) == {"area-rug": "Rug", "area-mat": "Mat"}


def _checkpoint(**fields: object) -> RecoveryCheckpoint:
    return RecoveryCheckpoint.parse(
        {
            "rooms": [
                {
                    "room_id": room.room_id,
                    "name": room.name,
                    "cleaning_mode": room.cleaning_mode,
                    "coverage_setting": room.coverage_setting,
                }
                for room in (KITCHEN, STUDY, HALL)
            ],
            **fields,
        }
    )


def test_a_run_without_entries_gets_one_per_room() -> None:
    queue = run_queue(_checkpoint(room_leg_breaks=["room-kitchen"]))

    assert queue.entries == tuple(_room(room) for room in (KITCHEN, STUDY, HALL))
    assert _names(queue) == [["Kitchen"], ["Study", "Hall"]]
    edited = edit_run_queue(queue, 0, QueueAction.SKIP, "room", "room-hall")
    assert _names(edited) == [["Kitchen"], ["Study"]]


def test_a_checkpoint_rebuilds_the_edited_legs() -> None:
    queue = run_queue(_checkpoint(entries=[_room(KITCHEN), RUG, _room(STUDY)]))
    queue = replace(queue, rooms=(KITCHEN, STUDY))
    edited = edit_run_queue(queue, 0, QueueAction.SKIP, "room", "room-study")

    run, write = transition(Run(), QueueEdited(edited, "room-study"))

    assert run.settled_room_ids == {"room-study"}
    assert write.save is False
    rebuilt = write.applied(_checkpoint())
    assert rebuilt.dropped_room_ids == {"room-study"}
    assert rebuilt.settled_room_ids == {"room-study"}
    assert [
        leg.name if isinstance(leg, AreaLeg) else [room.name for room in leg]
        for leg in rebuilt.legs()
    ] == [["Kitchen"], "Rug"]


def test_an_area_edit_settles_no_room() -> None:
    edited = edit_run_queue(MIXED, 0, QueueAction.SKIP, "area", "area-rug")

    run, write = transition(Run(), QueueEdited(edited))

    assert run == Run()
    assert "settled_room_ids" not in write.fields


@pytest.mark.parametrize(
    "entries", [[_room(KITCHEN), "damaged"], {"kind": "room"}], ids=["item", "list"]
)
def test_damaged_entries_are_refused(entries) -> None:
    with pytest.raises(ValueError, match="invalid"):
        run_queue(_checkpoint(entries=entries))


async def test_a_waiting_save_stores_the_newest_checkpoint() -> None:
    saved: list[object] = []

    async def save(checkpoint) -> None:
        saved.append(checkpoint.get("leg_index"))

    progress = RunProgress(Run(), _checkpoint(), save)
    async with progress.lock:
        pending = asyncio.create_task(progress.advance(HandoffEntered(1)))
        await asyncio.sleep(0)
        # A queue change moves the run on while the save waits for the lock.
        progress.apply(HandoffEntered(2))
    await pending

    assert saved == [2]
