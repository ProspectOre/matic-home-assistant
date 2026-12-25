"""Which recent cleans Repeat can offer, and what each one starts.

Matic repeats a clean from its own record, which names only the rooms of the
last list it was sent. After a room is skipped or the queue changes, the rooms
finished before that are in no record, so Matic would repeat a part of the
clean. Home Assistant's own run knows every room, and then stands in for it.
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass
from typing import Any, NamedTuple

from .client import (
    CleaningMode,
    CleaningSessionRecord,
    CoverageSetting,
    native_session_hash,
    room_name_key,
)
from .map_schema import RepeatTarget
from .run_history import (
    MAX_HISTORY_ROOMS,
    ended_sessions,
    native_run_id,
    recent_repeat_sessions,
    repeat_target,
    run_history,
    run_timestamp,
)


@dataclass(frozen=True, slots=True)
class RepeatClean:
    """One clean Repeat offers: Matic's record of it, or the rooms of a run."""

    target: RepeatTarget
    key: bytes
    rooms: tuple[dict[str, str], ...] = ()


class RepeatOffers(NamedTuple):
    """The cleans Repeat can offer."""

    last: RepeatClean | None
    recent: list[RepeatClean]
    #: Matic's record of the last clean names only a part of it, and the run
    #: can't stand in, so repeating the record would pass a part for the whole.
    last_is_partial: bool


def repeat_cleans(
    robot: Mapping[str, Any], records: Iterable[CleaningSessionRecord]
) -> RepeatOffers:
    """Return the last clean, if Repeat can offer it, and the recent ones."""
    ended = ended_sessions(records)
    runs = dict(_runs_beyond_their_records(robot, ended))
    latest = ended[0] if ended else None
    native = {record.key: target for record, target in recent_repeat_sessions(ended)}
    recent: list[RepeatClean] = []
    seen: set[str] = set()
    for record in ended[:5]:
        if (run := runs.get(record.key)) is None:
            if record.key in native:
                recent.append(RepeatClean(native[record.key], record.key))
        elif run["run_id"] not in seen:
            seen.add(run["run_id"])
            if (clean := _run_clean(run, record)) is not None:
                recent.append(clean)
    last: RepeatClean | None = None
    partial = latest is not None and latest.key in runs
    if latest is not None and partial:
        last = _run_clean(runs[latest.key], latest)
    elif latest is not None and (target := repeat_target(latest)) is not None:
        last = RepeatClean(target, latest.key)
    return RepeatOffers(last, recent, partial and last is None)


def _runs_beyond_their_records(
    robot: Mapping[str, Any], ended: list[CleaningSessionRecord]
) -> Iterator[tuple[bytes, dict[str, Any]]]:
    """Match each record to its run when no record names a room the run reached.

    A room never reached counts only while a record names it: Finish after this
    room takes the later rooms off the robot's list, and Repeat leaves them out.
    """
    claims = robot.get("managed_native_sessions")
    if not isinstance(claims, Mapping):
        return
    runs = {run["run_id"]: run for run in run_history(robot)}
    owned: dict[str, list[CleaningSessionRecord]] = {}
    for record in ended:
        claim = claims.get(native_session_hash(record.key))
        run_id = claim.get("run_id") if isinstance(claim, Mapping) else None
        if isinstance(run_id, str) and run_id in runs:
            owned.setdefault(run_id, []).append(record)
    for run_id, records in owned.items():
        named = {
            room_name_key(name) for record in records for name in record.session.rooms
        }
        run = runs[run_id]
        rooms = [
            room
            for room in _rooms(run)
            if room.get("result") != "not_started"
            or room_name_key(room["name"]) in named
        ]
        if any(room_name_key(room["name"]) not in named for room in rooms):
            for record in records:
                yield record.key, {**run, "rooms": rooms}


def _rooms(run: Mapping[str, Any]) -> list[dict[str, Any]]:
    """Return the rooms the run was asked for, but not the skipped ones."""
    rooms = run.get("rooms")
    return [
        room
        for room in (rooms if isinstance(rooms, list) else ())
        if isinstance(room, dict)
        and isinstance(room.get("name"), str)
        and room.get("result") != "skipped"
    ]


def _run_clean(
    run: Mapping[str, Any], record: CleaningSessionRecord
) -> RepeatClean | None:
    """Offer the run's rooms, or nothing when one can't be repeated as it was."""
    ended_at = run_timestamp(record.session.ended_at)
    rooms = [
        {
            "room": room["room_id"],
            "cleaning_mode": room["cleaning_mode"],
            "coverage_setting": room["coverage_setting"],
        }
        for room in _rooms(run)
        if isinstance(room.get("room_id"), str)
        and room.get("cleaning_mode") in set(CleaningMode)
        and room.get("coverage_setting") in set(CoverageSetting)
    ]
    names = [room["name"] for room in _rooms(run)]
    if (
        ended_at is None
        # A run saved by an older version has no settings. A custom area, or a
        # room cleaned on tiptoe, can't be sent in a list of rooms.
        or len(rooms) != len(names)
        or run.get("areas")
        or not 0 < len(names) <= MAX_HISTORY_ROOMS
        or len(set(names)) != len(names)
    ):
        return None
    scope = json.dumps([run["run_id"], ended_at, names, rooms], sort_keys=True)
    return RepeatClean(
        {"id": native_run_id(scope.encode()), "ended_at": ended_at, "rooms": names},
        record.key,
        tuple(rooms),
    )
