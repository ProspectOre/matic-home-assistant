"""Privacy-safe queue ordering decoded from the robot's current coverage plan."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from hashlib import blake2s
from secrets import token_bytes

from google.protobuf.message import DecodeError

from .commands import CleaningMode, CoverageSetting
from .coverage_goals import CoveragePlanGoal, coverage_plan_goals, queue_start_index

_MODE_BY_CODE = {0: CleaningMode.VACUUM, 1: CleaningMode.MOP}
_SETTING_BY_CODE = {
    0: CoverageSetting.HEAVY_DUTY,
    1: CoverageSetting.OPTIMAL,
    2: CoverageSetting.QUICK,
}


@dataclass(frozen=True, slots=True)
class QueueRoom:
    """One confirmed visit in the robot's queue, without native goal IDs."""

    region_id: str
    cleaning_mode: CleaningMode | None
    coverage_setting: CoverageSetting | None


@dataclass(frozen=True, slots=True)
class QueueSnapshot:
    """The current visit and ordered remaining room visits."""

    current_region_id: str
    rooms: tuple[QueueRoom, ...]
    # The rooms the robot was seen cleaning in this clean.
    cleaned: frozenset[str] = frozenset()
    session_tag: str = field(default="", compare=False, repr=False)


_SALT = token_bytes(32)


def queue_session_tag(identity: bytes) -> str:
    """Bind a read to a native clean without passing its private key to the UI."""
    return blake2s(identity, key=_SALT).hexdigest()


def decode_queue_snapshot(payload: bytes, *, current_region_id: str) -> QueueSnapshot:
    """Decode only the active room suffix and its known per-room settings."""
    goals = coverage_plan_goals(payload)
    start = queue_start_index(goals, current_region_id)
    visits = _visits(goals[start:])
    return QueueSnapshot(
        current_region_id=current_region_id,
        rooms=tuple(
            QueueRoom(region, *_room_settings(visit)) for region, visit in visits
        ),
    )


def _visits(
    goals: Sequence[CoveragePlanGoal],
) -> list[tuple[str, list[CoveragePlanGoal]]]:
    visits: list[tuple[str, list[CoveragePlanGoal]]] = []
    for goal in goals:
        if visits and visits[-1][0] == goal.region_id:
            visits[-1][1].append(goal)
        else:
            visits.append((goal.region_id, [goal]))
    if not visits:
        raise DecodeError("coverage plan has no remaining room visits")
    return visits


def _room_settings(
    goals: Sequence[CoveragePlanGoal],
) -> tuple[CleaningMode | None, CoverageSetting | None]:
    modes = {goal.signature[3] for goal in goals}
    mode_values = {_MODE_BY_CODE[mode] for mode in modes if mode in _MODE_BY_CODE}
    mode = (
        CleaningMode.BOTH
        if len(mode_values) == len(modes)
        and mode_values == {CleaningMode.VACUUM, CleaningMode.MOP}
        else next(iter(mode_values))
        if len(mode_values) == 1 and len(mode_values) == len(modes)
        else None
    )
    setting_codes = {goal.signature[1] for goal in goals}
    setting_values = {
        _SETTING_BY_CODE[setting]
        for setting in setting_codes
        if setting in _SETTING_BY_CODE
    }
    setting = (
        next(iter(setting_values))
        if len(setting_values) == 1 and len(setting_values) == len(setting_codes)
        else None
    )
    return mode, setting
