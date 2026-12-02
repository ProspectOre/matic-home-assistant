"""Saved area frames and boundary correspondence checks."""

from __future__ import annotations

import hashlib
import math
import struct
from collections import deque
from collections.abc import Callable, Mapping, Sequence
from typing import Any

from .area_binding_geometry import (
    COORDINATE_QUANTIZATION_ERROR_MILLIMETERS,
    GUARD_MARGIN_MILLIMETERS,
    LOCAL_GEOMETRY_TOLERANCE_MILLIMETERS,
    MILLIMETERS_PER_METER,
    SEGMENT_QUANTIZATION_ERROR_MILLIMETERS,
    SEMANTIC_MARGIN_MILLIMETERS,
    SPATIAL_INDEX_CELL_MILLIMETERS,
    SPATIAL_INDEX_SAMPLE_MILLIMETERS,
    AreaBoundarySegment,
    AreaShape,
    clip_segment,
    occupancy_probes,
    point_near_segment,
    room_anchor_bounds_match,
    room_frame_matches,
    room_has_strong_frame_witnesses,
    translation_circle_key,
    translation_room_anchors,
)
from .area_geometry import GeometryTooComplex, RoomGeometryIndex
from .client import FloorPlan

_AREA_SHAPE_FINGERPRINT_DOMAIN = b"matic-area-shape\0"

MAX_LOCAL_SEGMENT_MATCH_SEGMENTS = 256
MAX_LOCAL_SEGMENT_MATCH_PAIRS = 16_384
MAX_LOCAL_SEGMENT_MATCH_WORK = 1_048_576

_SegmentMatch = tuple[int, int]

_SegmentContext = tuple[
    frozenset[int],
    frozenset[int],
    tuple[tuple[int, int], ...],
    frozenset[tuple[int, int]],
]


def area_shape_fingerprint(shape: AreaShape) -> str:
    """Fingerprint the immutable saved circles independently of the map."""
    digest = hashlib.sha256()
    digest.update(_AREA_SHAPE_FINGERPRINT_DOMAIN)
    digest.update(struct.pack(">I", len(shape)))
    for circle in shape:
        digest.update(struct.pack(">qqq", *circle))
    return digest.hexdigest()


def rooms_by_key(
    rooms: Sequence[Mapping[str, Any]],
) -> dict[str, Mapping[str, Any]] | None:
    """Index room snapshots by room key, or None when a key repeats."""
    indexed: dict[str, Mapping[str, Any]] = {}
    for room in rooms:
        if room["room_key"] in indexed:
            return None
        indexed[room["room_key"]] = room
    return indexed


def _matched_rooms(
    saved_rooms: Sequence[Mapping[str, Any]],
    circles: Sequence[Mapping[str, Any]],
    floor_plan: FloorPlan,
    room_geometry: RoomGeometryIndex,
) -> list[tuple[Mapping[str, Any], Mapping[str, Any]]] | None:
    """Pair saved and current room snapshots that hold the same circles.

    None means the saved rooms do not cover the circles exactly, a room key
    repeats, or a room now holds other circles.
    """
    expected = {translation_circle_key(circle) for circle in circles}
    if {key for room in saved_rooms for key in room["circle_keys"]} != expected:
        return None
    saved = rooms_by_key(saved_rooms)
    if saved is None:
        return None
    current = rooms_by_key(
        translation_room_anchors(floor_plan, circles, room_geometry=room_geometry)
    )
    if current is None or set(saved) != set(current):
        return None
    pairs = [(room, current[key]) for key, room in saved.items()]
    if any(set(room["circle_keys"]) != set(now["circle_keys"]) for room, now in pairs):
        return None
    return pairs


def saved_room_frames_match(
    saved_rooms: Sequence[Mapping[str, Any]],
    circles: Sequence[Mapping[str, Any]],
    floor_plan: FloorPlan,
    room_geometry: RoomGeometryIndex,
    *,
    failed_room_keys: set[str] | None = None,
    associations_valid: list[bool] | None = None,
) -> bool:
    """Check every room frame and collect those needing stronger proof.

    ``associations_valid`` distinguishes incomplete evidence from a complete
    association set whose frame checks failed. Callers may combine frame and
    strong evidence only for the latter.
    """
    if failed_room_keys is not None:
        failed_room_keys.clear()
    if associations_valid is not None:
        associations_valid[:] = [False]
    pairs = _matched_rooms(saved_rooms, circles, floor_plan, room_geometry)
    if pairs is None:
        return False
    if associations_valid is not None:
        associations_valid[0] = True
    all_frames_match = True
    for saved, current in pairs:
        if not room_anchor_bounds_match(saved, current) or not room_frame_matches(
            saved, current, room_geometry
        ):
            all_frames_match = False
            if failed_room_keys is not None:
                failed_room_keys.add(saved["room_key"])
    return all_frames_match


