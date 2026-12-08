"""Queue changes to the legs of a plan run that have not started.

Each custom area in a plan run is a native mission of its own, and so is each
leg of rooms, so skipping, bringing forward or repeating an area, or a room in
a later leg, changes the run's remaining legs rather than the robot's queue.
The legs up to the protected one, the leg running or about to start, keep
their order, contents and indices. Nothing here sends a robot command.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass, replace
from typing import Any, Literal

from .client import QueueAction, QueueChangeError
from .plan_model import AreaLeg, CleaningRoom, PlanLeg, plan_legs
from .plan_records import RecoveryCheckpoint

type QueueTargetKind = Literal["room", "area"]


@dataclass(frozen=True, slots=True)
class RunQueue:
    """What a run's legs are built from, as its checkpoint stores it."""

    rooms: tuple[CleaningRoom, ...]
    # Run entries in order; a run saved without entries gets one per room.
    entries: tuple[Mapping[str, str], ...]
    room_leg_breaks: frozenset[str]
    dropped_room_ids: frozenset[str]
    single_room_missions: bool = False

    def legs(self) -> list[PlanLeg]:
        """Return the legs these entries run as."""
        return plan_legs(
            self.rooms,
            list(self.entries),
            single_room_missions=self.single_room_missions,
            room_leg_breaks=self.room_leg_breaks,
            dropped_room_ids=self.dropped_room_ids,
        )

    def stored(self) -> dict[str, Any]:
        """Return the checkpoint fields that hold this queue."""
        return {
            "rooms": [asdict(room) for room in self.rooms],
            "entries": [dict(entry) for entry in self.entries],
            "room_leg_breaks": sorted(self.room_leg_breaks),
            "dropped_room_ids": sorted(self.dropped_room_ids),
        }


def run_queue(checkpoint: RecoveryCheckpoint) -> RunQueue:
    """Read a running run's queue; raises when its rooms or entries are malformed."""
    rooms = tuple(checkpoint.cleaning_rooms())
    entries = checkpoint.entries
    if entries is None:
        entries = [
            {"kind": "room", "room_id": room.room_id}
            for room in rooms
            if room.room_id not in checkpoint.dropped_room_ids
        ]
    if not isinstance(entries, list) or not all(
        isinstance(entry, Mapping) for entry in entries
    ):
        raise ValueError("run entries are invalid")
    return RunQueue(
        rooms,
        tuple(dict(entry) for entry in entries),
        checkpoint.room_leg_breaks,
        checkpoint.dropped_room_ids,
        checkpoint.single_room_missions,
    )


def waiting_room_ids(queue: RunQueue, protected: int) -> frozenset[str]:
    """Return the rooms in legs after the protected leg."""
    return frozenset(
        room.room_id
        for leg in queue.legs()[protected + 1 :]
        if isinstance(leg, list)
        for room in leg
    )


def area_names(queue: RunQueue) -> dict[str, str]:
    """Return each custom area in the run's entries by ID, with its name."""
    return {
        entry["area_id"]: entry["name"]
        for entry in queue.entries
        if entry.get("kind") == "area"
    }


def edit_run_queue(
    queue: RunQueue,
    protected: int,
    action: QueueAction,
    kind: QueueTargetKind,
    target_id: str,
    *,
    cleaning_mode: str | None = None,
    coverage_setting: str | None = None,
) -> RunQueue:
    """Apply one queue change to the legs after ``protected``.

    Skip drops the target's first waiting entry, and a dropped room leaves
    the legs. Clean next moves it to the start of the waiting entries. Clean
    again adds an area that already ran or was refused at the end, with
    ``cleaning_mode`` and ``coverage_setting`` or else the area's own; a room
    is cleaned again only through the robot's own queue. Raises
    QueueChangeError with the reason the change cannot be made.
    """
    legs = queue.legs()
    if not 0 <= protected < len(legs):
        raise QueueChangeError("no_clean_running")
    running = legs[protected]
    start = sum(
        1 if isinstance(leg, AreaLeg) else len(leg) for leg in legs[: protected + 1]
    )
    head, waiting = list(queue.entries[:start]), list(queue.entries[start:])
    key = "room_id" if kind == "room" else "area_id"
    found = [
        index
        for index, entry in enumerate(waiting)
        if entry.get("kind") == kind and entry.get(key) == target_id
    ]
    dropped = queue.dropped_room_ids
    if action is QueueAction.CLEAN_AGAIN:
        if found:
            raise QueueChangeError(f"{kind}_already_queued")
        waiting.append(_repeated_area(queue, running, kind, target_id))
        waiting[-1] = {
            **waiting[-1],
            "cleaning_mode": cleaning_mode or waiting[-1]["cleaning_mode"],
            "coverage_setting": coverage_setting or waiting[-1]["coverage_setting"],
        }
    elif not found:
        raise QueueChangeError(_not_waiting(running, kind, target_id))
    elif action is QueueAction.SKIP:
        del waiting[found[0]]
        if kind == "room":
            dropped = dropped | {target_id}
    elif action is QueueAction.CLEAN_NEXT:
        if found[0] == 0:
            raise QueueChangeError("already_next")
        waiting.insert(0, waiting.pop(found[0]))
    else:
        raise ValueError(f"unsupported queue change: {action}")
    edited = replace(
        queue,
        rooms=_reordered_rooms(queue.rooms, [*head, *waiting], dropped),
        entries=(*head, *waiting),
        dropped_room_ids=dropped,
    )
    if edited.legs()[: protected + 1] != legs[: protected + 1]:
        # Rooms that now follow the protected room leg would merge into it.
        assert isinstance(running, list)
        edited = replace(
            edited, room_leg_breaks=edited.room_leg_breaks | {running[-1].room_id}
        )
    assert edited.legs()[: protected + 1] == legs[: protected + 1]
    return edited


def _not_waiting(running: PlanLeg, kind: QueueTargetKind, target_id: str) -> str:
    """Name why a target with no waiting entry can't be skipped or moved."""
    if kind == "area" and isinstance(running, AreaLeg) and running.area_id == target_id:
        return "area_running"
    return f"{kind}_not_queued"


def _repeated_area(
    queue: RunQueue, running: PlanLeg, kind: QueueTargetKind, target_id: str
) -> Mapping[str, str]:
    """Return the entry of an area this run already reached, to run once more."""
    if kind == "room":
        raise QueueChangeError("room_not_queued")
    if isinstance(running, AreaLeg) and running.area_id == target_id:
        raise QueueChangeError("area_running")
    for entry in queue.entries:
        if entry.get("kind") == "area" and entry.get("area_id") == target_id:
            return entry
    raise QueueChangeError("area_not_queued")


def _reordered_rooms(
    rooms: Sequence[CleaningRoom],
    entries: Sequence[Mapping[str, str]],
    dropped: frozenset[str],
) -> tuple[CleaningRoom, ...]:
    """Put the kept rooms in entry order; dropped rooms keep their places."""
    by_id = {room.room_id: room for room in rooms}
    kept = iter(
        by_id[entry["room_id"]] for entry in entries if entry.get("kind") == "room"
    )
    return tuple(room if room.room_id in dropped else next(kept) for room in rooms)
