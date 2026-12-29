"""What a running plan run's checkpoint says is left, as Home queue steps.

A plan run sends each leg, a group of rooms or one custom area, as a native
mission of its own, so the robot's queue only ever holds the leg it is on.
The legs after it, and the area it is on, come from the run's checkpoint;
nothing here reads the robot.
"""

from __future__ import annotations

from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass
from typing import Literal

from .client import CleaningMode, CoverageSetting
from .map_schema import QueueArea, QueuePast, QueueStep
from .plan_model import AreaLeg, CleaningRoom, PlanLeg
from .plan_queue import run_queue
from .plan_records import RecoveryCheckpoint


@dataclass(frozen=True, slots=True)
class RunSteps:
    """The part a running run is on, the parts after it, and its areas."""

    # The rooms left in the room leg the run is on, in run order.
    rooms: tuple[CleaningRoom, ...]
    # Whether the run is on a custom area rather than rooms.
    on_area: bool
    # That area, unless it already ended or was skipped.
    area: QueueStep | None
    later: tuple[QueueStep, ...]
    # Every custom area the run still lists, for Clean again.
    areas: tuple[QueueArea, ...]
    # The rooms and areas the run confirmed as cleaned, in run order.
    past: tuple[QueuePast, ...]


def run_steps(
    checkpoint: RecoveryCheckpoint | None,
    room_names: Mapping[str, str],
    skipped: Collection[str] = (),
) -> RunSteps | None:
    """Return a running run's steps, or None when its checkpoint can't be read.

    ``room_names`` gives each room on the current map its name. ``skipped``
    holds the rooms skipped while the robot was on their leg, which the
    checkpoint keeps until the leg settles. A checkpoint saved without a leg
    index lists its unfinished rooms as one leg.
    """
    if checkpoint is None:
        return None
    try:
        rooms = checkpoint.cleaning_rooms()
        queue = run_queue(checkpoint)
        legs = queue.legs() if checkpoint.leg_index is not None else []
        areas = _run_areas(queue.entries)
    except TypeError, ValueError, KeyError:
        return None
    done = checkpoint.completed_room_ids | checkpoint.settled_room_ids
    left = done.union(skipped)
    if checkpoint.leg_index is None:
        unfinished = tuple(room for room in rooms if room.room_id not in left)
        completed = [r for r in rooms if r.room_id in checkpoint.completed_room_ids]
        past = tuple(_past_room(room, room_names, confirmed=True) for room in completed)
        return RunSteps(unfinished, False, None, (), (), past)
    index = checkpoint.leg_index
    current = legs[index] if 0 <= index < len(legs) else []
    later: list[QueueStep] = []
    for leg in legs[index + 1 :]:
        if isinstance(leg, AreaLeg):
            later.append(_area_step(leg, "waiting"))
        else:
            later.extend(
                _room_step(room, room_names, "waiting")
                for room in leg
                if room.room_id not in done
            )
    past = tuple(_past_steps(checkpoint, legs[: index + 1], room_names))
    if isinstance(current, AreaLeg):
        ended = index in checkpoint.finished_area_legs | checkpoint.skipped_area_legs
        area = None if ended else _area_step(current, "current")
        return RunSteps((), True, area, tuple(later), areas, past)
    unfinished = tuple(room for room in current if room.room_id not in left)
    return RunSteps(unfinished, False, None, tuple(later), areas, past)


def unqueued_rooms(
    steps: RunSteps,
    queued: Iterable[QueueStep],
    room_names: Mapping[str, str],
    current_room_id: str,
    cleaned: Collection[str],
) -> tuple[list[QueuePast], list[QueueStep]]:
    """Split the current leg's rooms missing from the robot's queue: past, waiting.

    The robot can drop a room from its queue long before the run can confirm
    it, sometimes only when the whole mission ends. Its queue can also lack a
    room it has yet to reach, as in a clean paused right after its start. So a
    room after the current one is past only once the robot was seen cleaning
    it: ``cleaned`` holds those rooms.
    """
    listed = {step["id"] for step in queued if step["kind"] == "room"}
    past: list[QueuePast] = []
    waiting: list[QueueStep] = []
    reached = False
    for room in steps.rooms:
        reached = reached or room.room_id == current_room_id
        if room.room_id in listed:
            continue
        if reached and room.room_id not in cleaned:
            waiting.append(_room_step(room, room_names, "waiting"))
        else:
            past.append(_past_room(room, room_names, confirmed=False))
    return past, waiting