def saved_room_frames_have_strong_witnesses(
    saved_rooms: Sequence[Mapping[str, Any]],
    circles: Sequence[Mapping[str, Any]],
    floor_plan: FloorPlan,
    room_geometry: RoomGeometryIndex,
) -> bool:
    """Require exact circle-room associations and strong frame proof."""
    pairs = _matched_rooms(saved_rooms, circles, floor_plan, room_geometry)
    return pairs is not None and all(
        room_has_strong_frame_witnesses(saved, current, room_geometry)
        for saved, current in pairs
    )


def walls_match(
    saved_occupancy: Sequence[int],
    saved_segments: Sequence[AreaBoundarySegment],
    shape: AreaShape,
    occupancy: Sequence[int],
    segments: Sequence[AreaBoundarySegment],
    circles: Sequence[Mapping[str, Any]],
    room_geometry: RoomGeometryIndex,
) -> bool:
    """Return whether the walls near an area moved only within tolerance."""
    matches = _local_segment_correspondence(
        saved_segments, segments, shape, room_geometry=room_geometry
    )
    return matches is not None and (
        tuple(saved_occupancy) == tuple(occupancy)
        or _occupancy_changes_are_explained(
            saved_occupancy,
            occupancy,
            saved_segments,
            segments,
            shape,
            circles,
            matches,
            room_geometry=room_geometry,
        )
    )


def _local_segment_correspondence(
    saved: Sequence[AreaBoundarySegment],
    current: Sequence[AreaBoundarySegment],
    shape: AreaShape,
    *,
    room_geometry: RoomGeometryIndex | None = None,
) -> tuple[_SegmentMatch, ...] | None:
    """Find a tolerant one-to-one match for all semantically local segments.

    Segments in the 10 mm selection guard band may appear or disappear without
    invalidating an area, but a segment touching the original 25 cm
    neighborhood must be covered. Minimum-cost maximum matching avoids a
    first-fit choice consuming the wrong nearby segment.
    """
    charge_work = _segment_matching_work_charger(room_geometry)
    if (
        len(saved) > MAX_LOCAL_SEGMENT_MATCH_SEGMENTS
        or len(current) > MAX_LOCAL_SEGMENT_MATCH_SEGMENTS
    ):
        raise GeometryTooComplex("too many local segments to match")
    charge_work(len(saved) + len(current))
    saved_contexts = tuple(
        _segment_context(segment, shape, charge_work=charge_work) for segment in saved
    )
    current_contexts = tuple(
        _segment_context(segment, shape, charge_work=charge_work) for segment in current
    )
    saved_local = tuple(bool(context[0]) for context in saved_contexts)
    current_local = tuple(bool(context[0]) for context in current_contexts)
    current_by_cell: dict[tuple[int, int], list[int]] = {}
    for current_index, context in enumerate(current_contexts):
        charge_work(len(context[3]))
        for cell in context[3]:
            current_by_cell.setdefault(cell, []).append(current_index)

    compatible: list[tuple[int, int, int]] = []
    maximum_pair_cost = 0
    for saved_index, (saved_segment, saved_context) in enumerate(
        zip(saved, saved_contexts, strict=True)
    ):
        candidates: set[int] = set()
        for cell_x, cell_y in saved_context[3]:
            for neighbor_x in range(cell_x - 1, cell_x + 2):
                for neighbor_y in range(cell_y - 1, cell_y + 2):
                    charge_work(1)
                    cell_candidates = current_by_cell.get((neighbor_x, neighbor_y), ())
                    charge_work(len(cell_candidates))
                    candidates.update(cell_candidates)
        charge_work(len(candidates))
        for current_index in sorted(candidates):
            charge_work(max(1, len(shape)))
            if _local_segment_contexts_match(
                saved_segment,
                saved_context,
                current[current_index],
                current_contexts[current_index],
                shape,
            ):
                pair_cost = _segment_pair_cost(saved_segment, current[current_index])
                if len(compatible) >= MAX_LOCAL_SEGMENT_MATCH_PAIRS:
                    raise GeometryTooComplex("too many compatible local segments")
                charge_work(1)
                compatible.append((saved_index, current_index, pair_cost))
                maximum_pair_cost = max(maximum_pair_cost, pair_cost)

    node_count = len(saved) + len(current) + 2
    source = node_count - 2
    sink = node_count - 1
    graph: list[list[list[int]]] = [[] for _ in range(node_count)]
    charge_work(node_count)
    local_reward = maximum_pair_cost * (min(len(saved), len(current)) + 1) + 1

    for index, is_local in enumerate(saved_local):
        charge_work(1)
        _add_flow_edge(graph, source, index, -local_reward * int(is_local))
    for saved_index, current_index, pair_cost in compatible:
        charge_work(1)
        _add_flow_edge(graph, saved_index, len(saved) + current_index, pair_cost)
    for index, is_local in enumerate(current_local):
        charge_work(1)
        _add_flow_edge(
            graph,
            len(saved) + index,
            sink,
            -local_reward * int(is_local),
        )

    _minimum_cost_maximum_flow(
        graph,
        source,
        sink,
        stop_at_nonnegative=True,
        charge_work=charge_work,
    )
    matches_list = []
    for saved_index in range(len(saved)):
        for edge in graph[saved_index]:
            charge_work(1)
            if len(saved) <= edge[0] < len(saved) + len(current) and edge[2] == 0:
                matches_list.append((saved_index, edge[0] - len(saved)))
    matches = tuple(matches_list)
    required_score = sum(saved_local) + sum(current_local)
    charge_work(len(matches))
    matched_score = sum(
        int(saved_local[saved_index]) + int(current_local[current_index])
        for saved_index, current_index in matches
    )
    return matches if matched_score == required_score else None


