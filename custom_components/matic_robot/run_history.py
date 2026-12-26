"""Cleaning history for Matic Map.

History reads what managed runs and the robot already recorded; it never
credits a room, changes a schedule or sends a command.
"""

from __future__ import annotations

import json
from collections.abc import Callable, Iterable, Mapping, Sequence
from hashlib import sha256
from typing import Any, cast

from homeassistant.util import dt as dt_util

from .client import (
    CleaningSession,
    CleaningSessionRecord,
    is_sha256_hex,
    native_session_hash,
)
from .map_schema import RepeatTarget, RunEntry, RunItem, RunOutcome, SmartStopTarget
from .plan_records import LastRun, stored_last_run

RUN_HISTORY_LIMIT = 50
MAX_HISTORY_ROOMS = 64
MAX_NAME_LENGTH = 128

_OPEN_END = "9999-12-31T23:59:59+00:00"

# Managed room records close with one of these results; anything else is
# reported as unconfirmed rather than guessed.
_ROOM_RESULTS = {
    "completed": "completed",
    "cancelled": "stopped",
    "interrupted": "interrupted",
    "failed": "problem",
    "ended_unverified": "unconfirmed",
    "skipped": "skipped",
    "unreachable": "unreachable",
    "partly_cleaned": "partial",
    "running": "running",
    "suspended": "running",
    "verifying": "running",
}
_AREA_RESULTS = {
    "completed": "completed",
    "interrupted": "interrupted",
    "ended_unverified": "unconfirmed",
    "running": "running",
}


def run_history(robot: Mapping[str, Any]) -> list[dict[str, Any]]:
    """Return the stored history records, newest last, ignoring damaged ones."""
    stored = robot.get("run_history")
    if not isinstance(stored, list):
        return []
    return [
        record
        for record in stored[-RUN_HISTORY_LIMIT:]
        if isinstance(record, dict) and isinstance(record.get("run_id"), str)
    ]


def append_run_history(robot: dict[str, Any], run: LastRun) -> None:
    """Freeze one terminal managed run into the bounded history."""
    history = [item for item in run_history(robot) if item["run_id"] != run.run_id]
    history.append(history_record(robot, run))
    robot["run_history"] = history[-RUN_HISTORY_LIMIT:]


def history_record(robot: Mapping[str, Any], run: LastRun) -> dict[str, Any]:
    """Return the record the history keeps of ``run`` as it stands now."""
    stored = run.published()
    record: dict[str, Any] = {
        key: stored[key]
        for key in (
            "run_id",
            "plan_id",
            "plan_name",
            "started_at",
            "ended_at",
            "outcome",
            "reason_code",
            "cause",
            "provenance",
            "finish_current_room",
            "room_count",
            "completed_room_count",
            "terminal_activity",
        )
        if key in stored
    }
    if run.checkpoint is not None and run.checkpoint.stop_intent is not None:
        record["stop_intent"] = run.checkpoint.stop_intent
    elif stored.get("stop_intent") in ("immediate", "after_room", "not_running"):
        record["stop_intent"] = stored["stop_intent"]
    target = smart_stop_target_snapshot(stored.get("smart_stop_target"))
    if target is not None or (
        "smart_stop_entries" in stored and record.get("stop_intent") == "after_room"
    ):
        # A recovered new-format run may have lost its target. Preserve that
        # absence so a legacy record's less specific dock rule cannot apply.
        record["smart_stop_target"] = target
    if (
        record.get("reason_code") == "native_task_taken_over"
        and run.checkpoint is not None
        and is_sha256_hex(run.checkpoint.session_hash)
    ):
        # The run's own mission when another task took over, so history can
        # tell the two apart.
        record["session_hash"] = run.checkpoint.session_hash
    record["rooms"] = _repeatable_rooms(run, run_rooms(robot, run))
    record["areas"] = run_areas(robot, run)
    return record


