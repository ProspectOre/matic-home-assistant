"""Bounded deterministic geometry for saved custom areas."""

from __future__ import annotations

import hashlib
import math
import struct
from collections import Counter
from collections.abc import Mapping, Sequence
from typing import Any

import probatio

from .area_binding_formats import MAX_SIGNED_64, MIN_SIGNED_64
from .area_geometry import AreaGeometry, GeometryTooComplex, RoomGeometryIndex
from .client import MAX_FLOOR_PLAN_BOUNDARY_POINTS, VOXEL_SCALE_METERS, FloorPlan

_FINGERPRINT_DOMAIN = b"matic-area-geometry\0"

# Layout tags inside the floor and neighbourhood digests. They are part of
# every stored digest, so they never change.
_FLOOR_DIGEST_TAG = 1

_NEIGHBOURHOOD_DIGEST_TAG = 4

SCOPED_FINGERPRINT_DOMAIN = b"matic-area-local-geometry\0"

_AREA_SHAPE_FINGERPRINT_DOMAIN = b"matic-area-shape\0"

MILLIMETERS_PER_METER = 1_000

_NEIGHBOURHOOD_UNITS_PER_METER = 100

_LOCAL_GEOMETRY_MARGIN_METERS = 0.25

LOCAL_GEOMETRY_TOLERANCE_MILLIMETERS = 10

LOCAL_GEOMETRY_TOLERANCE_METERS = (
    LOCAL_GEOMETRY_TOLERANCE_MILLIMETERS / MILLIMETERS_PER_METER
)

_ROOM_FRAME_TOLERANCE_MILLIMETERS = (
    math.ceil(VOXEL_SCALE_METERS * MILLIMETERS_PER_METER) + 1
)

_FRAME_WITNESS_MIN_TURN_DEGREES = 25

_FRAME_WITNESS_TURN_BUCKET_DEGREES = 5

_FRAME_WITNESS_EDGE_BUCKET_MILLIMETERS = 25

_FRAME_WITNESS_CONTEXT_RADIUS = 2

_FRAME_WITNESS_MIN_TURN_COVERAGE = 0.04

_FRAME_WITNESS_MIN_SPAN_FRACTION = 0.5

_FRAME_WITNESS_MIN_TRIANGLE_FRACTION = 0.05

COORDINATE_QUANTIZATION_ERROR_MILLIMETERS = 0.5

SEGMENT_QUANTIZATION_ERROR_MILLIMETERS = math.sqrt(
    2 * COORDINATE_QUANTIZATION_ERROR_MILLIMETERS**2
)

_NEIGHBORHOOD_QUANTIZATION_ERROR_MILLIMETERS = (
    3 * COORDINATE_QUANTIZATION_ERROR_MILLIMETERS
)

SEMANTIC_MARGIN_MILLIMETERS = math.ceil(
    _LOCAL_GEOMETRY_MARGIN_METERS * MILLIMETERS_PER_METER
    + _NEIGHBORHOOD_QUANTIZATION_ERROR_MILLIMETERS
)

GUARD_MARGIN_MILLIMETERS = math.ceil(
    (_LOCAL_GEOMETRY_MARGIN_METERS + LOCAL_GEOMETRY_TOLERANCE_METERS)
    * MILLIMETERS_PER_METER
    + _NEIGHBORHOOD_QUANTIZATION_ERROR_MILLIMETERS
)

SPATIAL_INDEX_CELL_MILLIMETERS = 100

SPATIAL_INDEX_SAMPLE_MILLIMETERS = SPATIAL_INDEX_CELL_MILLIMETERS // 2


MAX_STORED_LOCAL_SEGMENTS = MAX_FLOOR_PLAN_BOUNDARY_POINTS

_NEIGHBORHOOD_INDEX_CELL_METERS = 0.5

_MAX_NEIGHBORHOOD_QUERY_CELLS = 4_096

MAX_TRANSLATION_ROOM_ANCHORS = 256

MAX_TRANSLATION_ROOM_CIRCLE_ASSOCIATIONS = 8_192

MAX_ROOM_FRAME_POINTS = MAX_FLOOR_PLAN_BOUNDARY_POINTS

_QuantizedPoint = tuple[int, int]

_CanonicalPolygon = tuple[_QuantizedPoint, ...]

AreaBoundarySegment = tuple[int, int, int, int]

AreaShape = tuple[tuple[int, int, int], ...]

