"""Decode the robot's zones.

``zones`` holds no-go, stair and pass-through zones. ``semantics_override`` holds
carpet and hard-floor zones, where a person corrected the floor type.
"""

from __future__ import annotations

import math
import struct
from collections import defaultdict
from collections.abc import Callable, Iterable, Iterator, Sequence
from itertools import chain, pairwise

from google.protobuf.message import DecodeError

from .floor_plan import MAX_MAP_COORDINATE
from .models import FloorPlan, HermesCollectionEntry, MapZone, Room, ZoneKind
from .wire import decode_fields, point

MAX_ZONES = 64
MAX_ZONE_POINTS = 4096
# Matic Map rejects a catalog with more, so a zone past this is dropped here.
MAX_ZONE_HOLES = 64
_MAX_ZONE_VALUE_BYTES = 256 * 1024

# Zone classes at key field 3, as the Matic 1.167.0 Android client decodes the
# key (``ZoneKey``): an absent class is 0, a no-go zone. A robot read on
# 2026-12-09 showed a no-go zone with no field 3, a stair zone with 3 = 2 and a
# pass-through zone with 3 = 3. The app refuses any other class.
_ZONE_KINDS: dict[int, ZoneKind] = {0: "no_go", 2: "stairs", 3: "pass_through"}
# Floor types at value field 2 of ``semantics_override``. 1 and 2 let the robot
# expect wires there, 3 and 4 don't; ``class_value`` keeps which one it is.
_FLOOR_KINDS: dict[int, ZoneKind] = {
    1: "hard_floor",
    2: "carpet",
    3: "hard_floor",
    4: "carpet",
}


type _Point = tuple[float, float]
type _Ring = tuple[_Point, ...]


def _single(payload: bytes, number: int, wire_type: int) -> bytes:
    values = [
        field.value
        for field in decode_fields(payload, max_fields=MAX_ZONE_POINTS + 8)
        if field.number == number
        and field.wire_type == wire_type
        and isinstance(field.value, bytes)
    ]
    if len(values) != 1:
        raise DecodeError(f"zone field {number} is missing or repeated")
    return values[0]


def _ring(payload: bytes) -> _Ring:
    ring = tuple(
        point(field.value, max_fields=4)
        for field in decode_fields(payload, max_fields=MAX_ZONE_POINTS)
        if field.number == 1 and field.wire_type == 2 and isinstance(field.value, bytes)
    )
    if len(ring) < 3 or not all(
        math.isfinite(value) and abs(value) <= MAX_MAP_COORDINATE
        for vertex in ring
        for value in vertex
    ):
        raise DecodeError("zone ring is invalid")
    return ring


def _field_paths(
    payload: bytes, prefix: str, depth: int, max_fields: int
) -> Iterator[str]:
    """Name a message's fields by number and wire type, with small enum values.

    The border at value field 1 is named but not entered, so no coordinate is
    read. Bytes that are not a message keep only their own path.
    """
    for field in decode_fields(payload, max_fields=max_fields):
        path = f"{prefix}/{field.number}:{field.wire_type}"
        if isinstance(field.value, int):
            yield f"{path}={field.value}" if field.value < 256 else path
            continue
        yield path
        if depth and field.wire_type == 2 and path != "value/1:2":
            try:
                yield from _field_paths(field.value, path, depth - 1, 16)
            except DecodeError:
                continue


