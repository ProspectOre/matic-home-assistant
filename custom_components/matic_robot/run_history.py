"""Cleaning history and robot trails for Matic Map.

History reads what managed runs and the robot already recorded; it never
credits a room, changes a schedule or sends a command. Trails hold verified
positions only, the same points the live map marker accepts, and are bound
to the map session they were recorded on.
"""

from __future__ import annotations

import math
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from hashlib import sha256
from typing import Any, TypeGuard, cast, override
from uuid import uuid4

from homeassistant.core import HomeAssistant
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from .client import CleaningSession, CleaningSessionRecord
from .const import DOMAIN
from .map_schema import RunEntry, RunItem, RunOutcome, SmartStopTarget, TrailPoint
from .plan_records import LastRun, stored_last_run
from .trail_path import (
    TRAIL_STRAIGHT_STEP_METERS,
    TRAIL_TURN_ANGLE_RADIANS,
    TRAIL_TURN_STEP_METERS,
    is_jump,
    starts_segment,
    thin_segments_with_headings,
    went_unseen,
)

RUN_HISTORY_LIMIT = 50
MAX_HISTORY_ROOMS = 64
MAX_NAME_LENGTH = 128

TRAIL_STORAGE_VERSION = 1
# Minor 2 records breaks where they happen; minor 1 broke only when drawn.
TRAIL_STORAGE_MINOR_VERSION = 2
TRAIL_SAVE_DELAY_SECONDS = 30
MAX_TRAILS = 20
MAX_LIVE_TRAIL_POINTS = 4_000
MAX_SAVED_TRAIL_POINTS = 600
MIN_SAVED_TRAIL_POINTS = 3
MAX_TRAIL_COORDINATE = 10_000.0
# Year 2100 in epoch seconds: a later pose time is a damaged record.
MAX_TRAIL_TIME = 4_102_444_800
LIVE_TRAIL_ID = "live"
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
    record["rooms"] = run_rooms(robot, run)
    record["areas"] = run_areas(robot, run)
    return record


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
            if record.get("run_id") == run_id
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
            _AREA_RESULTS.get(str(record.get("last_result")), "unconfirmed")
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
        return "finished"
    if outcome == "stopped_docked":
        # A new-format stop needs both an admitted target and the ledger's
        # verified Smart Stop cause. Old docked records retain their prior
        # behavior when they have no target snapshot.
        if "smart_stop_target" in run or "smart_stop_entries" in run:
            return (
                "smart_stop"
                if run.get("cause") == "smart_stop"
                and run.get("stop_intent") == "after_room"
                and smart_stop_target_snapshot(run.get("smart_stop_target")) is not None
                else "stopped"
            )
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
    entry: RunEntry = {
        "id": str(run["run_id"]),
        "source": "home_assistant",
        "started_at": _timestamp(run.get("started_at")),
        "ended_at": _timestamp(run.get("ended_at")),
        "plan_name": None if manual else _optional_name(run.get("plan_name")),
        "outcome": _outcome(ending, rooms, areas),
        "ending": ending,
        "rooms": rooms,
        "areas": areas,
        "thumbnail": None,
    }
    if (target := smart_stop_target_snapshot(run.get("smart_stop_target"))) is not None:
        entry["smart_stop_target"] = target
    return entry


def smart_stop_target_completed(
    robot: Mapping[str, Any], target: SmartStopTarget, plan_id: str, run_id: str
) -> bool:
    """Whether this run verified completion of its frozen Smart Stop target."""
    rotation = _mapping(_mapping(robot.get("rotations")).get(plan_id))
    if target["kind"] == "room":
        record = _mapping(_mapping(rotation.get("rooms")).get(target["id"]))
        return (
            record.get("run_id") == run_id and record.get("last_result") == "completed"
        )
    records = (
        _mapping(_mapping(rotation.get("areas")).get(target["id"])),
        _mapping(_mapping(robot.get("area_history")).get(target["id"])),
    )
    return any(
        record.get("run_id") == run_id and record.get("last_result") == "completed"
        for record in records
    )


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


