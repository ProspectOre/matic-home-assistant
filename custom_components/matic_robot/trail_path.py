"""Where a robot trail breaks and which of its points it keeps.

Matic Map's live trail follows the same rules (``trail-path.ts``), held to
the cases in ``tests/fixtures/trail_path_v1.json``. A segment is a stretch
the robot was seen travelling; the map draws each one whole.
"""

from __future__ import annotations

import heapq
import math
from collections.abc import Sequence

from .map_schema import TrailPoint

# Consecutive straight poses closer than this to the last kept point add nothing.
TRAIL_STRAIGHT_STEP_METERS = 0.06
# Keep turns, steps back and steps aside more densely, so the trail follows
# tight curves and the robot's small moves.
TRAIL_TURN_STEP_METERS = 0.02
TRAIL_TURN_ANGLE_RADIANS = math.radians(15)
# Poses arrive several times a second, so a longer step between two is a
# relocalisation, not travel, and longer than this unseen leaves the path unknown.
TRAIL_JUMP_METERS = 1.0
TRAIL_GAP_SECONDS = 8.0


def starts_segment(
    last: TrailPoint, last_seen: float | None, point: TrailPoint, seen: float | None
) -> bool:
    """Return whether a kept pose begins a new segment instead of extending one."""
    return is_jump(last, point) or went_unseen(last_seen, seen)


def is_jump(last: TrailPoint, point: TrailPoint) -> bool:
    """Return whether one step is too long to be travel."""
    return math.dist(last[:2], point[:2]) > TRAIL_JUMP_METERS


def went_unseen(last_seen: float | None, seen: float | None) -> bool:
    """Return whether the robot was unseen too long for the path between to be known."""
    return (
        last_seen is not None
        and seen is not None
        and seen - last_seen > TRAIL_GAP_SECONDS
    )


def leaves_line(previous: TrailPoint, last: TrailPoint, point: Sequence[float]) -> bool:
    """Return whether a pose backs along the last kept step or steps aside from it.

    A short move back or a jog sideways is shorter than the straight step, so
    distance alone would drop it. Measured against the last kept step, a
    centimetre of wobble on a straight run stays under the turn step.
    """
    dx, dy = last[0] - previous[0], last[1] - previous[1]
    length = math.hypot(dx, dy)
    if not length:
        return False
    px, py = point[0] - last[0], point[1] - last[1]
    along = (px * dx + py * dy) / length
    across = abs(px * dy - py * dx) / length
    return along <= -TRAIL_TURN_STEP_METERS or across >= TRAIL_TURN_STEP_METERS


def thin_segments_with_headings(
    segments: Sequence[Sequence[TrailPoint]],
    headings: Sequence[Sequence[float | None]],
    limit: int,
) -> tuple[list[list[TrailPoint]], list[list[float | None]]]:
    """Thin segments and their parallel optional-heading arrays together."""
    empty: list[list[float | None]] = [[None] * len(segment) for segment in segments]
    aligned: Sequence[Sequence[float | None]] = (
        headings
        if len(headings) == len(segments)
        and all(
            len(values) == len(segment)
            for values, segment in zip(headings, segments, strict=True)
        )
        else empty
    )
    indices = _kept_indices(segments, limit, aligned)
    return (
        [
            [point for index, point in enumerate(segment) if index in kept]
            for segment, kept in zip(segments, indices, strict=True)
            if kept
        ],
        [
            [heading for index, heading in enumerate(values) if index in kept]
            for values, kept in zip(aligned, indices, strict=True)
            if kept
        ],
    )


def _kept_indices(
    segments: Sequence[Sequence[TrailPoint]],
    limit: int,
    headings: Sequence[Sequence[float | None]],
) -> list[set[int]]:
    """Return per-segment indices chosen by shape thinning."""
    paths = [
        (index, list(segment)) for index, segment in enumerate(segments) if segment
    ]
    ends = 0
    first = len(paths)
    while first and ends + min(2, len(paths[first - 1][1])) <= limit:
        first -= 1
        ends += min(2, len(paths[first][1]))
    paths = paths[first:]
    points = [point for _, path in paths for point in path]
    remaining = len(points)
    if remaining <= limit:
        kept: list[set[int]] = [set() for _ in segments]
        for index, _path in paths:
            kept[index] = set(range(len(segments[index])))
        return kept
    # Links between kept points; only a segment's interior can be removed.
    before = list(range(-1, len(points) - 1))
    after = list(range(1, len(points) + 1))
    candidates: set[int] = set()
    protected: set[int] = set()
    start = 0
    for segment_index, path in paths:
        candidates.update(range(start + 1, start + len(path) - 1))
        values = headings[segment_index]
        for index in range(len(path) - 1):
            if _is_backing_edge(
                path[index], path[index + 1], values[index], values[index + 1]
            ):
                protected.update((start + index, start + index + 1))
        start += len(path)
    removed = [False] * len(points)

    def weighed(index: int) -> tuple[int, float, int, int, int]:
        previous, following = before[index], after[index]
        weight = _weight(points[index], points[previous], points[following])
        # Non-backing geometry is removed first. Within each group, retain
        # the usual least-shape-defining and oldest-first ordering.
        return int(index in protected), weight, index, previous, following

    heap = [weighed(index) for index in sorted(candidates)]
    heapq.heapify(heap)
    while remaining > limit:
        _, _, index, previous, following = heapq.heappop(heap)
        if removed[index] or (before[index], after[index]) != (previous, following):
            continue
        removed[index] = True
        remaining -= 1
        after[previous], before[following] = following, previous
        for neighbour in (previous, following):
            if neighbour in candidates:
                heapq.heappush(heap, weighed(neighbour))
    kept_indices: list[set[int]] = [set() for _ in segments]
    start = 0
    for segment_index, path in paths:
        kept_indices[segment_index] = {
            index for index in range(len(path)) if not removed[start + index]
        }
        start += len(path)
    return kept_indices


def _is_backing_edge(
    first: TrailPoint,
    last: TrailPoint,
    first_heading: float | None,
    last_heading: float | None,
) -> bool:
    """Match the map's timed, short, same-heading reverse-edge predicate."""
    if (
        len(first) != 3
        or len(last) != 3
        or first_heading is None
        or last_heading is None
        or not _finite_number(first[2])
        or not _finite_number(last[2])
        or not _finite_number(first_heading)
        or not _finite_number(last_heading)
    ):
        return False
    elapsed = last[2] - first[2]
    dx, dy = last[0] - first[0], last[1] - first[1]
    distance = math.hypot(dx, dy)
    if (
        elapsed < 0
        or elapsed > 2
        or distance < 0.025
        or distance > 0.3
        or math.cos(last_heading - first_heading) < 0.9
    ):
        return False
    return all(
        dx * math.cos(heading) + dy * math.sin(heading) <= -0.75 * distance
        for heading in (first_heading, last_heading)
    )


def _finite_number(value: object) -> bool:
    return (
        isinstance(value, int | float)
        and not isinstance(value, bool)
        and math.isfinite(value)
    )


def _weight(point: TrailPoint, first: TrailPoint, last: TrailPoint) -> float:
    """Squared distance from ``point`` to the segment from ``first`` to ``last``."""
    dx, dy = last[0] - first[0], last[1] - first[1]
    px, py = point[0] - first[0], point[1] - first[1]
    length = dx * dx + dy * dy
    along = min(1.0, max(0.0, (px * dx + py * dy) / length)) if length else 0.0
    ex, ey = px - along * dx, py - along * dy
    return ex * ex + ey * ey