def _segment_matching_work_charger(
    room_geometry: RoomGeometryIndex | None,
) -> Callable[[int], None]:
    """Bound matching work locally and charge the shared request budget."""
    remaining = MAX_LOCAL_SEGMENT_MATCH_WORK

    def charge(work: int = 1) -> None:
        nonlocal remaining
        if work > remaining:
            remaining = 0
            raise GeometryTooComplex("local segment matching work budget exhausted")
        remaining -= work
        if room_geometry is not None:
            room_geometry.charge_query_work(work)

    return charge


def _segment_pair_cost(saved: AreaBoundarySegment, current: AreaBoundarySegment) -> int:
    """Return the endpoint distance for the closer wall orientation."""
    direct = sum(abs(saved[index] - current[index]) for index in range(4))
    reversed_current = (current[2], current[3], current[0], current[1])
    reverse = sum(abs(saved[index] - reversed_current[index]) for index in range(4))
    return min(direct, reverse)


def _occupancy_changes_are_explained(
    saved_occupancy: Sequence[int],
    current_occupancy: Sequence[int],
    saved_segments: Sequence[AreaBoundarySegment],
    current_segments: Sequence[AreaBoundarySegment],
    shape: AreaShape,
    circles: Sequence[Mapping[str, Any]],
    segment_matches: Sequence[_SegmentMatch] | None = None,
    *,
    room_geometry: RoomGeometryIndex | None = None,
) -> bool:
    """Return whether every changed probe is explained by a moving wall pair."""
    charge_work = _segment_matching_work_charger(room_geometry)
    charge_work(len(circles))
    ordered_circles = sorted(
        (
            float(circle["x"]),
            float(circle["y"]),
            float(circle["radius"]),
        )
        for circle in circles
    )
    if (
        len(saved_occupancy) != len(shape)
        or len(current_occupancy) != len(shape)
        or len(ordered_circles) != len(shape)
    ):
        return False

    charge_work(len(saved_segments) + len(current_segments))
    saved_contexts = tuple(
        _segment_context(segment, shape, charge_work=charge_work)
        for segment in saved_segments
    )
    current_contexts = tuple(
        _segment_context(segment, shape, charge_work=charge_work)
        for segment in current_segments
    )
    if segment_matches is None:
        segment_matches = _local_segment_correspondence(
            saved_segments, current_segments, shape, room_geometry=room_geometry
        )
        if segment_matches is None:
            return False
    matches_by_cell: dict[tuple[int, int], set[_SegmentMatch]] = {}
    for match in segment_matches:
        saved_index, current_index = match
        cells = saved_contexts[saved_index][3] | current_contexts[current_index][3]
        charge_work(len(cells))
        for cell in cells:
            matches_by_cell.setdefault(cell, set()).add(match)

    for (
        (x, y, radius),
        saved_value,
        current_value,
    ) in zip(ordered_circles, saved_occupancy, current_occupancy, strict=True):
        changed = saved_value ^ current_value
        if not changed:
            continue
        probes = tuple(
            (probe_x * MILLIMETERS_PER_METER, probe_y * MILLIMETERS_PER_METER)
            for probe_x, probe_y in occupancy_probes(x, y, radius)
        )
        for probe_index, probe in enumerate(probes):
            if not changed & (1 << probe_index):
                continue
            probe_cell_x = math.floor(probe[0] / SPATIAL_INDEX_CELL_MILLIMETERS)
            probe_cell_y = math.floor(probe[1] / SPATIAL_INDEX_CELL_MILLIMETERS)
            candidates: set[_SegmentMatch] = set()
            for cell_x in range(probe_cell_x - 1, probe_cell_x + 2):
                for cell_y in range(probe_cell_y - 1, probe_cell_y + 2):
                    charge_work(1)
                    cell_candidates = matches_by_cell.get((cell_x, cell_y), ())
                    charge_work(len(cell_candidates))
                    candidates.update(cell_candidates)
            charge_work(len(candidates))
            explained = False
            for saved_index, current_index in candidates:
                charge_work(max(1, len(shape)))
                if _wall_pair_explains_probe(
                    saved_segments[saved_index],
                    saved_contexts[saved_index],
                    current_segments[current_index],
                    current_contexts[current_index],
                    probe,
                    shape,
                ):
                    explained = True
                    break
            if not explained:
                return False
    return True