_LocalGeometry = tuple[AreaShape, tuple[int, ...], tuple[AreaBoundarySegment, ...]]


def room_geometry_index(floor_plan: FloorPlan) -> RoomGeometryIndex:
    """Build one bounded index lazily for a callback's area scan."""
    return RoomGeometryIndex(
        [
            {
                "room_id": room.id,
                "name": room.name,
                "boundary": [list(point) for point in room.boundary],
            }
            for room in floor_plan.rooms
        ]
    )


def floor_plan_geometry_fingerprint(floor_plan: FloorPlan) -> str:
    """Return a stable, name-independent fingerprint of mapped room geometry.

    Coordinates are quantized to millimeters. Polygon start position, winding,
    room order, room names, and protocol identifiers do not affect the result.
    Duplicate polygons remain significant so the digest cannot collapse rooms.
    """
    polygons = sorted(_canonical_polygon(room.boundary) for room in floor_plan.rooms)
    if not polygons:
        raise ValueError("floor plan has no room geometry")

    digest = hashlib.sha256()
    digest.update(_FINGERPRINT_DOMAIN)
    digest.update(struct.pack(">H", _FLOOR_DIGEST_TAG))
    digest.update(struct.pack(">I", len(polygons)))
    for polygon in polygons:
        digest.update(struct.pack(">I", len(polygon)))
        for x, y in polygon:
            digest.update(struct.pack(">qq", x, y))
    return digest.hexdigest()


def floor_identity(floor_plan: FloorPlan) -> dict[str, Any]:
    """Return the validated floor identity every binding records."""
    mission_id = floor_plan.mission_id
    if (
        isinstance(mission_id, bool)
        or not isinstance(mission_id, int)
        or not 0 <= mission_id <= 0xFFFFFFFF
    ):
        raise ValueError("floor plan mission id is invalid")
    partition_id = floor_plan.partition_protocol_id
    if not isinstance(partition_id, str) or not partition_id:
        raise ValueError("floor plan partition id is invalid")
    return {
        "mission_id": mission_id,
        "partition_id": partition_id,
        "geometry_sha256": floor_plan_geometry_fingerprint(floor_plan),
    }


def translation_invariant_geometry_fingerprint(floor_plan: FloorPlan) -> str:
    """Fingerprint room geometry after removing one global coordinate offset."""
    polygons = sorted(_canonical_polygon(room.boundary) for room in floor_plan.rooms)
    if not polygons:
        raise ValueError("floor plan has no room geometry")
    origin_x = min(point[0] for polygon in polygons for point in polygon)
    origin_y = min(point[1] for polygon in polygons for point in polygon)
    normalized = [
        tuple((x - origin_x, y - origin_y) for x, y in polygon) for polygon in polygons
    ]
    digest = hashlib.sha256()
    digest.update(b"matic-translation-invariant-floor-v1\0")
    digest.update(struct.pack(">I", len(normalized)))
    for polygon in normalized:
        digest.update(struct.pack(">I", len(polygon)))
        for x, y in polygon:
            digest.update(struct.pack(">qq", x, y))
    return digest.hexdigest()


def _translation_room_key(room: Any) -> str:
    """Hash stable room identity without persisting private protocol IDs."""
    digest = hashlib.sha256()
    digest.update(b"matic-room-frame-key-v1\0")
    for value in (room.id, room.protocol_id):
        encoded = value.encode("utf-8")
        digest.update(struct.pack(">I", len(encoded)))
        digest.update(encoded)
    wire_id = bytes(room.id_wire)
    digest.update(struct.pack(">I", len(wire_id)))
    digest.update(wire_id)
    return digest.hexdigest()


def translation_circle_key(circle: Mapping[str, Any]) -> str:
    """Identify a saved circle independently of list order."""
    digest = hashlib.sha256()
    digest.update(b"matic-room-frame-circle-v1\0")
    digest.update(
        struct.pack(
            ">qqq",
            _quantize_coordinate(float(circle["x"])),
            _quantize_coordinate(float(circle["y"])),
            _quantize_coordinate(float(circle["radius"])),
        )
    )
    return digest.hexdigest()


def _bounds_within_tolerance(
    old: Sequence[int], new: Sequence[int], *, tolerance: int
) -> bool:
    return all(
        abs(new_value - old_value) <= tolerance
        for old_value, new_value in zip(old, new, strict=True)
    )