def decode_zone(entry: HermesCollectionEntry) -> MapZone:
    """Decode one ``zones`` entry, or raise ``DecodeError``.

    The key holds the mission at field 1, the region's id at field 2 and its
    class at field 3. Each entry is one region the robot made from what was
    drawn: an outer border at value field 1 -> 2 and holes at 1 -> 3.
    """
    if len(entry.value) > _MAX_ZONE_VALUE_BYTES:
        raise DecodeError("zone exceeds its size bound")
    key_fields = decode_fields(entry.key, max_fields=4)
    mission_id = struct.unpack("<I", _single(_single(entry.key, 1, 2), 2, 5))[0]
    class_values = [
        field.value
        for field in key_fields
        if field.number == 3 and field.wire_type == 0
    ]
    if len(class_values) > 1:
        raise DecodeError("zone class is repeated")
    class_value = int(class_values[0]) if class_values else 0
    region_ids = [
        int(field.value)
        for field in key_fields
        if field.number == 2 and field.wire_type == 0
    ]
    if len(region_ids) > 1 or any(region_id > 0xFFFFFFFF for region_id in region_ids):
        raise DecodeError("zone region is repeated or out of range")
    outline, holes = _border(entry.value)
    return MapZone(
        mission_id=mission_id,
        kind=_ZONE_KINDS.get(class_value, "unknown"),
        class_value=class_value,
        outline=outline,
        holes=holes,
        region_id=region_ids[0] if region_ids else 0,
        field_paths=tuple(
            sorted(
                {
                    *_field_paths(entry.key, "key", 2, 4),
                    *_field_paths(entry.value, "value", 2, MAX_ZONE_POINTS + 8),
                }
            )
        ),
    )


def _border(value: bytes) -> tuple[_Ring, tuple[_Ring, ...]]:
    """Read a region's outer border and its holes."""
    border = _single(value, 1, 2)
    border_fields = decode_fields(border, max_fields=MAX_ZONE_POINTS)
    outer = [
        field.value
        for field in border_fields
        if field.number == 2 and field.wire_type == 2
    ]
    if len(outer) != 1 or not isinstance(outer[0], bytes):
        raise DecodeError("zone outer border is missing or repeated")
    holes = tuple(
        _ring(field.value)
        for field in border_fields
        if field.number == 3 and field.wire_type == 2 and isinstance(field.value, bytes)
    )
    if len(holes) > MAX_ZONE_HOLES:
        raise DecodeError("zone has too many holes")
    return _ring(outer[0]), holes


def decode_floor_zone(entry: HermesCollectionEntry) -> MapZone:
    """Decode one ``semantics_override`` entry, or raise ``DecodeError``.

    The key holds the mission at field 1 and the zone's UUID at 2 -> 2, which
    leaves out a word that is 0. The value has a zone's border at field 1 and
    the floor type at field 2.
    """
    if len(entry.value) > _MAX_ZONE_VALUE_BYTES:
        raise DecodeError("floor zone exceeds its size bound")
    mission_id = struct.unpack("<I", _single(_single(entry.key, 1, 2), 2, 5))[0]
    words = {1: 0, 2: 0}
    for field in decode_fields(_single(_single(entry.key, 2, 2), 2, 2), max_fields=2):
        if field.wire_type != 1 or not isinstance(field.value, bytes):
            raise DecodeError("floor zone has an invalid UUID")
        words[field.number] = int.from_bytes(field.value, "little")
    floor_types = [
        int(field.value)
        for field in decode_fields(entry.value, max_fields=4)
        if field.number == 2 and field.wire_type == 0
    ]
    region_id = words[1] << 64 | words[2]
    if len(words) != 2 or not region_id or len(floor_types) > 1:
        raise DecodeError("floor zone has an invalid UUID or floor type")
    floor_type = floor_types[0] if floor_types else 0
    outline, holes = _border(entry.value)
    return MapZone(
        mission_id=mission_id,
        kind=_FLOOR_KINDS.get(floor_type, "unknown"),
        class_value=floor_type,
        outline=outline,
        holes=holes,
        region_id=region_id,
    )


def stored_zones(
    updates: tuple[HermesCollectionEntry, ...],
) -> tuple[HermesCollectionEntry, ...]:
    """Keep each zone's latest update; one removed during a read has no value."""
    latest = {entry.key: entry for entry in updates}
    return tuple(entry for entry in latest.values() if entry.value)


def decode_zones(
    entries: tuple[HermesCollectionEntry, ...],
    decode: Callable[[HermesCollectionEntry], MapZone] = decode_zone,
) -> tuple[MapZone, ...]:
    """Decode valid zones, skipping malformed entries."""
    zones: list[MapZone] = []
    for entry in stored_zones(entries)[:MAX_ZONES]:
        try:
            zones.append(decode(entry))
        except DecodeError:
            continue
    return tuple(zones)