def _repeatable_rooms(run: LastRun, rooms: list[RunItem]) -> list[dict[str, Any]]:
    """Save what each room was asked for beside its result, so Repeat can ask again.

    A room cleaned on tiptoe keeps none: a list of rooms can't ask for that.
    """
    checkpoint = run.checkpoint
    planned: dict[str, dict[str, Any]] = {}
    if checkpoint is not None and not (checkpoint.data or {}).get("tiptoe_rooms"):
        for room in map(_mapping, checkpoint.rooms or ()):
            if isinstance(room_id := room.get("room_id"), str):
                asked = {
                    key: value
                    for key in ("room_id", "cleaning_mode", "coverage_setting")
                    if isinstance(value := room.get(key), str)
                }
                planned.setdefault(room_id, asked if len(asked) == 3 else {})
    # run_rooms lists the checkpoint's rooms first, in this order.
    asked_for = list(planned.values())
    return [
        {**(asked_for[index] if index < len(asked_for) else {}), **room}
        for index, room in enumerate(rooms)
    ]


def update_run_history(
    robot: dict[str, Any], run_id: str, changes: Mapping[str, Any]
) -> None:
    """Apply a late outcome change, such as a confirmed dock, to a saved run."""
    for record in run_history(robot):
        if record["run_id"] == run_id:
            record.update(changes)


def repair_run_history(
    robot: dict[str, Any], run: Mapping[str, Any], room_name: object
) -> None:
    """Carry a late verified room completion into the saved run."""
    for record in run_history(robot):
        if record["run_id"] != run.get("run_id"):
            continue
        record.update(
            {
                key: run[key]
                for key in ("outcome", "reason_code", "cause", "completed_room_count")
                if key in run
            }
        )
        for room in record.get("rooms") or ():
            if isinstance(room, dict) and room.get("name") == room_name:
                room["result"] = "completed"


def run_rooms(robot: Mapping[str, Any], run: LastRun) -> list[RunItem]:
    """Return the run's planned rooms in order with each room's own result."""
    run_id = run.run_id
    rotation = _mapping(_mapping(robot.get("rotations")).get(run.plan_id))
    records = _mapping(rotation.get("rooms"))
    planned: list[tuple[str, str]] = []
    checkpoint = run.checkpoint
    for room in (checkpoint.rooms if checkpoint is not None else None) or ():
        room_id = _mapping(room).get("room_id")
        if isinstance(room_id, str) and room_id not in {item[0] for item in planned}:
            planned.append((room_id, _name(_mapping(room).get("name"), room_id)))
    for room_id, record in records.items():
        if (
            isinstance(record, Mapping)
            and record.get("run_id") == run_id
            and room_id not in {item[0] for item in planned}
        ):
            planned.append((room_id, _name(record.get("name"), room_id)))
    rooms: list[RunItem] = []
    for room_id, name in planned[:MAX_HISTORY_ROOMS]:
        record = _mapping(records.get(room_id))
        result = (
            _ROOM_RESULTS.get(str(record.get("last_result")), "unconfirmed")
            # A room skipped before it started is settled by the run alone.
            if run_id in (record.get("run_id"), record.get("settled_run_id"))
            else "not_started"
        )
        rooms.append({"name": name, "result": result})
    return rooms


def run_areas(robot: Mapping[str, Any], run: LastRun) -> list[RunItem]:
    """Return the custom areas this run planned or attempted, with each result."""
    run_id = run.run_id
    rotation = _mapping(_mapping(robot.get("rotations")).get(run.plan_id))
    containers = list(map(_mapping, (rotation.get("areas"), robot.get("area_history"))))
    saved = _mapping(robot.get("areas"))
    planned: dict[str, object] = {}
    entries = run.checkpoint.entries if run.checkpoint is not None else None
    for entry in map(_mapping, entries if isinstance(entries, list) else ()):
        area_id = entry.get("area_id")
        if entry.get("kind") == "area" and isinstance(area_id, str):
            planned.setdefault(area_id, entry.get("name"))
    for records in containers:
        for area_id, record in records.items():
            if isinstance(record, Mapping) and record.get("run_id") == run_id:
                planned.setdefault(area_id, record.get("name"))
    # A skipped area left the run's entries before it started.
    for area_id in sorted(run.skipped_area_ids):
        planned.setdefault(area_id, None)
    areas: list[RunItem] = []
    for area_id, name in list(planned.items())[:MAX_HISTORY_ROOMS]:
        record = next(
            (
                found
                for records in containers
                if isinstance(found := records.get(area_id), Mapping)
                and found.get("run_id") == run_id
            ),
            None,
        )
        result = (
            # Skipped before it started, or while it was cleaned.
            "skipped"
            if area_id in run.skipped_area_ids
            and (record is None or record.get("last_result") != "completed")
            else _AREA_RESULTS.get(str(record.get("last_result")), "unconfirmed")
            if record is not None
            else "not_started"
        )
        label = _mapping(saved.get(area_id)).get("name", name)
        areas.append({"name": _name(label, "Area"), "result": result})
    return areas


