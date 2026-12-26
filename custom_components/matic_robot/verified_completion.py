"""One verified room completion and the stored projections it updates.

A room counts as cleaned when the robot's own history confirms it, during the
run or reconciled afterwards, or when it was finished before a queue change
(`observed_rooms`). Each such room becomes one
`VerifiedCompletion`, and `record_verified_completion` is the only code that
turns it into stored state: the daily-limit receipt, the plan's rotation row,
the room's statistics and the room schedule's cadence credit. The caller runs
it inside the repository commit that saves the result.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any, cast

from homeassistant.util import dt as dt_util

from . import daily_room_limit
from .cadence_accounting import apply_verified_cadence, managed_completion_id
from .plan_model import CleaningRoom, stored_count
from .plan_records import ActivePlan
from .plan_timing import active_elapsed_seconds, record_duration_sample


@dataclass(frozen=True, slots=True)
class VerifiedCompletion:
    """One room the robot's history confirmed clean for a plan run."""

    plan_id: str
    room_id: str
    name: str
    completed_at: str
    # The settings the robot cleaned with: the duration tier and the cadence
    # credit's mode. None when a late native record cannot prove them.
    settings: CleaningRoom | None
    duration_seconds: int | None
    identity: str | None
    run_id: str | None
    session_hash: str | None
    # Names this credit in the schedule's completion ledger: the run, or the
    # dispatch or completion time of a run without an id.
    cadence_key: str
    cadence_state: object
    verified_coverage: str | None
    # Native history can arrive after the room map changed; its cadence credit
    # then needs the schedule's room identity to still match.
    native: bool
    time_unknown: bool = False


def completion_duration(
    duration: int | None,
    active: ActivePlan | None,
    plan_id: str,
    room_id: str,
    now: datetime,
) -> int | None:
    """Prefer native time, then the elapsed time for this active room."""
    if isinstance(duration, int) and not isinstance(duration, bool) and duration > 0:
        return duration
    if active is not None and active.plan_id == plan_id and active.room_id == room_id:
        return active_elapsed_seconds(active, now) or None
    return None


def global_room(robot: dict[str, Any], room_id: str, name: str) -> dict[str, Any]:
    """Return the room's statistics row, created on first use."""
    records = robot["rooms"]
    record = records.get(room_id)
    if not isinstance(record, dict):
        record = {"name": name, "completed_runs": 0}
        records[room_id] = record
    return cast(dict[str, Any], record)


def record_verified_completion(
    robot: dict[str, Any],
    completion: VerifiedCompletion,
    rotation_record: dict[str, Any],
    *,
    now: datetime,
) -> None:
    """Write one verified completion into every projection that counts it."""
    if completion.time_unknown:
        daily_room_limit.record_unknown_completion_time(
            robot, completion.room_id, now=now, session_hash=completion.session_hash
        )
    else:
        daily_room_limit.record_completion(
            robot,
            completion.room_id,
            completion.identity,
            completion.completed_at,
            now=now,
            run_id=completion.run_id,
            session_hash=completion.session_hash,
        )
    duration = completion.duration_seconds
    if duration is not None:
        record_duration_sample(
            rotation_record, completion.settings, duration, completion.completed_at
        )
    else:
        # An older clean's time must not stand beside this one's date.
        rotation_record.pop("last_duration_seconds", None)
    rotation_record["last_completed"] = completion.completed_at
    rotation_record["last_result"] = "completed"
    rotation_record["completed_runs"] = (
        stored_count(rotation_record, "completed_runs") + 1
    )
    room = global_room(robot, completion.room_id, completion.name)
    room["name"] = completion.name
    room["last_completed"] = completion.completed_at
    if duration is not None:
        room["last_duration_seconds"] = duration
    else:
        room.pop("last_duration_seconds", None)
    room["completed_runs"] = stored_count(room, "completed_runs") + 1
    if completion.settings is None:
        return
    apply_verified_cadence(
        robot,
        completion.plan_id,
        completion.settings,
        completion.cadence_state,
        completion_id=managed_completion_id(completion.cadence_key, completion.room_id),
        completed_at=cast(
            datetime, dt_util.parse_datetime(completion.completed_at)
        ).timestamp(),
        current_identity=completion.identity if completion.native else None,
        validate_current_identity=completion.native,
        verified_coverage=completion.verified_coverage,
    )