def left_rooms(
    steps: RunSteps, left: Collection[str], room_names: Mapping[str, str]
) -> list[QueuePast]:
    """Return the current leg's rooms in ``left``, which still wait for a result."""
    return [
        _past_room(room, room_names, confirmed=False)
        for room in steps.rooms
        if room.room_id in left
    ]


def queue_settings(
    cleaning_mode: str, coverage_setting: str
) -> tuple[CleaningMode | None, CoverageSetting | None]:
    """Read stored settings, leaving out a value this version doesn't know."""
    mode = cleaning_mode if cleaning_mode in CleaningMode else None
    coverage = coverage_setting if coverage_setting in CoverageSetting else None
    return (
        CleaningMode(mode) if mode is not None else None,
        CoverageSetting(coverage) if coverage is not None else None,
    )


def _area_step(area: AreaLeg, position: Literal["current", "waiting"]) -> QueueStep:
    mode, coverage = queue_settings(area.cleaning_mode, area.coverage_setting)
    return {
        "kind": "area",
        "id": area.area_id,
        "name": area.name,
        "position": position,
        "source": "executor",
        "cleaning_mode": mode.value if mode else None,
        "coverage_setting": coverage.value if coverage else None,
    }


def _room_step(
    room: CleaningRoom,
    room_names: Mapping[str, str],
    position: Literal["current", "waiting"],
) -> QueueStep:
    mode, coverage = queue_settings(room.cleaning_mode, room.coverage_setting)
    return {
        "kind": "room",
        "id": room.room_id,
        "name": room_names.get(room.room_id, room.name),
        "position": position,
        "source": "executor",
        "cleaning_mode": mode.value if mode else None,
        "coverage_setting": coverage.value if coverage else None,
    }


def _past_steps(
    checkpoint: RecoveryCheckpoint,
    legs: Iterable[PlanLeg],
    room_names: Mapping[str, str],
) -> Iterable[QueuePast]:
    finished = (
        checkpoint.finished_area_legs
        - checkpoint.skipped_area_legs
        - checkpoint.uncleaned_area_legs
    )
    for index, leg in enumerate(legs):
        if not isinstance(leg, AreaLeg):
            for room in leg:
                if room.room_id in checkpoint.completed_room_ids:
                    yield _past_room(room, room_names, confirmed=True)
        elif index in finished:
            step = _area_step(leg, "waiting")
            yield {
                "kind": "area",
                "id": step["id"],
                "name": step["name"],
                "confirmed": True,
                "cleaning_mode": step["cleaning_mode"],
                "coverage_setting": step["coverage_setting"],
            }


def _past_room(
    room: CleaningRoom, room_names: Mapping[str, str], *, confirmed: bool
) -> QueuePast:
    step = _room_step(room, room_names, "waiting")
    return {
        "kind": "room",
        "id": step["id"],
        "name": step["name"],
        "confirmed": confirmed,
        "cleaning_mode": step["cleaning_mode"],
        "coverage_setting": step["coverage_setting"],
    }


def _run_areas(entries: Iterable[Mapping[str, str]]) -> tuple[QueueArea, ...]:
    """Return each custom area in the run's entries once, in run order."""
    areas: dict[str, QueueArea] = {}
    for entry in entries:
        if entry.get("kind") != "area" or entry["area_id"] in areas:
            continue
        mode, coverage = queue_settings(
            entry["cleaning_mode"], entry["coverage_setting"]
        )
        areas[entry["area_id"]] = {
            "id": entry["area_id"],
            "name": entry["name"],
            "cleaning_mode": mode.value if mode else None,
            "coverage_setting": coverage.value if coverage else None,
        }
    return tuple(areas.values())