# How far off a room edge overlap probes sit; well under the 1.5 cm map grid.
_PROBE_OFFSET_METERS = 1e-4
# Zone edges are bucketed on this many cells per side of the shared bounds,
# so each room edge is only compared with zone edges near it.
_EDGE_GRID_CELLS = 64


def _contains(polygon: tuple[_Point, ...], point: _Point) -> bool:
    """Even-odd point-in-polygon test."""
    inside = False
    x, y = point
    for (x1, y1), (x2, y2) in zip(polygon, polygon[1:] + polygon[:1], strict=True):
        if (y1 > y) != (y2 > y) and x < x1 + (y - y1) * (x2 - x1) / (y2 - y1):
            inside = not inside
    return inside


def room_at(floor_plan: FloorPlan, point: _Point) -> Room | None:
    """Return the room whose outline holds ``point``, or None between rooms."""
    return next(
        (
            room
            for room in floor_plan.rooms
            if len(room.boundary) >= 3 and _contains(room.boundary, point)
        ),
        None,
    )


def _segment_distance(point: _Point, start: _Point, end: _Point) -> float:
    dx, dy = end[0] - start[0], end[1] - start[1]
    length = dx * dx + dy * dy
    t = (
        0.0
        if length == 0
        else max(
            0.0,
            min(
                1.0, ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / length
            ),
        )
    )
    return math.hypot(point[0] - start[0] - t * dx, point[1] - start[1] - t * dy)


def _cross(a: _Point, b: _Point, c: _Point) -> float:
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


def _edges(polygon: tuple[_Point, ...]) -> list[tuple[_Point, _Point]]:
    return list(zip(polygon, polygon[1:] + polygon[:1], strict=True))


def _zone_contains(zone: MapZone, point: _Point) -> bool:
    return _contains(zone.outline, point) and not any(
        _contains(hole, point) for hole in zone.holes
    )


def _zone_edges(zone: MapZone) -> list[tuple[_Point, _Point]]:
    edges = _edges(zone.outline)
    for hole in zone.holes:
        edges.extend(_edges(hole))
    return edges


def _bounds(points: tuple[_Point, ...]) -> tuple[float, float, float, float]:
    xs = [x for x, _ in points]
    ys = [y for _, y in points]
    return min(xs), min(ys), max(xs), max(ys)


def _edge_in_bounds(
    edge: tuple[_Point, _Point], bounds: tuple[float, float, float, float]
) -> bool:
    (x1, y1), (x2, y2) = edge
    return not (
        max(x1, x2) < bounds[0]
        or max(y1, y2) < bounds[1]
        or min(x1, x2) > bounds[2]
        or min(y1, y2) > bounds[3]
    )


class _EdgeGrid:
    """Bucket edges by the grid cells their bounds cover."""

    def __init__(
        self,
        edges: list[tuple[_Point, _Point]],
        bounds: tuple[float, float, float, float],
    ) -> None:
        self._edges = edges
        self._origin = bounds[0], bounds[1]
        self._cell = (
            max(bounds[2] - bounds[0], 1e-9) / _EDGE_GRID_CELLS,
            max(bounds[3] - bounds[1], 1e-9) / _EDGE_GRID_CELLS,
        )
        self._cells: defaultdict[tuple[int, int], list[int]] = defaultdict(list)
        for index, edge in enumerate(edges):
            for key in self._keys(edge):
                self._cells[key].append(index)

    def _keys(self, edge: tuple[_Point, _Point]) -> list[tuple[int, int]]:
        (x1, y1), (x2, y2) = edge

        def span(low: float, high: float, axis: int) -> range:
            def cell(value: float) -> int:
                index = int((value - self._origin[axis]) / self._cell[axis])
                return min(max(index, 0), _EDGE_GRID_CELLS - 1)

            return range(cell(low), cell(high) + 1)

        return [
            (cx, cy)
            for cx in span(min(x1, x2), max(x1, x2), 0)
            for cy in span(min(y1, y2), max(y1, y2), 1)
        ]

    def near(self, edge: tuple[_Point, _Point]) -> list[tuple[_Point, _Point]]:
        indexes = {
            index for key in self._keys(edge) for index in self._cells.get(key, ())
        }
        return [self._edges[index] for index in sorted(indexes)]