def run_ending(run: Mapping[str, Any]) -> str:
    """Name why a managed run ended, only as far as its history record shows."""
    outcome = run.get("outcome")
    reason = run.get("reason_code")
    if outcome == "running":
        return "running"
    if outcome == "completed":
        return (
            "smart_stop"
            if run.get("terminal_activity") == "docked" and _docked_smart_stop(run)
            else "finished"
        )
    if outcome == "stopped_docked":
        # A new-format stop needs both an admitted target and the ledger's
        # verified Smart Stop cause. Old docked records retain their prior
        # behavior when they have no target snapshot.
        if "smart_stop_target" in run or "smart_stop_entries" in run:
            return "smart_stop" if _docked_smart_stop(run) else "stopped"
        return "smart_stop" if run.get("stop_intent") == "after_room" else "stopped"
    if reason == "managed_stop":
        # A stop request is not a completed Smart Stop until its target and
        # dock are both confirmed.
        return "stopped"
    if reason == "managed_replaced":
        return "replaced"
    if outcome == "recharge_suspended" or reason == "low_charge":
        return "low_battery"
    if reason == "robot_error":
        return "robot_problem"
    if reason == "native_task_taken_over":
        return "taken_over"
    if reason == "connection_lost":
        return "connection_lost"
    if reason == "config_entry_unload":
        return "home_assistant"
    if reason in {"interrupted", "stopped_in_place", "native_task_ended"}:
        return "interrupted"
    return "unknown"


def managed_entry(run: Mapping[str, Any], *, manual: bool) -> RunEntry:
    """Project one history record; a room clean without a saved plan is unnamed."""
    rooms = _stored_items(run.get("rooms"))
    areas = _stored_items(run.get("areas"))
    ending = run_ending(run)
    if ending == "finished" and _nothing_cleaned((*rooms, *areas)):
        ending = "not_cleaned"
    entry: RunEntry = {
        "id": str(run["run_id"]),
        "source": "home_assistant",
        "started_at": run_timestamp(run.get("started_at")),
        "ended_at": run_timestamp(run.get("ended_at")),
        "plan_name": None if manual else _optional_name(run.get("plan_name")),
        "outcome": "finished"
        if run.get("outcome") == "completed" and ending != "not_cleaned"
        else _outcome(ending, rooms, areas),
        "ending": ending,
        "rooms": rooms,
        "areas": areas,
        "thumbnail": None,
    }
    if (target := smart_stop_target_snapshot(run.get("smart_stop_target"))) is not None:
        entry["smart_stop_target"] = target
    if run.get("provenance") == "schedule":
        entry["started_by"] = "schedule"
    return entry


def _docked_smart_stop(run: Mapping[str, Any]) -> bool:
    return (
        run.get("cause") == "smart_stop"
        and run.get("stop_intent") == "after_room"
        and smart_stop_target_snapshot(run.get("smart_stop_target")) is not None
    )


