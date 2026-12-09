"""Keep private travel paths in the map frames where they were observed."""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, TypeGuard, override
from uuid import uuid4

from homeassistant.core import HomeAssistant
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from .const import DOMAIN
from .map_schema import RunTrailReference, TrailPoint
from .run_history import RUN_HISTORY_LIMIT, run_timestamp
from .trail_path import (
    TRAIL_STRAIGHT_STEP_METERS,
    TRAIL_TURN_ANGLE_RADIANS,
    TRAIL_TURN_STEP_METERS,
    is_jump,
    leaves_line,
    starts_segment,
    thin_segments_with_headings,
    went_unseen,
)

TRAIL_STORAGE_VERSION = 1
# Minor 2 records breaks where they happen; minor 1 broke only when drawn.
TRAIL_STORAGE_MINOR_VERSION = 2
TRAIL_SAVE_DELAY_SECONDS = 30
# Cleaning history holds managed and robot-started runs. Allow extra slots
# for runs that visit more than one coordinate frame.
MAX_TRAILS = RUN_HISTORY_LIMIT * 4
MAX_LIVE_TRAIL_POINTS = 4_000
MAX_SAVED_TRAIL_POINTS = 1_200
MAX_TRAIL_COORDINATE = 10_000.0
# Year 2100 in epoch seconds: a later pose time is a damaged record.
MAX_TRAIL_TIME = 4_102_444_800
LIVE_TRAIL_ID = "live"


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
    # Exact timestamp of the latest retained point, for matching native history.
    last_point_seen: float | None = None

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
        self._trails = _retain_trails(
            [
                trail
                for trail in (trails if isinstance(trails, list) else [])
                if _valid_trail(trail)
            ]
        )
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
            stored_seen = live.get("seen")
            last_seen = stored_seen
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
                last_point_seen=(
                    live["last_point_seen"]
                    if _valid_time(live.get("last_point_seen"))
                    else _legacy_last_point_upper_bound(last, stored_seen)
                ),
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
        seen = (
            observed_at
            if observed_at is not None and _valid_time(observed_at)
            else None
        )
        if self._live is None:
            live = _LiveTrail(key, run_id, map_key, dt_util.utcnow().isoformat())
            earlier = self._previous_visit(live)
            previous_seen = earlier.get("seen") if earlier else None
            if (
                seen is not None
                and _valid_time(previous_seen)
                and seen <= previous_seen
            ):
                return
            self._live = live
        live = self._live
        if seen is not None and live.seen is not None and seen < live.seen:
            return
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
        previous = (
            live.segments[-1][-2] if last and len(live.segments[-1]) > 1 else None
        )
        # A pose after a gap starts the next segment however close it is.
        if (
            last is not None
            and math.dist(last[:2], point) < step
            and not gap
            and not (previous is not None and leaves_line(previous, last, point))
        ):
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
        live.last_point_seen = seen
        if live.point_count() > MAX_LIVE_TRAIL_POINTS:
            # Half the points, the most shape-defining, and the newest.
            live.segments, live.headings = thin_segments_with_headings(
                live.segments,
                live.headings,
                MAX_LIVE_TRAIL_POINTS // 2 + 1,
            )
        self._schedule_save()

    def finish_native(self, started_at: str | None, ended_at: str | None) -> None:
        """Close an unowned path once native history covers its observed run."""
        live = self._live
        if live is None or live.run_id is not None:
            return
        start = run_timestamp(started_at)
        end = run_timestamp(ended_at)
        if start is None or end is None or not start <= live.started_at <= end:
            return
        latest_seen = (
            live.last_point_seen if live.last_point_seen is not None else live.seen
        )
        if latest_seen is not None and latest_seen > dt_util.as_timestamp(end):
            return
        self._live = None
        self._finish(live, end)

    def live(self, map_key: str | None) -> list[list[TrailPoint]] | None:
        """Return the current run's trail on this map, if one is being recorded."""
        path = self._live_path(map_key)
        return path[0] if path is not None else None

    def references(
        self,
        map_key: str | None,
        *,
        run_id: str | None = None,
        window: tuple[str, str | None] | None = None,
        native_active: bool = False,
    ) -> list[RunTrailReference]:
        """List recorded frames for one managed run or native time window."""
        live = self._live
        native_active = native_active and (live is None or live.run_id is None)
        show_live = (
            live is not None
            and live.map_key == map_key
            and (
                (run_id is not None and live.run_id == run_id)
                or (
                    native_active
                    and window is not None
                    and window[1] is None
                    and live.run_id is None
                    and live.started_at >= window[0]
                )
            )
        )
        matches: list[RunTrailReference] = [
            {
                "id": trail["id"],
                "map_session_key": trail["map_key"],
                "started_at": trail["started_at"],
            }
            for trail in self._trails
            if _matches_run(trail, run_id, window, native_active=native_active)
        ]
        if show_live and live is not None:
            earlier = self._previous_visit(live)
            matches = [
                trail
                for trail in matches
                if run_id is None or trail["map_session_key"] != live.map_key
            ]
            matches.append(
                {
                    "id": LIVE_TRAIL_ID,
                    "map_session_key": live.map_key,
                    "started_at": earlier["started_at"] if earlier else live.started_at,
                }
            )
        return sorted(matches, key=lambda trail: trail["started_at"])

    def archived_map_key(self, trail_id: str) -> str | None:
        """Resolve a saved trail's own frame, independently of the live map."""
        return next(
            (trail["map_key"] for trail in self._trails if trail["id"] == trail_id),
            None,
        )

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
            path = self._live_path(map_key)
            return path[1] if path is not None else None
        trail = next((item for item in self._trails if item["id"] == trail_id), None)
        if trail is None or map_key is None or trail["map_key"] != map_key:
            return None
        return _aligned_headings(trail["segments"], trail.get("headings"))

    def _live_path(
        self, map_key: str | None
    ) -> tuple[list[list[TrailPoint]], list[list[float | None]]] | None:
        live = self._live
        if live is None or live.map_key != map_key:
            return None
        earlier = self._previous_visit(live)
        if earlier is None:
            return [list(part) for part in live.segments], [
                list(part) for part in live.headings
            ]
        return _merge_visits(earlier, live, MAX_LIVE_TRAIL_POINTS)

    def _previous_visit(self, live: _LiveTrail) -> dict[str, Any] | None:
        return next(
            (
                trail
                for trail in self._trails
                if live.run_id is not None
                and trail["run_id"] == live.run_id
                and trail["map_key"] == live.map_key
            ),
            None,
        )

    def _finish(self, live: _LiveTrail, ended_at: str | None = None) -> None:
        """Save verified visits, including a short visit to a different frame."""
        ended_at = ended_at or dt_util.utcnow().isoformat()
        existing = self._previous_visit(live)
        if existing is not None:
            combined_segments, combined_headings = _merge_visits(
                existing,
                live,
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
        trail["seen"] = live.seen
        self._trails = _retain_trails([*self._trails, trail])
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
                    "last_point_seen": live.last_point_seen,
                }
                if live is not None
                else None
            ),
        }