class _StripIndex:
    """Even-odd containment that only scans the edges crossing a point's row."""

    def __init__(self, polygon: tuple[_Point, ...]) -> None:
        bounds = _bounds(polygon)
        self._low = bounds[1]
        self._height = max(bounds[3] - bounds[1], 1e-9) / _EDGE_GRID_CELLS
        self._strips: list[list[tuple[_Point, _Point]]] = [
            [] for _ in range(_EDGE_GRID_CELLS)
        ]
        for edge in _edges(polygon):
            (_, y1), (_, y2) = edge
            for strip in range(self._strip(min(y1, y2)), self._strip(max(y1, y2)) + 1):
                self._strips[strip].append(edge)

    def _strip(self, y: float) -> int:
        index = int((y - self._low) / self._height)
        return min(max(index, 0), _EDGE_GRID_CELLS - 1)

    def contains(self, point: _Point) -> bool:
        inside = False
        x, y = point
        for (x1, y1), (x2, y2) in self._strips[self._strip(y)]:
            if (y1 > y) != (y2 > y) and x < x1 + (y - y1) * (x2 - x1) / (y2 - y1):
                inside = not inside
        return inside


def _split_points(
    start: _Point, end: _Point, others: list[tuple[_Point, _Point]]
) -> list[float]:
    """Return where other edges meet this edge, as fractions along it."""
    dx, dy = end[0] - start[0], end[1] - start[1]
    length = dx * dx + dy * dy
    cuts = [0.0, 1.0]
    for c, d in others:
        ex, ey = d[0] - c[0], d[1] - c[1]
        denominator = dx * ey - dy * ex
        if denominator:
            t = ((c[0] - start[0]) * ey - (c[1] - start[1]) * ex) / denominator
            u = ((c[0] - start[0]) * dy - (c[1] - start[1]) * dx) / denominator
            if 0 <= t <= 1 and 0 <= u <= 1:
                cuts.append(t)
        elif not _cross(start, end, c):
            # Collinear: the other edge's ends split this one where they land.
            cuts.extend(
                t
                for point in (c, d)
                if 0
                < (
                    t := ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy)
                    / length
                )
                < 1
            )
    return sorted(cuts)