def completed_smart_stop_target(
    robot: Mapping[str, Any], run: Mapping[str, Any]
) -> SmartStopTarget | None:
    """Return the admitted target only after this run verified its completion."""
    target = smart_stop_target_snapshot(run.get("smart_stop_target"))
    if run.get("stop_intent") != "after_room" or target is None:
        return None
    rotation = _mapping(_mapping(robot.get("rotations")).get(run["plan_id"]))
    records: tuple[Mapping[str, Any], ...]
    if target["kind"] == "room":
        records = (_mapping(_mapping(rotation.get("rooms")).get(target["id"])),)
    else:
        records = (
            _mapping(_mapping(rotation.get("areas")).get(target["id"])),
            _mapping(_mapping(robot.get("area_history")).get(target["id"])),
        )
    if any(
        record.get("run_id") == run["run_id"]
        and record.get("last_result") == "completed"
        for record in records
    ):
        return target
    return None


def smart_stop_target_snapshot(value: object) -> SmartStopTarget | None:
    """Read only the target identity admitted for this Smart Stop."""
    if not isinstance(value, Mapping):
        return None
    kind, target_id, name = value.get("kind"), value.get("id"), value.get("name")
    if (
        kind not in ("room", "area")
        or not isinstance(target_id, str)
        or not target_id
        or (name is not None and not isinstance(name, str))
    ):
        return None
    return cast(SmartStopTarget, {"kind": kind, "id": target_id, "name": name})


def native_run_id(key: bytes) -> str:
    """Return the public id of a robot history record, which also names its map."""
    return "robot-" + sha256(key).hexdigest()[:20]


def ended_sessions(
    records: Iterable[CleaningSessionRecord],
) -> list[CleaningSessionRecord]:
    """Order ended robot sessions, newest first; one without an end is still open."""
    return sorted(
        (record for record in records if record.session.ended_at),
        key=lambda record: record.session.ended_at or "",
        reverse=True,
    )


def repeat_target(record: CleaningSessionRecord | None) -> RepeatTarget | None:
    """Never infer a replayable mission from a managed run's thumbnail."""
    if record is None or not record.key:
        return None
    ended_at = run_timestamp(record.session.ended_at)
    names = record.session.rooms
    if (
        record.session.room_scope_incomplete
        or not ended_at
        or not names
        or len(names) > MAX_HISTORY_ROOMS
    ):
        return None
    rooms = [_name(name, "") for name in names]
    if not all(rooms) or len(set(rooms)) != len(rooms):
        return None
    # Native history can collapse two room IDs into one display name.
    identities: dict[str, str] = {}
    for result in record.session.mode_results:
        # The legacy decoder folds duplicate room names into an unknown result.
        if (
            not result.room_id
            and result.status is None
            and result.duration_seconds is None
        ):
            return None
        if result.room_id:
            name = _name(result.room, "")
            if identities.setdefault(name, result.room_id) != result.room_id:
                return None
    scope = json.dumps(
        [
            record.key.hex(),
            ended_at,
            names,
            identities,
            record.session.legacy_scope_digest,
        ],
        sort_keys=True,
    )
    return {"id": native_run_id(scope.encode()), "ended_at": ended_at, "rooms": rooms}


def recent_repeat_sessions(
    records: Iterable[CleaningSessionRecord],
) -> list[tuple[CleaningSessionRecord, RepeatTarget]]:
    """Return verified targets from the five most recent ended robot sessions."""
    ended = ended_sessions(records)
    return [
        (record, target)
        for record in ended[:5]
        if (target := repeat_target(record)) is not None
        and sum(other.key == record.key for other in ended) == 1
    ]


def session_starter(
    robot: Mapping[str, Any], session_hash: str | None, initiator: str | None
) -> str | None:
    """Name what started a robot session.

    The robot records every clean sent over the local network as the app's, so
    the ones Home Assistant sent are told apart by the ID it gave them.
    """
    if session_hash in _mapping(robot.get("managed_native_sessions")):
        return "home_assistant"
    return initiator