def native_entry(record: CleaningSessionRecord) -> RunEntry:
    """Project one robot history record for a run started outside Home Assistant."""
    session = record.session
    rooms: list[RunItem] = [
        {"name": _name(name, "Room"), "result": _native_room_result(session, name)}
        for name in session.rooms[:MAX_HISTORY_ROOMS]
    ]
    return {
        "id": native_run_id(record.key),
        "source": "robot",
        "started_at": _timestamp(session.started_at),
        "ended_at": _timestamp(session.ended_at),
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
        "ending": session.stop_reason
        or ("finished" if session.completed is True else "unknown"),
        "rooms": rooms,
        "areas": [],
        "thumbnail": native_run_id(record.key),
    }


def history_entries(
    robot: Mapping[str, Any],
    native: Iterable[CleaningSessionRecord],
    *,
    manual: Callable[[object], bool],
) -> list[RunEntry]:
    """Merge managed runs and robot-started sessions, newest first.

    A robot session that overlaps a managed run is that run's own mission, so
    it is left out instead of being listed twice.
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
    # A run still in progress owns every mission that starts after it. A run
    # that another task took over owns only the missions that ended with it;
    # the takeover task outlasts the run and is listed on its own.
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
    for record in native:
        entry = native_entry(record)
        start = entry["started_at"]
        if start is None:
            continue
        end = entry["ended_at"] or start
        owner = next(
            (
                managed
                for since, until, taken_over, managed in windows
                if start <= until
                and since <= end
                and not (taken_over and (entry["ended_at"] or _OPEN_END) > until)
            ),
            None,
        )
        if owner is None:
            entries.append(entry)
        elif owner.get("thumbnail") is None:
            # The run's own mission: its map is the robot's picture of the run.
            owner["thumbnail"] = entry["thumbnail"]
    entries.sort(key=lambda entry: entry["started_at"] or "", reverse=True)
    return entries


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


def _native_room_result(session: CleaningSession, name: str) -> str:
    results = [result for result in session.mode_results if result.room == name]
    if not results:
        return "completed" if name in session.completed_rooms else "unknown"
    statuses = {result.status for result in results}
    # A mode the session ran with no result for this room is unknown, as in
    # the client decoder; it can still show partial, never done or not started.
    missing = {result.cleaning_mode for result in session.mode_results} - {
        result.cleaning_mode for result in results
    }
    if None in statuses or (missing and statuses in ({"completed"}, {"unattempted"})):
        return "unknown"
    if statuses == {"completed"}:
        return "completed"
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


def _timestamp(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    parsed = dt_util.parse_datetime(value)
    if parsed is None or parsed.tzinfo is None:
        return None
    return dt_util.as_utc(parsed).isoformat()


@dataclass(slots=True)
class _LiveTrail:
    """The trail of the run in progress."""

    key: str
    run_id: str | None
    map_key: str
    started_at: str
    segments: list[list[TrailPoint]] = field(default_factory=list)
    headings: list[list[float | None]] = field(default_factory=list)
    # The robot's time of the newest pose, kept or not: a gap is measured from it.
    seen: float | None = None

    def point_count(self) -> int:
        return sum(map(len, self.segments))


class _TrailStore(Store[dict[str, Any]]):
    """Trail storage that splits minor-1 trails where their drawing broke."""

    @override
    async def _async_migrate_func(
        self,
        old_major_version: int,
        old_minor_version: int,
        old_data: dict[str, Any],
    ) -> dict[str, Any]:
        """Split minor-1 segments at each jump, which the map left undrawn.

        Home Assistant refuses a newer major version before calling this.
        """
        trails = old_data.get("trails")
        live = old_data.get("live")
        return {
            **old_data,
            "trails": [_split_jumps(trail) for trail in trails]
            if isinstance(trails, list)
            else trails,
            "live": _split_jumps(live),
        }


def _split_jumps(trail: Any) -> Any:
    """Return a minor-1 trail with each segment cut where one step jumps."""
    # Load drops a trail that fails validation, so leave one as it is.
    if not isinstance(trail, dict) or not isinstance(trail.get("segments"), list):
        return trail
    segments: list[list[Any]] = []
    has_headings = "headings" in trail
    headings = _aligned_headings(trail["segments"], trail.get("headings"))
    split_headings: list[list[float | None]] = []
    for segment_index, segment in enumerate(trail["segments"]):
        if not isinstance(segment, list) or not all(map(_valid_point, segment)):
            return trail
        piece: list[Any] = []
        heading_piece: list[float | None] = []
        for point_index, point in enumerate(segment):
            if piece and is_jump(piece[-1], point):
                segments.append(piece)
                split_headings.append(heading_piece)
                piece = []
                heading_piece = []
            piece.append(point)
            heading_piece.append(headings[segment_index][point_index])
        segments.append(piece)
        split_headings.append(heading_piece)
    return {
        **trail,
        "segments": segments,
        **({"headings": split_headings} if has_headings else {}),
    }


class RunTrails:
    """Record verified robot positions per run and keep a bounded set.

    A run is a managed run while Home Assistant owns one, otherwise the
    robot's own task while the robot reports one. A trail ends when the run
    ends or the map session changes, so no trail spans two coordinate frames.
    """

    def __init__(self, hass: HomeAssistant, entry_id: str) -> None:
        self._store = _TrailStore(
            hass,
            TRAIL_STORAGE_VERSION,
            f"{DOMAIN}.run_trails.{entry_id}",
            private=True,
            atomic_writes=True,
            minor_version=TRAIL_STORAGE_MINOR_VERSION,
        )
        self._trails: list[dict[str, Any]] = []
        self._live: _LiveTrail | None = None
        self._closed = False
        self._save_pending = False

    async def async_load(self) -> None:
        """Load saved trails, dropping any that fail validation."""
        stored = await self._store.async_load() or {}
        trails = stored.get("trails")
        self._trails = [
            trail
            for trail in (trails if isinstance(trails, list) else [])[-MAX_TRAILS:]
            if _valid_trail(trail)
        ]
        live = stored.get("live")
        if (
            isinstance(live, dict)
            and _valid_trail(live)
            and isinstance(live.get("key"), str)
        ):
            sidecar = _aligned_headings(live["segments"], live.get("headings"))
            segments = []
            headings = []
            for segment, values in zip(live["segments"], sidecar, strict=True):
                if segment:
                    segments.append([tuple(point) for point in segment])
                    headings.append(values)
            last = segments[-1][-1] if segments else ()
            last_seen = live.get("seen")
            if not _valid_time(last_seen):
                last_seen = last[2] if len(last) == 3 else None
            self._live = _LiveTrail(
                key=live["key"],
                run_id=live["run_id"],
                map_key=live["map_key"],
                started_at=live["started_at"],
                segments=segments,
                headings=headings,
                seen=last_seen if isinstance(last_seen, float | int) else None,
            )

    async def async_shutdown(self) -> None:
        """Write any delayed save now and stop saving before the entry unloads."""
        if self._closed:
            return
        self._closed = True
        await self._store.async_save(self._data())

    async def async_remove(self) -> None:
        """Erase every saved trail."""
        self._closed = True
        self._trails = []
        self._live = None
        await self._store.async_remove()

    def observe(
        self,
        *,
        run_id: str | None,
        native_active: bool | None,
        map_key: str | None,
        point: tuple[float, float] | None,
        observed_at: float | None = None,
        heading: float | None = None,
    ) -> None:
        """Track run boundaries and add one verified position and its time."""
        key = f"run:{run_id}" if run_id else "robot" if native_active else None
        live = self._live
        if live is not None and (
            (key is None and native_active is False)
            or (key is not None and key != live.key)
            or (map_key is not None and map_key != live.map_key)
        ):
            self._live = None
            self._finish(live)
        if key is None or map_key is None or point is None or not _valid_point(point):
            return
        if self._live is None:
            self._live = _LiveTrail(key, run_id, map_key, dt_util.utcnow().isoformat())
        live = self._live
        seen = (
            observed_at
            if observed_at is not None and _valid_time(observed_at)
            else None
        )
        heading = float(heading) if _valid_heading(heading) else None
        last = live.segments[-1][-1] if live.segments else None
        gap = went_unseen(live.seen, seen)
        last_heading = (
            live.headings[-1][-1] if live.headings and live.headings[-1] else None
        )
        turning = (
            last_heading is not None
            and heading is not None
            and abs(math.remainder(heading - last_heading, math.tau))
            >= TRAIL_TURN_ANGLE_RADIANS
        )
        step = TRAIL_TURN_STEP_METERS if turning else TRAIL_STRAIGHT_STEP_METERS
        # A pose after a gap starts the next segment however close it is.
        if last is not None and math.dist(last[:2], point) < step and not gap:
            live.seen = seen if seen is not None else live.seen
            return
        x, y = round(point[0], 2), round(point[1], 2)
        kept: TrailPoint = (x, y, round(seen)) if seen is not None else (x, y)
        if last is None or starts_segment(last, live.seen, kept, seen):
            live.segments.append([])
            live.headings.append([])
        live.segments[-1].append(kept)
        live.headings[-1].append(heading)
        live.seen = seen if seen is not None else live.seen
        if live.point_count() > MAX_LIVE_TRAIL_POINTS:
            # Half the points, the most shape-defining, and the newest.
            live.segments, live.headings = thin_segments_with_headings(
                live.segments,
                live.headings,
                MAX_LIVE_TRAIL_POINTS // 2 + 1,
            )
        self._schedule_save()

    def live(self, map_key: str | None) -> list[list[TrailPoint]] | None:
        """Return the current run's trail on this map, if one is being recorded."""
        live = self._live
        if live is None or map_key is None or live.map_key != map_key:
            return None
        return [list(segment) for segment in live.segments]

    def trail_id(
        self,
        map_key: str | None,
        *,
        run_id: str | None = None,
        window: tuple[str, str | None] | None = None,
    ) -> str | None:
        """Find the trail for a managed run, or for a robot run's time window.

        A window with no end is a robot task still running, drawn by the live
        robot trail when one is recording on this map.
        """
        if map_key is None:
            return None
        live = self._live
        if (
            live is not None
            and live.map_key == map_key
            and (
                (run_id is not None and live.run_id == run_id)
                or (
                    window is not None
                    and window[1] is None
                    and live.run_id is None
                    and live.started_at >= window[0]
                )
            )
        ):
            return LIVE_TRAIL_ID
        if window is not None and window[1] is None:
            window = (window[0], window[0])
        for trail in reversed(self._trails):
            if trail["map_key"] != map_key:
                continue
            if run_id is not None and trail["run_id"] == run_id:
                return str(trail["id"])
            if (
                window is not None
                and trail["run_id"] is None
                and trail["started_at"] <= window[1]
                and window[0] <= trail["ended_at"]
            ):
                return str(trail["id"])
        return None

    def segments(
        self, trail_id: str, map_key: str | None
    ) -> list[list[TrailPoint]] | None:
        """Return one trail's segments only when it belongs to this map session."""
        if trail_id == LIVE_TRAIL_ID:
            return self.live(map_key)
        trail = next((item for item in self._trails if item["id"] == trail_id), None)
        if trail is None or map_key is None or trail["map_key"] != map_key:
            return None
        return [[tuple(point) for point in segment] for segment in trail["segments"]]

    def headings(
        self, trail_id: str, map_key: str | None
    ) -> list[list[float | None]] | None:
        """Return headings aligned with the trail's legacy point tuples."""
        if trail_id == LIVE_TRAIL_ID:
            live = self._live
            if live is None or map_key is None or live.map_key != map_key:
                return None
            return [list(segment) for segment in live.headings]
        trail = next((item for item in self._trails if item["id"] == trail_id), None)
        if trail is None or map_key is None or trail["map_key"] != map_key:
            return None
        return _aligned_headings(trail["segments"], trail.get("headings"))

    def _finish(self, live: _LiveTrail) -> None:
        """Save a finished trail; one too short to show is dropped."""
        if live.point_count() < MIN_SAVED_TRAIL_POINTS:
            self._schedule_save()
            return
        ended_at = dt_util.utcnow().isoformat()
        existing = next(
            (
                trail
                for trail in self._trails
                if live.run_id is not None
                and trail["run_id"] == live.run_id
                and trail["map_key"] == live.map_key
            ),
            None,
        )
        if existing is not None:
            combined_segments, combined_headings = thin_segments_with_headings(
                [*existing["segments"], *live.segments],
                [
                    *_aligned_headings(existing["segments"], existing.get("headings")),
                    *live.headings,
                ],
                MAX_SAVED_TRAIL_POINTS,
            )
            trail = {
                **existing,
                "ended_at": ended_at,
                "segments": combined_segments,
                "headings": combined_headings,
            }
            self._trails = [item for item in self._trails if item is not existing]
        else:
            segments, headings = thin_segments_with_headings(
                live.segments, live.headings, MAX_SAVED_TRAIL_POINTS
            )
            trail = {
                "id": uuid4().hex,
                "run_id": live.run_id,
                "map_key": live.map_key,
                "started_at": live.started_at,
                "ended_at": ended_at,
                "segments": segments,
                "headings": headings,
            }
        self._trails = [*self._trails, trail][-MAX_TRAILS:]
        self._schedule_save()

    def _schedule_save(self) -> None:
        # Store moves a pending write back on every call, and poses arrive
        # several times a second: keep the first deadline, so a moving robot's
        # trail is written every TRAIL_SAVE_DELAY_SECONDS, with what it holds then.
        if self._closed or self._save_pending:
            return
        self._save_pending = True
        self._store.async_delay_save(self._checkpoint, TRAIL_SAVE_DELAY_SECONDS)

    def _checkpoint(self) -> dict[str, Any]:
        self._save_pending = False
        return self._data()

    def _data(self) -> dict[str, Any]:
        live = self._live
        return {
            "trails": self._trails,
            "live": (
                {
                    "id": LIVE_TRAIL_ID,
                    "key": live.key,
                    "run_id": live.run_id,
                    "map_key": live.map_key,
                    "started_at": live.started_at,
                    "ended_at": live.started_at,
                    "segments": [list(segment) for segment in live.segments],
                    "headings": [list(segment) for segment in live.headings],
                    "seen": live.seen,
                }
                if live is not None
                else None
            ),
        }