def _wall_pair_explains_probe(
    saved: AreaBoundarySegment,
    saved_context: _SegmentContext,
    current: AreaBoundarySegment,
    current_context: _SegmentContext,
    probe: tuple[float, float],
    shape: AreaShape,
) -> bool:
    """Return whether one compatible wall pair can cross an occupancy probe."""
    if not point_near_segment(probe, saved) or not point_near_segment(probe, current):
        return False
    if not _local_segment_contexts_match(
        saved, saved_context, current, current_context, shape
    ):
        return False
    saved_distance = _signed_distance_to_supporting_line(probe, saved)
    current_distance = _signed_distance_to_supporting_line(probe, current)
    if saved_distance is None or current_distance is None:
        return False
    if saved == current:
        return abs(saved_distance) <= SEGMENT_QUANTIZATION_ERROR_MILLIMETERS
    saved_direction = (saved[2] - saved[0], saved[3] - saved[1])
    current_direction = (current[2] - current[0], current[3] - current[1])
    if (
        saved_direction[0] * current_direction[0]
        + saved_direction[1] * current_direction[1]
        < 0
    ):
        current_distance = -current_distance
    return (
        saved_distance * current_distance <= 0
        or abs(saved_distance) <= SEGMENT_QUANTIZATION_ERROR_MILLIMETERS
        or abs(current_distance) <= SEGMENT_QUANTIZATION_ERROR_MILLIMETERS
    )


def _signed_distance_to_supporting_line(
    point: tuple[float, float], segment: AreaBoundarySegment
) -> float | None:
    """Return an oriented point-to-source-wall distance."""
    start_x, start_y, end_x, end_y = segment
    delta_x = end_x - start_x
    delta_y = end_y - start_y
    length = math.hypot(delta_x, delta_y)
    if not length:
        return None
    return (delta_x * (point[1] - start_y) - delta_y * (point[0] - start_x)) / length