def native_entry(
    record: CleaningSessionRecord, robot: Mapping[str, Any] | None = None
) -> RunEntry:
    """Project one robot history record of a clean that was no managed run."""
    session = record.session
    rooms = _native_rooms(session)
    entry: RunEntry = {
        "id": native_run_id(record.key),
        "source": "robot",
        "started_at": run_timestamp(session.started_at),
        "ended_at": run_timestamp(session.ended_at),
        "plan_name": None,
        "outcome": (
            "finished"
            if session.completed is True
            else "not_finished"
            if session.completed is False
            else "unknown"
        ),
        # A captured stop reason explains the end without changing completion
        # evidence. Only legacy records lacking a reason use completion here;
        # an explicit unknown reason must not be relabeled as finished.
        # The robot records giving up on a spot the way it records a Stop, so
        # a clean that did nothing says that, not who or what ended it.
        "ending": "not_cleaned"
        if session.completion_kind == "not_started"
        and session.stop_reason in ("finished", "stopped")
        else session.stop_reason
        or ("finished" if session.completed is True else "unknown"),
        "rooms": rooms,
        "areas": [],
        "thumbnail": native_run_id(record.key),
    }
    starter = session_starter(
        robot or {}, native_session_hash(record.key), session.initiator
    )
    if starter is not None:
        entry["started_by"] = starter
    return entry


def history_entries(
    robot: Mapping[str, Any],
    native: Iterable[CleaningSessionRecord],
    *,
    manual: Callable[[object], bool],
) -> list[RunEntry]:
    """Merge managed runs and robot-started sessions, newest first.

    Match the session identity to a run before using its picture. Older runs
    without recorded identities still use the overlap rule.
    """
    entries = [
        managed_entry(run, manual=manual(run.get("plan_id")))
        for run in run_history(robot)
    ]
    last_run = stored_last_run(robot)
    # The run in progress, or a finished one saved before history existed.
    if last_run is not None and (
        last_run.running or last_run.run_id not in {entry["id"] for entry in entries}
    ):
        entries.append(
            managed_entry(
                history_record(robot, last_run), manual=manual(last_run.plan_id)
            )
        )
    # A run's own last mission can end a moment after the run on the
    # robot's clock. The takeover task outlasts it and is listed separately.
    windows = [
        (
            start,
            entry["ended_at"]
            or (_OPEN_END if entry["outcome"] == "running" else start),
            entry["ending"] == "taken_over",
            entry,
        )
        for entry in entries
        if (start := entry["started_at"]) is not None
    ]
    own_missions = {
        run["run_id"]: run["session_hash"]
        for run in run_history(robot)
        if "session_hash" in run
    }
    claims = _mapping(robot.get("managed_native_sessions"))
    identified_runs = set(own_missions)
    identified_runs.update(
        run_id
        for value in claims.values()
        if isinstance(run_id := _mapping(value).get("run_id"), str)
    )
    takeovers: list[_Takeover] = []
    for record in native:
        entry = native_entry(record, robot)
        start = entry["started_at"]
        if start is None:
            continue
        end = entry["ended_at"] or start
        mission = native_session_hash(record.key)
        overlapping = [
            (
                since,
                taken_over
                and (entry["ended_at"] or _OPEN_END) > until
                and (mission is None or own_missions.get(managed["id"]) != mission),
                managed,
            )
            for since, until, taken_over, managed in windows
            if start <= until and since <= end
        ]
        claim = _mapping(claims.get(mission)) if mission is not None else {}
        owner = next(
            (
                managed
                for _, outlasted, managed in overlapping
                if not outlasted
                and (
                    mission is None
                    or own_missions.get(managed["id"]) == mission
                    or (mission in claims and claim.get("run_id") == managed["id"])
                    or (
                        managed["id"] not in identified_runs
                        and (mission not in claims or "run_id" not in claim)
                    )
                )
            ),
            None,
        )
        if owner is None:
            entries.append(entry)
            # Without both identities, a run's own mission could be named.
            takeovers.extend(
                (managed, start, entry.get("started_by"))
                for since, _, managed in overlapping
                if since <= start and mission and managed["id"] in own_missions
            )
        elif owner.get("thumbnail") is None:
            # The run's own mission: its map is the robot's picture of the run.
            owner["thumbnail"] = entry["thumbnail"]
    # The latest task to start during a run is the one that took it over.
    for managed, _, started_by in sorted(takeovers, key=lambda item: item[1]):
        if started_by is None:
            managed.pop("taken_over_by", None)
        else:
            managed["taken_over_by"] = started_by
    entries.sort(key=lambda entry: entry["started_at"] or "", reverse=True)
    return entries


