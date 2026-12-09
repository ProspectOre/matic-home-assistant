"""What a running plan run's checkpoint says is left, as Home queue steps.

A plan run sends each leg, a group of rooms or one custom area, as a native
mission of its own, so the robot's queue only ever holds the leg it is on.
The legs after it, and the area it is on, come from the run's checkpoint;
nothing here reads the robot.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Literal

from .client import CleaningMode, CoverageSetting
from .map_schema import QueueArea, QueueStep
from .plan_model import AreaLeg, CleaningRoom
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


def run_steps(
    checkpoint: RecoveryCheckpoint | None, room_names: Mapping[str, str]
) -> RunSteps | None:
    """Return a running run's steps, or None when its checkpoint can't be read.

    ``room_names`` gives each room on the current map its name. A checkpoint
    saved without a leg index lists its unfinished rooms as one leg.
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
    if checkpoint.leg_index is None:
        unfinished = tuple(room for room in rooms if room.room_id not in done)
        return RunSteps(unfinished, False, None, (), ())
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
    if isinstance(current, AreaLeg):
        ended = index in checkpoint.finished_area_legs | checkpoint.skipped_area_legs
        area = None if ended else _area_step(current, "current")
        return RunSteps((), True, area, tuple(later), areas)
    unfinished = tuple(room for room in current if room.room_id not in done)
    return RunSteps(unfinished, False, None, tuple(later), areas)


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