def _matches_run(
    trail: dict[str, Any],
    run_id: str | None,
    window: tuple[str, str | None] | None,
    *,
    native_active: bool,
) -> bool:
    if run_id is not None:
        return bool(trail["run_id"] == run_id)
    if window is None or trail["run_id"] is not None:
        return False
    start, end = window
    return start <= str(trail["ended_at"]) and (
        (end is None and native_active) or str(trail["started_at"]) <= (end or start)
    )


def _retain_trails(trails: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Evict old managed runs together so a retained run keeps its frames."""
    if len(trails) <= MAX_TRAILS:
        return trails
    groups: dict[str, list[dict[str, Any]]] = {}
    for trail in reversed(trails):
        group = trail["run_id"] or trail["id"]
        groups.setdefault(group, []).append(trail)
    retained: set[str] = set()
    for visits in groups.values():
        room = MAX_TRAILS - len(retained)
        if retained and len(visits) > room:
            break
        retained.update(visit["id"] for visit in visits[:room])
    return [trail for trail in trails if trail["id"] in retained]


def _merge_visits(
    earlier: dict[str, Any], live: _LiveTrail, budget: int
) -> tuple[list[list[TrailPoint]], list[list[float | None]]]:
    segments = [[tuple(point) for point in part] for part in earlier["segments"]]
    headings = _aligned_headings(earlier["segments"], earlier.get("headings"))
    return thin_segments_with_headings(
        [*segments, *live.segments], [*headings, *live.headings], budget
    )


def _valid_time(value: object) -> TypeGuard[int | float]:
    return (
        isinstance(value, int | float)
        and not isinstance(value, bool)
        and math.isfinite(value)
        and 0 < value < MAX_TRAIL_TIME
    )


def _legacy_last_point_upper_bound(
    point: tuple[float, ...], seen: object
) -> float | None:
    """Bound old checkpoints using rounded point time and the latest pose time."""
    point_time = point[2] if len(point) == 3 and _valid_time(point[2]) else None
    seen_time = seen if _valid_time(seen) else None
    if point_time is None:
        return float(seen_time) if seen_time is not None else None
    rounded_upper_bound = float(point_time) + 0.5
    return (
        min(float(seen_time), rounded_upper_bound)
        if seen_time is not None
        else rounded_upper_bound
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
            run_timestamp(value.get(key)) is not None
            for key in ("started_at", "ended_at")
        )
        and isinstance(segments, list)
        and 0 < len(segments) <= MAX_LIVE_TRAIL_POINTS
        and all(
            isinstance(segment, list) and all(_valid_point(point) for point in segment)
            for segment in segments
        )
        and 0 < sum(map(len, segments)) <= MAX_LIVE_TRAIL_POINTS
    )