# A run that was taken over, with the start and recorded source of a robot
# task that began during it and outlasted it.
type _Takeover = tuple[RunEntry, str, str | None]


def _outcome(
    ending: str, rooms: Sequence[RunItem], areas: Sequence[RunItem]
) -> RunOutcome:
    if ending == "running":
        return "running"
    if ending == "finished":
        return "finished"
    if any(item["result"] != "completed" for item in (*rooms, *areas)) or ending in {
        "stopped",
        "smart_stop",
        "replaced",
        "low_battery",
        "robot_problem",
        "taken_over",
        "connection_lost",
        "home_assistant",
        "interrupted",
    }:
        return "not_finished"
    return "unknown"


def _nothing_cleaned(items: Sequence[RunItem]) -> bool:
    """Whether the robot gave up everything a run asked for but the skips."""
    results = {item["result"] for item in items} - {"skipped"}
    return bool(results) and results <= {"unreachable", "interrupted"}


def _native_rooms(session: CleaningSession) -> list[RunItem]:
    """Keep distinct native room IDs even when their display names coincide."""
    rooms: list[RunItem] = []
    for name in session.rooms[:MAX_HISTORY_ROOMS]:
        ids = tuple(
            dict.fromkeys(
                result.room_id for result in session.mode_results if result.room == name
            )
        ) or (None,)
        for room_id in ids:
            if len(rooms) >= MAX_HISTORY_ROOMS:
                return rooms
            rooms.append(
                {
                    "name": _name(name, "Room"),
                    "result": _native_room_result(session, name, room_id),
                }
            )
    return rooms


def _native_room_result(
    session: CleaningSession, name: str, room_id: str | None
) -> str:
    results = [
        result
        for result in session.mode_results
        if (
            result.room_id == room_id
            if room_id is not None
            else result.room_id is None and result.room == name
        )
    ]
    if not results:
        return (
            "completed"
            if name in session.completed_rooms
            and any(
                room == name and type(duration) is int and duration > 0
                for room, duration in session.room_durations
            )
            else "unknown"
        )
    statuses = {result.status for result in results}
    # A mode the session ran with no result for this room is unknown, as in
    # the client decoder; it can still show partial, never done or not started.
    missing = {result.cleaning_mode for result in session.mode_results} - {
        result.cleaning_mode for result in results
    }
    if None in statuses or (missing and statuses in ({"completed"}, {"unattempted"})):
        return "unknown"
    if statuses == {"completed"}:
        return (
            "completed"
            if all(
                type(result.duration_seconds) is int and result.duration_seconds > 0
                for result in results
            )
            else "unknown"
        )
    if statuses == {"unattempted"}:
        return "not_started"
    return "partial"


def _stored_items(value: object) -> list[RunItem]:
    if not isinstance(value, list):
        return []
    return [
        {"name": item["name"], "result": item["result"]}
        for item in value[:MAX_HISTORY_ROOMS]
        if isinstance(item, dict)
        and isinstance(item.get("name"), str)
        and isinstance(item.get("result"), str)
    ]


def _mapping(value: object) -> Mapping[str, Any]:
    return value if isinstance(value, Mapping) else {}


def _name(value: object, fallback: str) -> str:
    text = " ".join(str(value).split()) if isinstance(value, str) else ""
    return (text or fallback)[:MAX_NAME_LENGTH]


def _optional_name(value: object) -> str | None:
    return _name(value, "") or None


def run_timestamp(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    parsed = dt_util.parse_datetime(value)
    if parsed is None or parsed.tzinfo is None:
        return None
    return dt_util.as_utc(parsed).isoformat()
