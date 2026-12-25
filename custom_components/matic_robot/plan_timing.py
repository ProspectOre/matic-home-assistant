"""Bounded completion-duration history and active cleaning time."""

from __future__ import annotations

import math
from collections.abc import Mapping
from dataclasses import asdict
from datetime import datetime
from statistics import median
from typing import Any

from homeassistant.util import dt as dt_util

from .client import CleaningMode, CoverageSetting
from .plan_model import CleaningRoom, stored_count
from .plan_records import ActivePlan

DURATION_HISTORY_MAX_SAMPLES = 7

DURATION_CONFIDENCE_MIN_SAMPLES = 3

DURATION_PROFILE_KEYS = tuple(
    f"{mode}:{coverage}" for mode in CleaningMode for coverage in CoverageSetting
)

ROTATION_FUTURE_TOLERANCE_SECONDS = 24 * 60 * 60


def admit_room_settings(record: dict[str, Any], room: CleaningRoom | None) -> None:
    """Select an exact settings tier without discarding other successful tiers."""
    record["duration_profiles"] = duration_profiles(record)
    if room is None or any(
        record.get(key) != getattr(room, key)
        for key in ("cleaning_mode", "coverage_setting")
    ):
        for key in (
            "last_duration_seconds",
            "average_duration_seconds",
            "duration_samples",
            "duration_history_seconds",
            "last_cancelled_duration_seconds",
            "last_unverified_duration_seconds",
        ):
            record.pop(key, None)
    if room is None:
        record.pop("cleaning_mode", None)
        record.pop("coverage_setting", None)
    else:
        record["cleaning_mode"] = room.cleaning_mode
        record["coverage_setting"] = room.coverage_setting
    _project_duration_profile(record)


def latest_timestamp_value(
    *values: object, now: datetime | None = None
) -> tuple[float, str] | None:
    """Return the latest trusted timestamp and its original ISO value."""
    reference = now or dt_util.utcnow()
    future_limit = reference.timestamp() + ROTATION_FUTURE_TOLERANCE_SECONDS
    timestamps: list[tuple[float, str]] = []
    for value in values:
        if not isinstance(value, str):
            continue
        parsed = dt_util.parse_datetime(value)
        if parsed is None or parsed.tzinfo is None:
            continue
        try:
            timestamp = parsed.timestamp()
        except OverflowError, OSError, ValueError:
            continue
        if math.isfinite(timestamp) and timestamp <= future_limit:
            timestamps.append((timestamp, value))
    return max(timestamps, key=lambda item: item[0], default=None)


def latest_timestamp(*values: object, now: datetime | None = None) -> float | None:
    """Return the latest trusted timezone-aware room-history timestamp."""
    latest = latest_timestamp_value(*values, now=now)
    return latest[0] if latest is not None else None


def active_elapsed_seconds(active: ActivePlan, now: datetime) -> int:
    """Return elapsed cleaning time while excluding closed suspension segments."""
    elapsed = float(active.elapsed_seconds)
    if active.segment_started is not None:
        parsed = dt_util.parse_datetime(active.segment_started)
        if parsed is not None and parsed.tzinfo is not None:
            segment_elapsed = (now - parsed).total_seconds()
            elapsed += max(0.0, segment_elapsed)
    return max(0, math.floor(elapsed))


def carry_room_clock(
    rooms: dict[str, Any],
    previous: ActivePlan | None,
    room_id: str,
    run_id: str | None,
) -> dict[str, Any]:
    """Keep each room's cleaning time while the robot moves between rooms.

    The robot names the room it is in, and it can cross another room's
    doorway and come back. Leaving a room keeps its time in that room's
    record for this run; re-entering it in the same run returns that time.
    """
    if (
        previous is not None
        and run_id is not None
        and previous.run_id == run_id
        and previous.room_id not in (None, room_id)
        and previous.cleaning_started is not None
        and isinstance(left := rooms.get(previous.room_id), dict)
    ):
        left["run_clock"] = {
            "run_id": run_id,
            "started": previous.started,
            "cleaning_started": previous.cleaning_started,
            "active_elapsed_seconds": active_elapsed_seconds(
                previous, dt_util.utcnow()
            ),
        }
    # The caller has created this room's record.
    record = rooms[room_id]
    clock = record.get("run_clock")
    if run_id is None or not isinstance(clock, dict) or clock.get("run_id") != run_id:
        return {}
    # The room is active again, so its live clock is the only one.
    del record["run_clock"]
    return {key: value for key, value in clock.items() if key != "run_id"}