def _valid_time(value: object) -> bool:
    return (
        isinstance(value, int | float)
        and not isinstance(value, bool)
        and math.isfinite(value)
        and 0 < value < MAX_TRAIL_TIME
    )


def _valid_heading(value: object) -> TypeGuard[int | float]:
    """Validate a radians heading in the same range the pose wire accepts."""
    return (
        isinstance(value, int | float)
        and not isinstance(value, bool)
        and math.isfinite(value)
        and abs(value) <= math.pi + 0.001
    )


def _aligned_headings(segments: list[Any], value: object) -> list[list[float | None]]:
    """Read a parallel heading sidecar, defaulting malformed shapes to none."""
    empty: list[list[float | None]] = [
        [None] * len(segment) if isinstance(segment, list) else []
        for segment in segments
    ]
    if (
        not isinstance(value, list)
        or len(value) != len(segments)
        or any(
            not isinstance(segment, list)
            or not isinstance(headings, list)
            or len(headings) != len(segment)
            for segment, headings in zip(segments, value, strict=True)
        )
    ):
        return empty
    return [
        [float(heading) if _valid_heading(heading) else None for heading in headings]
        for headings in value
    ]


def _valid_point(point: object) -> bool:
    return (
        isinstance(point, list | tuple)
        and len(point) in (2, 3)
        and all(
            isinstance(value, int | float)
            and not isinstance(value, bool)
            and math.isfinite(value)
            and abs(value) <= MAX_TRAIL_COORDINATE
            for value in point[:2]
        )
        and (len(point) == 2 or _valid_time(point[2]))
    )


def _valid_trail(value: object) -> bool:
    if not isinstance(value, dict):
        return False
    segments = value.get("segments")
    return (
        isinstance(value.get("id"), str)
        and (value.get("run_id") is None or isinstance(value.get("run_id"), str))
        and isinstance(value.get("map_key"), str)
        and all(
            _timestamp(value.get(key)) is not None for key in ("started_at", "ended_at")
        )
        and isinstance(segments, list)
        and 0 < len(segments) <= MAX_LIVE_TRAIL_POINTS
        and all(
            isinstance(segment, list) and all(_valid_point(point) for point in segment)
            for segment in segments
        )
        and sum(map(len, segments)) <= MAX_LIVE_TRAIL_POINTS
    )