def zone_overlaps_polygon(zone: MapZone, polygon: tuple[_Point, ...]) -> bool:
    """Return whether a zone and a room polygon share area.

    Touching boundaries do not count. Each room edge that meets the zone
    boundary is split there, and a point just off either side of each piece
    is tested against both shapes, so aligned edges are handled too. With no
    meeting edges, the shapes are disjoint or one holds the other, which one
    vertex of each settles.
    """
    if len(polygon) < 3:
        return False
    zone_bounds = _bounds(zone.outline)
    room_bounds = _bounds(polygon)
    if not (
        zone_bounds[0] < room_bounds[2]
        and room_bounds[0] < zone_bounds[2]
        and zone_bounds[1] < room_bounds[3]
        and room_bounds[1] < zone_bounds[3]
    ):
        return False
    # A zone wholly inside the room touches no room edge, so test one of its
    # corners; a corner on the room's boundary is left to the edge probes.
    corner = zone.outline[0]
    if _contains(polygon, corner) and all(
        _segment_distance(corner, a, b) > _PROBE_OFFSET_METERS
        for a, b in _edges(polygon)
    ):
        return True
    zone_edges = [
        edge for edge in _zone_edges(zone) if _edge_in_bounds(edge, room_bounds)
    ]
    # The same test for a room wholly inside the zone; a vertex on the zone's
    # boundary splits its edges, so the probes below cover it.
    vertex = polygon[0]
    if _zone_contains(zone, vertex) and all(
        _segment_distance(vertex, a, b) > _PROBE_OFFSET_METERS for a, b in zone_edges
    ):
        return True
    grid = _EdgeGrid(
        zone_edges,
        (
            max(zone_bounds[0], room_bounds[0]),
            max(zone_bounds[1], room_bounds[1]),
            min(zone_bounds[2], room_bounds[2]),
            min(zone_bounds[3], room_bounds[3]),
        ),
    )
    room_index = _StripIndex(polygon)
    outline_index = _StripIndex(zone.outline)
    hole_indexes = [_StripIndex(hole) for hole in zone.holes]
    for start, end in _edges(polygon):
        if (start == end) or not _edge_in_bounds((start, end), zone_bounds):
            continue
        cuts = _split_points(start, end, grid.near((start, end)))
        if len(cuts) == 2:
            # Nothing meets this edge, so it lies wholly inside or outside the
            # zone and the vertex tests above already decided it.
            continue
        dx, dy = end[0] - start[0], end[1] - start[1]
        scale = _PROBE_OFFSET_METERS / math.hypot(dx, dy)
        for low, high in pairwise(cuts):
            if high - low <= 1e-9:
                continue
            middle = (low + high) / 2
            x, y = start[0] + middle * dx, start[1] + middle * dy
            for side in (1, -1):
                probe = (x - side * dy * scale, y + side * dx * scale)
                if (
                    room_index.contains(probe)
                    and outline_index.contains(probe)
                    and not any(hole.contains(probe) for hole in hole_indexes)
                ):
                    return True
    return False


def zone_overlaps_circle(zone: MapZone, center: _Point, radius: float) -> bool:
    """Return whether a cleaning disc reaches into a zone."""
    return _zone_contains(zone, center) or any(
        _segment_distance(center, a, b) < radius for a, b in _zone_edges(zone)
    )


# The robot redraws a shape on its 1.5 cm grid, so its edge is not tested.
_COVER_TOLERANCE_METERS = 0.05
# Circles that only touch can come apart on that grid.
_JOINED_BY_METERS = 0.02
# Points across each side of a shape when checking what holds it.
_COVER_GRID_CELLS = 32
_BESIDE = tuple(
    (dx, dy)
    for dx in (0.0, _COVER_TOLERANCE_METERS, -_COVER_TOLERANCE_METERS)
    for dy in (0.0, _COVER_TOLERANCE_METERS, -_COVER_TOLERANCE_METERS)
)


def _grid(bounds: tuple[float, float, float, float]) -> Iterator[_Point]:
    min_x, min_y, max_x, max_y = bounds
    for column in range(_COVER_GRID_CELLS):
        for row in range(_COVER_GRID_CELLS):
            yield (
                min_x + (column + 0.5) * (max_x - min_x) / _COVER_GRID_CELLS,
                min_y + (row + 0.5) * (max_y - min_y) / _COVER_GRID_CELLS,
            )


class _Regions:
    """The floor some zones hold between them."""

    def __init__(self, zones: Iterable[MapZone]) -> None:
        self._regions = [
            (_StripIndex(zone.outline), [_StripIndex(hole) for hole in zone.holes])
            for zone in zones
        ]

    def hold(self, point: _Point) -> bool:
        return any(
            outline.contains(point) and not any(hole.contains(point) for hole in holes)
            for outline, holes in self._regions
        )

    def hold_near(self, point: _Point) -> bool:
        """Also count a point just outside, where a redrawn edge can fall."""
        return any(self.hold((point[0] + dx, point[1] + dy)) for dx, dy in _BESIDE)