def _duration_history(record: Mapping[str, Any]) -> list[int]:
    """Return bounded positive successful samples from compatible settings."""
    raw = record.get("duration_history_seconds")
    if isinstance(raw, list):
        history = [
            round(value)
            for value in raw[-DURATION_HISTORY_MAX_SAMPLES:]
            if isinstance(value, int | float)
            and not isinstance(value, bool)
            and math.isfinite(value)
            and value > 0
        ]
        if history:
            return history

    samples = stored_count(record, "duration_samples")
    average = record.get("average_duration_seconds")
    if (
        samples < DURATION_CONFIDENCE_MIN_SAMPLES
        or not isinstance(average, int | float)
        or isinstance(average, bool)
        or not math.isfinite(average)
        or average <= 0
    ):
        return []
    sample_count = min(samples, DURATION_HISTORY_MAX_SAMPLES)
    return [round(average)] * sample_count


def duration_profile_key(record: Mapping[str, Any]) -> str | None:
    """Accept only the finite supported mode/coverage combinations."""
    mode = record.get("cleaning_mode")
    coverage = record.get("coverage_setting")
    if not isinstance(mode, str) or not isinstance(coverage, str):
        return None
    key = f"{mode}:{coverage}"
    return key if key in DURATION_PROFILE_KEYS else None


def duration_profiles(record: Mapping[str, Any]) -> dict[str, dict[str, Any]]:
    """Read bounded tiers, admitting legacy history only before its migration."""
    if "duration_profiles" not in record:
        key = duration_profile_key(record)
        raw: Mapping[str, Any] = {key: record} if key is not None else {}
        legacy = True
    else:
        value = record.get("duration_profiles")
        raw = value if isinstance(value, Mapping) else {}
        legacy = False
    profiles: dict[str, dict[str, Any]] = {}
    for key in DURATION_PROFILE_KEYS:
        profile = raw.get(key)
        if not isinstance(profile, Mapping):
            continue
        # A malformed authoritative profile must not recover samples from its
        # average or the room's obsolete compatibility fields.
        history = _duration_history(
            profile
            if legacy
            else {"duration_history_seconds": profile.get("duration_history_seconds")}
        )
        history = [sample for sample in history if sample > 0]
        if not history:
            continue
        normalized: dict[str, Any] = {
            "duration_history_seconds": history,
            "duration_samples": max(
                len(history), stored_count(profile, "duration_samples")
            ),
        }
        completed = latest_timestamp_value(profile.get("last_completed"))
        if completed is not None:
            normalized["last_completed"] = completed[1]
        profiles[key] = normalized
    return profiles


def normalize_duration_profiles(record: dict[str, Any]) -> bool:
    """Sanitize persisted tiers without inventing history for empty records."""
    if not any(
        key in record
        for key in (
            "duration_profiles",
            "duration_history_seconds",
            "duration_samples",
            "average_duration_seconds",
        )
    ):
        return False
    profiles = duration_profiles(record)
    if record.get("duration_profiles") == profiles:
        return False
    record["duration_profiles"] = profiles
    return True


def _project_duration_profile(record: dict[str, Any]) -> None:
    """Keep legacy estimate fields as a projection of the current exact tier."""
    for name in (
        "duration_history_seconds",
        "average_duration_seconds",
        "duration_samples",
    ):
        record.pop(name, None)
    key = duration_profile_key(record)
    profile = duration_profiles(record).get(key) if key is not None else None
    if profile is not None:
        history = profile["duration_history_seconds"]
        record["duration_history_seconds"] = list(history)
        record["average_duration_seconds"] = round(median(history))
        record["duration_samples"] = profile["duration_samples"]


def record_duration_sample(
    record: dict[str, Any],
    room: CleaningRoom | None,
    duration: int,
    completed_at: str,
) -> None:
    """Add one admitted completion to its tier, never to an active other tier."""
    profiles = duration_profiles(record)
    key = duration_profile_key(asdict(room) if room is not None else {})
    if key is not None:
        previous = profiles.get(key, {})
        history = [*previous.get("duration_history_seconds", []), duration]
        profiles[key] = {
            "duration_history_seconds": history[-DURATION_HISTORY_MAX_SAMPLES:],
            "duration_samples": stored_count(previous, "duration_samples") + 1,
            "last_completed": completed_at,
        }
    record["duration_profiles"] = profiles
    _project_duration_profile(record)
    # This remains the latest observed completed duration; switching back to an
    # older tier must not rewrite the global or per-plan last-clean result.
    record["last_duration_seconds"] = duration