def _segment_context(
    segment: AreaBoundarySegment,
    shape: AreaShape,
    *,
    charge_work: Callable[[int], None] | None = None,
) -> _SegmentContext:
    """Precompute the local neighborhoods and endpoints for one source wall."""
    start = (segment[0], segment[1])
    end = (segment[2], segment[3])
    semantic: set[int] = set()
    guard: set[int] = set()
    guard_pieces: list[tuple[tuple[float, float], tuple[float, float]]] = []
    local_endpoints: set[tuple[int, int]] = set()
    for index, (center_x, center_y, radius) in enumerate(shape):
        if charge_work is not None:
            charge_work(1)
        semantic_bounds = (
            center_x - radius - SEMANTIC_MARGIN_MILLIMETERS,
            center_y - radius - SEMANTIC_MARGIN_MILLIMETERS,
            center_x + radius + SEMANTIC_MARGIN_MILLIMETERS,
            center_y + radius + SEMANTIC_MARGIN_MILLIMETERS,
        )
        if clip_segment(start, end, semantic_bounds) is not None:
            semantic.add(index)
        for point in (start, end):
            if (
                semantic_bounds[0] <= point[0] <= semantic_bounds[2]
                and semantic_bounds[1] <= point[1] <= semantic_bounds[3]
            ):
                local_endpoints.add(point)
        guard_bounds = (
            center_x - radius - GUARD_MARGIN_MILLIMETERS,
            center_y - radius - GUARD_MARGIN_MILLIMETERS,
            center_x + radius + GUARD_MARGIN_MILLIMETERS,
            center_y + radius + GUARD_MARGIN_MILLIMETERS,
        )
        guard_piece = clip_segment(start, end, guard_bounds)
        if guard_piece is not None:
            guard.add(index)
            guard_pieces.append(guard_piece)
    return (
        frozenset(semantic),
        frozenset(guard),
        tuple(sorted(local_endpoints)),
        _segment_spatial_cells(start, end, guard_pieces, charge_work=charge_work),
    )


def _segment_spatial_cells(
    start: tuple[int, int],
    end: tuple[int, int],
    pieces: Sequence[tuple[tuple[float, float], tuple[float, float]]],
    *,
    charge_work: Callable[[int], None] | None = None,
) -> frozenset[tuple[int, int]]:
    """Index the union of guard-clipped wall intervals into fixed cells."""
    delta_x = end[0] - start[0]
    delta_y = end[1] - start[1]
    length_squared = delta_x * delta_x + delta_y * delta_y
    if not length_squared:
        return frozenset(
            {
                (
                    math.floor(start[0] / SPATIAL_INDEX_CELL_MILLIMETERS),
                    math.floor(start[1] / SPATIAL_INDEX_CELL_MILLIMETERS),
                )
            }
            if pieces
            else set()
        )

    if charge_work is not None:
        charge_work(len(pieces))
    intervals = sorted(
        (
            ((piece[0][0] - start[0]) * delta_x + (piece[0][1] - start[1]) * delta_y)
            / length_squared,
            ((piece[1][0] - start[0]) * delta_x + (piece[1][1] - start[1]) * delta_y)
            / length_squared,
        )
        for piece in pieces
    )
    merged: list[list[float]] = []
    for lower, upper in intervals:
        if merged and lower <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], upper)
        else:
            merged.append([lower, upper])

    cells: set[tuple[int, int]] = set()
    maximum_delta = max(abs(delta_x), abs(delta_y))
    for lower, upper in merged:
        steps = max(
            1,
            math.ceil(
                maximum_delta * (upper - lower) / SPATIAL_INDEX_SAMPLE_MILLIMETERS
            ),
        )
        for step in range(steps + 1):
            if charge_work is not None:
                charge_work(1)
            ratio = lower + (upper - lower) * step / steps
            cells.add(
                (
                    math.floor(
                        (start[0] + ratio * delta_x) / SPATIAL_INDEX_CELL_MILLIMETERS
                    ),
                    math.floor(
                        (start[1] + ratio * delta_y) / SPATIAL_INDEX_CELL_MILLIMETERS
                    ),
                )
            )
    return frozenset(cells)


def _local_segment_contexts_match(
    saved: AreaBoundarySegment,
    saved_context: _SegmentContext,
    current: AreaBoundarySegment,
    current_context: _SegmentContext,
    shape: AreaShape,
) -> bool:
    """Compare two walls using their precomputed relevant neighborhoods."""
    saved_semantic, saved_guard, saved_local_endpoints, _saved_cells = saved_context
    current_semantic, current_guard, current_local_endpoints, _current_cells = (
        current_context
    )
    relevant = saved_semantic | current_semantic
    if not relevant or not relevant <= saved_guard & current_guard:
        return False

    saved_start = (saved[0], saved[1])
    saved_end = (saved[2], saved[3])
    current_start = (current[0], current[1])
    current_end = (current[2], current[3])
    for neighborhood in relevant:
        center_x, center_y, radius = shape[neighborhood]
        guard_bounds = (
            center_x - radius - GUARD_MARGIN_MILLIMETERS,
            center_y - radius - GUARD_MARGIN_MILLIMETERS,
            center_x + radius + GUARD_MARGIN_MILLIMETERS,
            center_y + radius + GUARD_MARGIN_MILLIMETERS,
        )
        saved_piece = clip_segment(saved_start, saved_end, guard_bounds)
        current_piece = clip_segment(current_start, current_end, guard_bounds)
        assert saved_piece is not None and current_piece is not None
        if not all(
            _point_near_supporting_line(point, current_start, current_end)
            for point in saved_piece
        ) or not all(
            _point_near_supporting_line(point, saved_start, saved_end)
            for point in current_piece
        ):
            return False

    return _endpoints_covered(saved_local_endpoints, (current_start, current_end)) and (
        _endpoints_covered(current_local_endpoints, (saved_start, saved_end))
    )