class DrawnZone:
    """A shape drawn as circles, to be compared with the zones a robot reports.

    The shape is sampled once, since it can have hundreds of circles and the
    zones are read again and again until they show it.
    """

    def __init__(
        self, circles: Sequence[tuple[float, float, float]], floor_plan: FloorPlan
    ) -> None:
        self._circles = circles
        self._mission_id = floor_plan.mission_id
        self._bounds = (
            min(x - radius for x, _, radius in circles),
            min(y - radius for _, y, radius in circles),
            max(x + radius for x, _, radius in circles),
            max(y + radius for _, y, radius in circles),
        )
        points = [(x, y) for x, y, _ in circles] + [
            point
            for point in _grid(self._bounds)
            if self._reaches(point, -_COVER_TOLERANCE_METERS)
        ]
        rooms = [
            _StripIndex(room.boundary)
            for room in floor_plan.rooms
            if len(room.boundary) >= 3
        ]
        # The robot can't drive in or beyond a wall, and may leave that floor
        # out of the region it makes.
        self._in_rooms = [
            (x, y)
            for x, y in points
            if any(
                all(room.contains((x + dx, y + dy)) for dx, dy in _BESIDE)
                for room in rooms
            )
        ]
        self.in_one_piece = self._joined()

    def _reaches(self, point: _Point, margin: float) -> bool:
        return any(
            math.dist(point, (x, y)) <= radius + margin
            for x, y, radius in self._circles
        )

    def _joined(self) -> bool:
        apart = set(self._circles[1:]) - {self._circles[0]}
        waiting = [self._circles[0]]
        while waiting:
            x, y, radius = waiting.pop()
            beside = {
                (other_x, other_y, other_radius)
                for other_x, other_y, other_radius in apart
                if math.dist((x, y), (other_x, other_y))
                <= radius + other_radius - _JOINED_BY_METERS
            }
            apart -= beside
            waiting.extend(beside)
        return not apart

    @property
    def in_a_room(self) -> bool:
        """Whether any of the shape lies on floor the robot can reach."""
        return bool(self._in_rooms)

    def held_by(self, zones: Iterable[MapZone]) -> bool:
        """Return whether zones hold all of the shape that lies in rooms."""
        regions = _Regions(self._here(zones))
        return all(regions.hold(point) for point in self._in_rooms)

    def touches(self, zone: MapZone) -> bool:
        """Return whether the shape reaches into a zone."""
        if zone.mission_id != self._mission_id:
            return False
        low_x, low_y, high_x, high_y = _bounds(zone.outline)
        return any(
            zone_overlaps_circle(zone, (x, y), radius)
            for x, y, radius in self._circles
            if low_x - radius < x < high_x + radius
            and low_y - radius < y < high_y + radius
        )

    def saved_as_drawn(
        self, before: Iterable[MapZone], after: Iterable[MapZone]
    ) -> bool:
        """Return whether the robot's new zones have the drawn shape.

        ``before`` and ``after`` are zones of the drawn kind. Floor that was in
        one of them already is not a difference, nor is floor beyond a wall that
        the robot left out.
        """
        earlier = _Regions(self._here(before))
        zones = self._here(after)
        regions = _Regions(zones)
        known = set(before)
        if not all(regions.hold_near(point) for point in self._in_rooms):
            return False
        return not any(
            regions.hold(point)
            and not self._reaches(point, _COVER_TOLERANCE_METERS)
            and not earlier.hold_near(point)
            for zone in zones
            if zone not in known
            for point in _grid(_bounds(zone.outline))
        )

    def _here(self, zones: Iterable[MapZone]) -> list[MapZone]:
        return [zone for zone in zones if zone.mission_id == self._mission_id]


def zones_cover_zone(zones: Iterable[MapZone], old: MapZone) -> bool:
    """Return whether zones of the same kind still hold all of an earlier zone.

    Its corners and a grid across it are tested. A robot that redraws the zone
    can move its edge a little, so a point also counts as held when one just
    beside it is.
    """
    regions = _Regions(
        zone
        for zone in zones
        if (zone.mission_id, zone.class_value) == (old.mission_id, old.class_value)
    )
    earlier = _Regions((old,))
    inside = (point for point in _grid(_bounds(old.outline)) if earlier.hold(point))
    return all(regions.hold_near(point) for point in chain(old.outline, inside))