def merge_duration_profiles(
    record: dict[str, Any], older: Mapping[str, Any], newer: Mapping[str, Any]
) -> None:
    """Give ``record`` the duration samples of two records of one room."""
    profiles = duration_profiles(older)
    for key, profile in duration_profiles(newer).items():
        if (earlier := profiles.get(key)) is not None:
            history = [
                *earlier["duration_history_seconds"],
                *profile["duration_history_seconds"],
            ]
            profile = {
                **earlier,
                **profile,
                "duration_history_seconds": history[-DURATION_HISTORY_MAX_SAMPLES:],
                "duration_samples": earlier["duration_samples"]
                + profile["duration_samples"],
            }
        profiles[key] = profile
    record["duration_profiles"] = profiles
    _project_duration_profile(record)


def compatible_duration_history(
    robot: Mapping[str, Any], room_id: str, active_record: Mapping[str, Any]
) -> list[int]:
    """Return recent samples for one room with exactly matching settings."""
    key = duration_profile_key(active_record)
    if key is None:
        return []

    rotations = robot.get("rotations")
    if not isinstance(rotations, Mapping):
        return []
    now = dt_util.utcnow()
    candidates: list[tuple[float, str, list[int]]] = []
    for plan_id, rotation in rotations.items():
        if not isinstance(plan_id, str) or not isinstance(rotation, Mapping):
            continue
        records = rotation.get("rooms")
        if not isinstance(records, Mapping):
            continue
        record = records.get(room_id)
        if not isinstance(record, Mapping):
            continue
        profile = duration_profiles(record).get(key)
        if profile is None:
            continue
        history = profile["duration_history_seconds"]
        completed = latest_timestamp(profile.get("last_completed"), now=now)
        candidates.append((completed or 0.0, plan_id, history))

    history = [
        sample
        for _, _, samples in sorted(candidates, key=lambda candidate: candidate[:2])
        for sample in samples
    ]
    return history[-DURATION_HISTORY_MAX_SAMPLES:]


def expected_duration(record: Mapping[str, Any]) -> int | None:
    """Return a robust estimate only after enough recent successful samples."""
    history = _duration_history(record)
    if len(history) < DURATION_CONFIDENCE_MIN_SAMPLES:
        return None
    return max(1, round(median(history)))


def room_timing(
    robot: Mapping[str, Any], active: ActivePlan, now: datetime
) -> dict[str, Any]:
    """Sample the existing room clock and matching successful-duration baseline."""
    room_id = active.room_id
    record = (
        robot.get("rotations", {})
        .get(active.plan_id, {})
        .get("rooms", {})
        .get(room_id, {})
    )
    history = (
        compatible_duration_history(robot, room_id, record)
        if room_id is not None
        else []
    )
    expected = expected_duration({"duration_history_seconds": history})
    return {
        "active_elapsed_seconds": active_elapsed_seconds(active, now),
        "expected_seconds": expected,
        "estimated_percent": _estimated_progress(active, expected, now=now),
        "baseline_samples": len(history),
    }


def smart_stop_finishes_target(
    threshold: int | None, estimated_percent: int | None
) -> bool:
    """Whether Stop will finish the admitted room or area before docking.

    Enabled areas and rooms set to 0% always finish. Positive room
    thresholds require a known estimate. Callers handle disabled policies.
    """
    if threshold is None or threshold == 0:
        return True
    return estimated_percent is not None and estimated_percent >= threshold


def _estimated_progress(
    active: ActivePlan, expected: object, *, now: datetime | None = None
) -> int | None:
    """Estimate completion from active cleaning time and a confident baseline."""
    if (
        not isinstance(expected, int | float)
        or isinstance(expected, bool)
        or not math.isfinite(expected)
        or expected <= 0
    ):
        return None
    elapsed = active_elapsed_seconds(active, now or dt_util.utcnow())
    return max(0, min(100, math.floor((elapsed / expected) * 100)))