def room_frame_matches(
    saved: Mapping[str, Any],
    current: Mapping[str, Any],
    room_geometry: RoomGeometryIndex,
) -> bool:
    """Keep a room's absolute frame through interior outline refinements.

    Compare eight directional extrema against the other boundary in both
    directions. Unlike a bounding box alone, these are actual boundary points.
    This tolerates retessellation and edits away from the frame landmarks;
    local walls and occupancy must still pass the independent area checks.
    Never replace the saved reference with a tolerated intermediate map.
    """
    old: list[list[int]] = saved["boundary_mm"]
    new: list[list[int]] = current["boundary_mm"]
    room_geometry.charge_query_work(len(old) + len(new))
    if old == new:
        return True
    directions = ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1))
    room_geometry.charge_query_work((len(old) + len(new)) * len(directions))
    old_landmarks: list[_QuantizedPoint] = []
    new_landmarks: list[_QuantizedPoint] = []
    for dx, dy in directions:
        old_extreme = max(old, key=lambda p: (p[0] * dx + p[1] * dy, p[0], p[1]))
        new_extreme = max(new, key=lambda p: (p[0] * dx + p[1] * dy, p[0], p[1]))
        old_landmarks.append((old_extreme[0], old_extreme[1]))
        new_landmarks.append((new_extreme[0], new_extreme[1]))
    deltas = {
        (new_point[0] - old_point[0], new_point[1] - old_point[1])
        for old_point, new_point in zip(old_landmarks, new_landmarks, strict=True)
    }
    # Translation-normalized room hashes do not establish an absolute frame.
    if len(deltas) == 1 and next(iter(deltas)) != (0, 0):
        return False
    old_unique = set(old_landmarks)
    new_unique = set(new_landmarks)
    # Fixed landmarks must remain the corresponding directional extrema.
    # Merely retaining an old corner as a collinear contour vertex does not
    # establish that the room frame is unchanged.
    fixed_landmarks = {
        old_point
        for old_point, new_point in zip(old_landmarks, new_landmarks, strict=True)
        if old_point == new_point
    }
    # Boundary snapshots are rounded to millimeters. Points on one short edge
    # can therefore remain exactly fixed after a small rotation while the far
    # end moves visibly. Require fixed extrema to span at least half the saved
    # landmark diameter, allowing 2 mm for rounding at both ends. This bounds
    # hidden frame drift; it cannot detect motion that rounds to the same
    # millimeter coordinates. There are at most eight extrema, so pairwise
    # work is constant and explicitly budgeted.
    room_geometry.charge_query_work(
        len(old_unique) * (len(old_unique) - 1) // 2
        + len(fixed_landmarks) * (len(fixed_landmarks) - 1) // 2
    )
    old_points = tuple(old_unique)
    fixed_points = tuple(fixed_landmarks)
    room_span_squared = max(
        (
            (left[0] - right[0]) ** 2 + (left[1] - right[1]) ** 2
            for index, left in enumerate(old_points)
            for right in old_points[index + 1 :]
        ),
        default=0,
    )
    fixed_span_squared = max(
        (
            (left[0] - right[0]) ** 2 + (left[1] - right[1]) ** 2
            for index, left in enumerate(fixed_points)
            for right in fixed_points[index + 1 :]
        ),
        default=0,
    )
    required_fixed_span = max(0, (math.isqrt(room_span_squared) + 1) // 2 - 2)
    room_geometry.charge_query_work(len(new))
    room_geometry.charge_query_work(len(old))
    old_area = sum(
        old[index][0] * old[(index + 1) % len(old)][1]
        - old[(index + 1) % len(old)][0] * old[index][1]
        for index in range(len(old))
    )
    if (
        len(fixed_landmarks) < 2
        or math.isqrt(fixed_span_squared) < required_fixed_span
        or old_area == 0
    ):
        return False
    for source, target in ((old_unique, new), (new_unique, old)):
        for point in source:
            for index, start in enumerate(target):
                room_geometry.charge_query_work()
                end = target[(index + 1) % len(target)]
                if point_near_segment(
                    point,
                    (start[0], start[1], end[0], end[1]),
                    tolerance=_ROOM_FRAME_TOLERANCE_MILLIMETERS,
                ):
                    break
            else:
                return False
    return True


def _turn_witness_features(
    boundary: Sequence[Sequence[int]],
) -> tuple[tuple[_QuantizedPoint, tuple[tuple[int, int, int], ...]], ...]:
    """Describe genuine turns with a bounded, reversal-invariant context."""
    points = tuple((int(point[0]), int(point[1])) for point in boundary)
    turns: list[tuple[_QuantizedPoint, tuple[int, int, int]]] = []
    for index, point in enumerate(points):
        previous = points[index - 1]
        following = points[(index + 1) % len(points)]
        incoming = (point[0] - previous[0], point[1] - previous[1])
        outgoing = (following[0] - point[0], following[1] - point[1])
        cross = incoming[0] * outgoing[1] - incoming[1] * outgoing[0]
        if cross == 0:
            continue
        dot = incoming[0] * outgoing[0] + incoming[1] * outgoing[1]
        angle = abs(math.degrees(math.atan2(cross, dot)))
        if angle < _FRAME_WITNESS_MIN_TURN_DEGREES:
            continue
        turns.append(
            (
                point,
                (
                    round(angle / _FRAME_WITNESS_TURN_BUCKET_DEGREES),
                    round(
                        math.hypot(*incoming) / _FRAME_WITNESS_EDGE_BUCKET_MILLIMETERS
                    ),
                    round(
                        math.hypot(*outgoing) / _FRAME_WITNESS_EDGE_BUCKET_MILLIMETERS
                    ),
                ),
            )
        )
    if len(turns) < 3:
        return ()

    features = []
    for index, (point, _feature) in enumerate(turns):
        context = tuple(
            turns[(index + offset) % len(turns)][1]
            for offset in range(
                -_FRAME_WITNESS_CONTEXT_RADIUS,
                _FRAME_WITNESS_CONTEXT_RADIUS + 1,
            )
        )
        reversed_context = tuple(
            (angle, outgoing, incoming)
            for angle, incoming, outgoing in reversed(context)
        )
        features.append((point, min(context, reversed_context)))
    return tuple(features)


def room_has_strong_frame_witnesses(
    saved: Mapping[str, Any],
    current: Mapping[str, Any],
    room_geometry: RoomGeometryIndex,
) -> bool:
    """Prove an absolute room frame from unique, distributed saved turns.

    Witnesses are immutable integer-millimeter boundary points. Repeated
    contour motifs are ambiguous and cannot establish a frame. The three-point
    area condition prevents a single fixed corner or a short edge from serving
    as evidence for a two-dimensional coordinate frame.
    """
    old = saved.get("boundary_mm")
    new = current.get("boundary_mm")
    if not isinstance(old, list) or not isinstance(new, list):
        return False
    if len(old) < 3 or len(new) < 3:
        return False
    # Cover feature extraction plus the bounded extreme/match comparisons up
    # front. If this optional proof cannot fit, leave the room frame and local
    # validation budget intact instead of consuming it on a failed attempt.
    if not room_geometry.try_charge_query_work(
        (len(old) + len(new)) * 64, reserve=10_000
    ):
        return False
    try:
        old_features = _turn_witness_features(old)
        new_features = _turn_witness_features(new)
    except IndexError, TypeError, ValueError, OverflowError:
        return False
    if not old_features or not new_features:
        return False

    old_counts = Counter(feature for _point, feature in old_features)
    new_counts = Counter(feature for _point, feature in new_features)
    new_by_point = dict(new_features)
    matches = tuple(
        point
        for point, feature in old_features
        if old_counts[feature] == 1
        and new_counts[feature] == 1
        and new_by_point.get(point) == feature
    )
    minimum_matches = max(
        3,
        math.ceil(
            min(len(old_features), len(new_features)) * _FRAME_WITNESS_MIN_TURN_COVERAGE
        ),
    )
    if len(matches) < minimum_matches:
        return False

    # The bounding-box diagonal is a conservative upper bound on room
    # diameter. Directional extrema give a small deterministic candidate set;
    # testing each pair against all witnesses stays linear in boundary size.
    min_x = min(point[0] for point in old)
    max_x = max(point[0] for point in old)
    min_y = min(point[1] for point in old)
    max_y = max(point[1] for point in old)
    diameter_bound = math.hypot(max_x - min_x, max_y - min_y)
    # Three genuine turns already imply a nonzero boundary diameter.
    required_span = diameter_bound * _FRAME_WITNESS_MIN_SPAN_FRACTION
    required_twice_area = (
        2 * diameter_bound * diameter_bound * _FRAME_WITNESS_MIN_TRIANGLE_FRACTION
    )
    extremes: set[_QuantizedPoint] = set()
    for dx, dy in (
        (1, 0),
        (-1, 0),
        (0, 1),
        (0, -1),
        (1, 1),
        (1, -1),
        (-1, 1),
        (-1, -1),
    ):
        extremes.add(
            max(matches, key=lambda point: (point[0] * dx + point[1] * dy, point))
        )
    candidates = tuple(extremes)
    for index, left in enumerate(candidates):
        for right in candidates[index + 1 :]:
            if math.dist(left, right) < required_span:
                continue
            if (
                max(
                    (
                        abs(
                            (right[0] - left[0]) * (point[1] - left[1])
                            - (right[1] - left[1]) * (point[0] - left[0])
                        )
                        for point in matches
                    ),
                    default=0,
                )
                >= required_twice_area
            ):
                return True
    return False


def room_bounds(boundary: Sequence[Sequence[int]]) -> list[int]:
    """Return a millimeter room boundary's axis-aligned bounds."""
    return [
        min(point[0] for point in boundary),
        min(point[1] for point in boundary),
        max(point[0] for point in boundary),
        max(point[1] for point in boundary),
    ]


def room_anchor_bounds_match(
    saved: Mapping[str, Any], current: Mapping[str, Any]
) -> bool:
    """Return whether two room snapshots keep their bounds within a voxel."""
    return _bounds_within_tolerance(
        room_bounds(saved["boundary_mm"]),
        room_bounds(current["boundary_mm"]),
        tolerance=_ROOM_FRAME_TOLERANCE_MILLIMETERS,
    )


def translation_room_anchors(
    floor_plan: FloorPlan,
    circles: Sequence[Mapping[str, Any]],
    *,
    room_geometry: RoomGeometryIndex | None = None,
) -> list[dict[str, Any]]:
    """Snapshot each room that contains a saved circle center."""
    if len(floor_plan.rooms) > MAX_TRANSLATION_ROOM_ANCHORS:
        raise ValueError("too many rooms for scoped area frame anchors")
    if room_geometry is None:
        room_geometry = RoomGeometryIndex(
            [
                {
                    "room_id": room.id,
                    "name": room.name,
                    "boundary": [list(point) for point in room.boundary],
                }
                for room in floor_plan.rooms
            ]
        )
    circle_keys_by_room: dict[int, set[str]] = {}
    association_count = 0
    for circle in circles:
        circle_key = translation_circle_key(circle)
        for index in room_geometry.containing_indices(
            float(circle["x"]),
            float(circle["y"]),
            LOCAL_GEOMETRY_TOLERANCE_METERS,
        ):
            keys = circle_keys_by_room.setdefault(index, set())
            if circle_key not in keys:
                if association_count >= MAX_TRANSLATION_ROOM_CIRCLE_ASSOCIATIONS:
                    raise ValueError("too many circle-room frame anchors")
                room_geometry.charge_query_work()
                keys.add(circle_key)
                association_count += 1
    anchors = []
    point_count = 0
    for index, room in enumerate(floor_plan.rooms):
        circle_keys = circle_keys_by_room.get(index)
        if not circle_keys:
            continue
        room_geometry.charge_query_work(len(room.boundary))
        polygon = _canonical_polygon(room.boundary)
        point_count += len(polygon)
        if point_count > MAX_ROOM_FRAME_POINTS:
            raise ValueError("too many room frame boundary points")
        anchors.append(
            {
                "room_key": _translation_room_key(room),
                "circle_keys": sorted(circle_keys),
                "boundary_mm": [list(point) for point in polygon],
            }
        )
    return anchors


class NeighbourhoodWorkExhausted(GeometryTooComplex):
    """The neighbourhood digest ran out of work after the circles validated."""


def neighbourhood_fingerprint(
    floor_plan: FloorPlan,
    circles: Sequence[Mapping[str, Any]],
    *,
    center_tolerance: float = 0.0,
    room_geometry: RoomGeometryIndex | None = None,
) -> str:
    """Digest each circle with its occupancy and the walls around it."""
    room_geometry = room_geometry or room_geometry_index(floor_plan)
    normalized = _validate_area_circles(
        floor_plan,
        circles,
        center_tolerance=center_tolerance,
        room_geometry=room_geometry,
    )
    try:
        ordered = sorted(
            (float(circle["x"]), float(circle["y"]), float(circle["radius"]))
            for circle in normalized
        )
        digest = hashlib.sha256()
        digest.update(SCOPED_FINGERPRINT_DOMAIN)
        digest.update(struct.pack(">H", _NEIGHBOURHOOD_DIGEST_TAG))
        digest.update(struct.pack(">I", len(ordered)))
        for x, y, radius in ordered:
            digest.update(
                struct.pack(
                    ">qqq",
                    _quantize_coordinate(x),
                    _quantize_coordinate(y),
                    _quantize_coordinate(radius),
                )
            )
            probes = occupancy_probes(x, y, radius)
            occupancy = sum(
                int(room_geometry.contains(probe_x, probe_y)) << index
                for index, (probe_x, probe_y) in enumerate(probes)
            )
            digest.update(struct.pack(">H", occupancy))
            neighborhood = (
                x - radius - _LOCAL_GEOMETRY_MARGIN_METERS,
                y - radius - _LOCAL_GEOMETRY_MARGIN_METERS,
                x + radius + _LOCAL_GEOMETRY_MARGIN_METERS,
                y + radius + _LOCAL_GEOMETRY_MARGIN_METERS,
            )
            segments: Counter[AreaBoundarySegment] = Counter()
            for room in floor_plan.rooms:
                boundary = room.boundary
                for start, end in zip(
                    boundary, (*boundary[1:], boundary[0]), strict=True
                ):
                    room_geometry.charge_query_work()
                    clipped = clip_segment(start, end, neighborhood)
                    if clipped is None:
                        continue
                    first = (
                        _quantize(clipped[0][0], _NEIGHBOURHOOD_UNITS_PER_METER),
                        _quantize(clipped[0][1], _NEIGHBOURHOOD_UNITS_PER_METER),
                    )
                    second = (
                        _quantize(clipped[1][0], _NEIGHBOURHOOD_UNITS_PER_METER),
                        _quantize(clipped[1][1], _NEIGHBOURHOOD_UNITS_PER_METER),
                    )
                    if second < first:
                        first, second = second, first
                    segments[(*first, *second)] += 1
            room_geometry.charge_query_work(len(segments))
            digest.update(struct.pack(">I", sum(segments.values())))
            for segment, multiplicity in sorted(segments.items()):
                digest.update(struct.pack(">qqqqI", *segment, multiplicity))
        return digest.hexdigest()
    except GeometryTooComplex as error:
        raise NeighbourhoodWorkExhausted(
            "area neighbourhood digest work budget exhausted after circle validation"
        ) from error


def area_geometry_components(
    floor_plan: FloorPlan,
    circles: Sequence[Mapping[str, Any]],
    *,
    center_tolerance: float = 0.0,
    room_geometry: RoomGeometryIndex | None = None,
) -> _LocalGeometry:
    """Return canonical private area shape, occupancy, and nearby segments."""
    room_geometry = room_geometry or room_geometry_index(floor_plan)
    room_geometry.charge_query_work(
        sum(len(room.boundary) for room in floor_plan.rooms)
    )
    normalized = _validate_area_circles(
        floor_plan,
        circles,
        center_tolerance=center_tolerance,
        room_geometry=room_geometry,
    )
    room_geometry.charge_query_work(len(normalized))
    ordered_float = sorted(
        (
            float(circle["x"]),
            float(circle["y"]),
            float(circle["radius"]),
        )
        for circle in normalized
    )
    shape = tuple(
        (
            _quantize_coordinate(x),
            _quantize_coordinate(y),
            _quantize_coordinate(radius),
        )
        for x, y, radius in ordered_float
    )
    neighborhoods = tuple(
        (
            x
            - radius
            - _LOCAL_GEOMETRY_MARGIN_METERS
            - LOCAL_GEOMETRY_TOLERANCE_METERS,
            y
            - radius
            - _LOCAL_GEOMETRY_MARGIN_METERS
            - LOCAL_GEOMETRY_TOLERANCE_METERS,
            x
            + radius
            + _LOCAL_GEOMETRY_MARGIN_METERS
            + LOCAL_GEOMETRY_TOLERANCE_METERS,
            y
            + radius
            + _LOCAL_GEOMETRY_MARGIN_METERS
            + LOCAL_GEOMETRY_TOLERANCE_METERS,
        )
        for x, y, radius in ordered_float
    )
    neighborhood_index: dict[tuple[int, int], set[int]] = {}
    for index, neighborhood in enumerate(neighborhoods):
        first_x = math.floor(neighborhood[0] / _NEIGHBORHOOD_INDEX_CELL_METERS)
        first_y = math.floor(neighborhood[1] / _NEIGHBORHOOD_INDEX_CELL_METERS)
        last_x = math.floor(neighborhood[2] / _NEIGHBORHOOD_INDEX_CELL_METERS)
        last_y = math.floor(neighborhood[3] / _NEIGHBORHOOD_INDEX_CELL_METERS)
        for cell_x in range(first_x, last_x + 1):
            for cell_y in range(first_y, last_y + 1):
                neighborhood_index.setdefault((cell_x, cell_y), set()).add(index)

    segments: list[AreaBoundarySegment] = []
    for room in floor_plan.rooms:
        boundary = room.boundary
        for start, end in zip(boundary, (*boundary[1:], boundary[0]), strict=True):
            room_geometry.charge_query_work()
            first_x = math.floor(
                min(start[0], end[0]) / _NEIGHBORHOOD_INDEX_CELL_METERS
            )
            first_y = math.floor(
                min(start[1], end[1]) / _NEIGHBORHOOD_INDEX_CELL_METERS
            )
            last_x = math.floor(max(start[0], end[0]) / _NEIGHBORHOOD_INDEX_CELL_METERS)
            last_y = math.floor(max(start[1], end[1]) / _NEIGHBORHOOD_INDEX_CELL_METERS)
            cell_count = (last_x - first_x + 1) * (last_y - first_y + 1)
            if cell_count > _MAX_NEIGHBORHOOD_QUERY_CELLS:
                candidate_neighborhoods = tuple(range(len(neighborhoods)))
            else:
                candidates: set[int] = set()
                for cell_x in range(first_x, last_x + 1):
                    for cell_y in range(first_y, last_y + 1):
                        room_geometry.charge_query_work()
                        for index in neighborhood_index.get((cell_x, cell_y), ()):
                            room_geometry.charge_query_work()
                            candidates.add(index)
                candidate_neighborhoods = tuple(sorted(candidates))
            intersects = False
            for index in candidate_neighborhoods:
                room_geometry.charge_query_work()
                if clip_segment(start, end, neighborhoods[index]) is not None:
                    intersects = True
                    break
            if not intersects:
                continue
            first = (
                _quantize_coordinate(start[0]),
                _quantize_coordinate(start[1]),
            )
            second = (
                _quantize_coordinate(end[0]),
                _quantize_coordinate(end[1]),
            )
            if second < first:
                first, second = second, first
            segments.append((*first, *second))
            if len(segments) > MAX_STORED_LOCAL_SEGMENTS:
                raise ValueError("too many local floor-plan segments")
    room_geometry.charge_query_work(len(segments))

    occupancy_values = []
    for x, y, radius in ordered_float:
        probes = occupancy_probes(x, y, radius)
        occupancy = sum(
            int(room_geometry.contains(probe_x, probe_y)) << index
            for index, (probe_x, probe_y) in enumerate(probes)
        )
        occupancy_values.append(occupancy)
    return shape, tuple(occupancy_values), tuple(sorted(segments))


def occupancy_probes(
    x: float, y: float, radius: float
) -> tuple[tuple[float, float], ...]:
    """Return the exact floating-point probes used by occupancy evidence."""
    probe_radius = radius + _LOCAL_GEOMETRY_MARGIN_METERS
    diagonal = probe_radius / math.sqrt(2)
    return (
        (x, y),
        (x - probe_radius, y),
        (x + probe_radius, y),
        (x, y - probe_radius),
        (x, y + probe_radius),
        (x - diagonal, y - diagonal),
        (x - diagonal, y + diagonal),
        (x + diagonal, y - diagonal),
        (x + diagonal, y + diagonal),
    )


def _validate_area_circles(
    floor_plan: FloorPlan,
    circles: Sequence[Mapping[str, Any]],
    *,
    center_tolerance: float = 0.0,
    room_geometry: RoomGeometryIndex | None = None,
) -> list[dict[str, float]]:
    """Validate saved circles against the mapped floor without exposing them."""
    rooms = [
        {
            "room_id": room.id,
            "name": room.name,
            "boundary": [list(point) for point in room.boundary],
        }
        for room in floor_plan.rooms
    ]
    try:
        return AreaGeometry(rooms).validate(
            circles,
            center_tolerance=center_tolerance,
            geometry=room_geometry,
        )
    except probatio.Invalid as err:
        raise ValueError("area circles are invalid for the mapped floor") from err


def point_near_segment(
    point: tuple[float, float],
    segment: AreaBoundarySegment,
    *,
    tolerance: float | None = None,
) -> bool:
    """Return whether a probe is near a millimeter-quantized source wall."""
    start_x, start_y, end_x, end_y = segment
    delta_x = end_x - start_x
    delta_y = end_y - start_y
    length_squared = delta_x * delta_x + delta_y * delta_y
    nearest_x: float
    nearest_y: float
    if not length_squared:
        nearest_x = start_x
        nearest_y = start_y
    else:
        projection = (
            (point[0] - start_x) * delta_x + (point[1] - start_y) * delta_y
        ) / length_squared
        projection = min(1.0, max(0.0, projection))
        nearest_x = start_x + projection * delta_x
        nearest_y = start_y + projection * delta_y
    distance_x = point[0] - nearest_x
    distance_y = point[1] - nearest_y
    if tolerance is None:
        tolerance = (
            LOCAL_GEOMETRY_TOLERANCE_MILLIMETERS
            + SEGMENT_QUANTIZATION_ERROR_MILLIMETERS
        )
    return distance_x * distance_x + distance_y * distance_y <= tolerance * tolerance


def clip_segment(
    start: tuple[float, float],
    end: tuple[float, float],
    bounds: tuple[float, float, float, float],
) -> tuple[tuple[float, float], tuple[float, float]] | None:
    """Clip a line segment to an axis-aligned local area neighborhood."""
    start_x, start_y = start
    delta_x = end[0] - start_x
    delta_y = end[1] - start_y
    minimum_x, minimum_y, maximum_x, maximum_y = bounds
    lower = 0.0
    upper = 1.0
    for direction, offset in (
        (-delta_x, start_x - minimum_x),
        (delta_x, maximum_x - start_x),
        (-delta_y, start_y - minimum_y),
        (delta_y, maximum_y - start_y),
    ):
        if direction == 0:
            if offset < 0:
                return None
            continue
        ratio = offset / direction
        if direction < 0:
            if ratio > upper:
                return None
            lower = max(lower, ratio)
        else:
            if ratio < lower:
                return None
            upper = min(upper, ratio)
    return (
        (start_x + lower * delta_x, start_y + lower * delta_y),
        (start_x + upper * delta_x, start_y + upper * delta_y),
    )


def _canonical_polygon(boundary: tuple[tuple[float, float], ...]) -> _CanonicalPolygon:
    """Canonicalize one polygon across closure, rotation, and winding."""
    points: list[_QuantizedPoint] = []
    for raw_x, raw_y in boundary:
        point = (_quantize_coordinate(raw_x), _quantize_coordinate(raw_y))
        if not points or point != points[-1]:
            points.append(point)
    if len(points) > 1 and points[0] == points[-1]:
        points.pop()
    if len(points) < 3 or len(set(points)) < 3:
        raise ValueError("room boundary has fewer than three distinct points")

    forward = _smallest_rotation(tuple(points))
    reverse = _smallest_rotation(tuple(reversed(points)))
    return min(forward, reverse)


def _smallest_rotation(points: _CanonicalPolygon) -> _CanonicalPolygon:
    """Return the lexicographically smallest cyclic rotation."""
    count = len(points)
    doubled = points + points
    first = 0
    second = 1
    offset = 0
    while first < count and second < count and offset < count:
        first_value = doubled[first + offset]
        second_value = doubled[second + offset]
        if first_value == second_value:
            offset += 1
            continue
        if first_value > second_value:
            first += offset + 1
            if first <= second:
                first = second + 1
        else:
            second += offset + 1
            if second <= first:
                second = first + 1
        offset = 0
    start = min(first, second)
    return points[start:] + points[:start]


def _quantize_coordinate(value: float) -> int:
    """Convert finite meters to signed millimeters, normalizing negative zero."""
    return _quantize(value, MILLIMETERS_PER_METER)


def _quantize(value: float, units_per_meter: int) -> int:
    """Convert finite meters to a bounded signed integer unit."""
    numeric = float(value)
    if not math.isfinite(numeric):
        raise ValueError("room boundary coordinates must be finite")
    scaled = numeric * units_per_meter
    if not math.isfinite(scaled):
        raise ValueError("room boundary coordinate is out of range")
    quantized = math.floor(scaled + 0.5) if scaled >= 0 else math.ceil(scaled - 0.5)
    if not MIN_SIGNED_64 <= quantized <= MAX_SIGNED_64:
        raise ValueError("room boundary coordinate is out of range")
    return quantized