def _point_near_supporting_line(
    point: tuple[float, float],
    line_start: tuple[int, int],
    line_end: tuple[int, int],
) -> bool:
    """Return whether a point is within tolerance of an infinite source line."""
    delta_x = line_end[0] - line_start[0]
    delta_y = line_end[1] - line_start[1]
    length_squared = delta_x * delta_x + delta_y * delta_y
    if not length_squared:
        return _points_within_tolerance(point, line_start)
    cross = delta_x * (point[1] - line_start[1]) - delta_y * (point[0] - line_start[0])
    tolerance = (
        LOCAL_GEOMETRY_TOLERANCE_MILLIMETERS
        + 2 * SEGMENT_QUANTIZATION_ERROR_MILLIMETERS
    )
    return cross * cross <= tolerance * tolerance * length_squared


def _endpoints_covered(
    required: Sequence[tuple[int, int]], candidates: Sequence[tuple[int, int]]
) -> bool:
    """Return whether every local source endpoint has a tolerant counterpart."""
    return all(
        any(_points_within_tolerance(point, candidate) for candidate in candidates)
        for point in required
    )


def _points_within_tolerance(
    first: tuple[float, float], second: tuple[int, int]
) -> bool:
    """Compare endpoint coordinates with the two-wall rounding allowance."""
    tolerance = (
        LOCAL_GEOMETRY_TOLERANCE_MILLIMETERS
        + 2 * COORDINATE_QUANTIZATION_ERROR_MILLIMETERS
    )
    return all(
        abs(saved - current) <= tolerance
        for saved, current in zip(first, second, strict=True)
    )


def _add_flow_edge(
    graph: list[list[list[int]]], source: int, target: int, cost: int
) -> None:
    """Add one unit-capacity edge and its residual reverse edge."""
    graph[source].append([target, len(graph[target]), 1, cost])
    graph[target].append([source, len(graph[source]) - 1, 0, -cost])


def _minimum_cost_maximum_flow(
    graph: list[list[list[int]]],
    source: int,
    sink: int,
    *,
    stop_at_nonnegative: bool = False,
    charge_work: Callable[[int], None] | None = None,
) -> int:
    """Return the cost of a unit-capacity minimum-cost maximum flow."""
    total_cost = 0
    while True:
        if charge_work is not None:
            charge_work(len(graph) * 4)
        distances: list[int | None] = [None] * len(graph)
        previous_nodes = [-1] * len(graph)
        previous_edges = [-1] * len(graph)
        distances[source] = 0
        queue = deque([source])
        queued = [False] * len(graph)
        queued[source] = True
        while queue:
            if charge_work is not None:
                charge_work(1)
            node = queue.popleft()
            queued[node] = False
            distance = distances[node]
            assert distance is not None
            for edge_index, edge in enumerate(graph[node]):
                if charge_work is not None:
                    charge_work(1)
                target, _reverse, capacity, cost = edge
                candidate = distance + cost
                target_distance = distances[target]
                if capacity and (
                    target_distance is None or candidate < target_distance
                ):
                    distances[target] = candidate
                    previous_nodes[target] = node
                    previous_edges[target] = edge_index
                    if not queued[target]:
                        queue.append(target)
                        queued[target] = True
        if previous_nodes[sink] == -1:
            return total_cost
        sink_distance = distances[sink]
        assert sink_distance is not None
        if stop_at_nonnegative and sink_distance >= 0:
            return total_cost

        node = sink
        while node != source:
            if charge_work is not None:
                charge_work(1)
            previous = previous_nodes[node]
            edge = graph[previous][previous_edges[node]]
            edge[2] = 0
            graph[node][edge[1]][2] = 1
            total_cost += edge[3]
            node = previous
