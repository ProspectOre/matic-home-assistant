"""Robot zone decoding and overlap checks."""

from __future__ import annotations

import math
import struct
from dataclasses import replace
from unittest.mock import AsyncMock, patch

import pytest
from google.protobuf.message import DecodeError

from custom_components.matic_robot.client.api import MaticHermesClient
from custom_components.matic_robot.client.models import (
    FloorPlan,
    HermesCollectionEntry,
    MapZone,
    Room,
)
from custom_components.matic_robot.client.zones import (
    MAX_ZONES,
    DrawnZone,
    decode_zone,
    decode_zones,
    zone_overlaps_circle,
    zone_overlaps_polygon,
    zones_cover_zone,
)
from tests.wire_builders import _bfield, _fixed32, _varint, _vfield

SQUARE = ((0.0, 0.0), (2.0, 0.0), (2.0, 2.0), (0.0, 2.0))
HOLE = ((0.5, 0.5), (1.5, 0.5), (1.5, 1.5), (0.5, 1.5))


def _key(
    mission_id: int, class_value: int | None = None, region_id: int | None = None
) -> bytes:
    mission = _varint((2 << 3) | 5) + struct.pack("<I", mission_id)
    key = _bfield(1, mission)
    if region_id is not None:
        key += _vfield(2, region_id)
    return key if class_value is None else key + _vfield(3, class_value)


def _ring(points: tuple[tuple[float, float], ...]) -> bytes:
    return b"".join(_bfield(1, _fixed32(1, x) + _fixed32(2, y)) for x, y in points)


def _value(
    outline: tuple[tuple[float, float], ...] = SQUARE,
    holes: tuple[tuple[tuple[float, float], ...], ...] = (),
) -> bytes:
    border = _bfield(2, _ring(outline)) + b"".join(
        _bfield(3, _ring(hole)) for hole in holes
    )
    # Value field 2 -> 4 is an empty message on every recorded zone.
    return _bfield(1, border) + _bfield(2, _bfield(4, b""))


def _zone(
    outline: tuple[tuple[float, float], ...] = SQUARE,
    holes: tuple[tuple[tuple[float, float], ...], ...] = (),
) -> MapZone:
    return MapZone(7, "no_go", 0, outline, holes)


def test_decode_zone_reads_class_from_the_key_and_keeps_holes() -> None:
    # Key shapes read from a robot on 2026-12-09: a no-go zone has no class
    # field, a stair zone has class 2 and a pass-through zone class 3. Firmware
    # v181.10 also sent a region id at field 2 on a no-go zone.
    no_go = decode_zone(
        HermesCollectionEntry(_key(42, region_id=1), _value(holes=(HOLE,)))
    )
    assert no_go == MapZone(42, "no_go", 0, SQUARE, (HOLE,), region_id=1)
    for class_value, kind in ((2, "stairs"), (3, "pass_through"), (1, "unknown")):
        zone = decode_zone(HermesCollectionEntry(_key(41, class_value), _value()))
        assert (zone.kind, zone.class_value, zone.holes) == (kind, class_value, ())


def test_decode_zone_names_its_fields_without_reading_the_border() -> None:
    """Diagnostics get field numbers, wire types and small enum values only."""
    value = (
        _value()
        # An enum-sized number keeps its value; a larger one does not.
        + _vfield(3, 2)
        + _vfield(4, 70000)
        # Bytes that are not a message keep only their own path.
        + _bfield(5, b"\xff")
        # Nesting is followed two levels down and no further.
        + _bfield(6, _bfield(1, _bfield(1, _vfield(1, 1))))
    )
    zone = decode_zone(HermesCollectionEntry(_key(42, 2, region_id=1), value))
    assert zone.field_paths == (
        "key/1:2",
        "key/1:2/2:5",
        "key/2:0=1",
        "key/3:0=2",
        "value/1:2",
        "value/2:2",
        "value/2:2/4:2",
        "value/3:0=2",
        "value/4:0",
        "value/5:2",
        "value/6:2",
        "value/6:2/1:2",
        "value/6:2/1:2/1:2",
    )
    # The paths are a diagnostics aid, not part of what makes two zones equal.
    assert zone == MapZone(42, "stairs", 2, SQUARE, region_id=1)


@pytest.mark.parametrize(
    "entry",
    [
        HermesCollectionEntry(_key(1, 2) + _vfield(3, 2), _value()),
        HermesCollectionEntry(_key(1, region_id=1) + _vfield(2, 2), _value()),
        HermesCollectionEntry(_key(1, region_id=2**32), _value()),
        HermesCollectionEntry(b"", _value()),
        HermesCollectionEntry(_key(1), b""),
        HermesCollectionEntry(_key(1), _bfield(1, b"")),
        HermesCollectionEntry(_key(1), _bfield(1, _bfield(2, _ring(SQUARE)) * 2)),
        HermesCollectionEntry(_key(1), _value(outline=SQUARE[:2])),
        HermesCollectionEntry(_key(1), _value(outline=((float("nan"), 0.0),) * 3)),
        HermesCollectionEntry(_key(1), _value(outline=((20_000.0, 0.0),) * 3)),
        HermesCollectionEntry(_key(1), _value(holes=(HOLE[:2],))),
        HermesCollectionEntry(_key(1), _value(holes=(HOLE,) * 65)),
        HermesCollectionEntry(_key(1), b"\x0a" + _varint(300_000) + b"\x00" * 300_000),
    ],
)
def test_decode_zone_rejects_malformed_entries(entry: HermesCollectionEntry) -> None:
    with pytest.raises(DecodeError):
        decode_zone(entry)


def test_decode_zones_skips_bad_entries_and_bounds_the_count() -> None:
    good = HermesCollectionEntry(_key(1), _value())
    bad = HermesCollectionEntry(_key(2), b"\xff")

    assert decode_zones((bad, good)) == (decode_zone(good),)
    many = tuple(
        replace(good, key=_key(1, 0, region_id)) for region_id in range(MAX_ZONES + 5)
    )
    assert len(decode_zones(many)) == MAX_ZONES


def test_zone_overlap_with_rooms_respects_holes() -> None:
    zone = _zone(holes=(HOLE,))

    assert zone_overlaps_polygon(zone, ((1.5, 1.5), (3.0, 1.5), (3.0, 3.0)))
    # A room covering the whole zone, and a room crossing it with no vertex
    # inside either shape.
    assert zone_overlaps_polygon(zone, ((-1.0, -1.0), (3.0, -1.0), (3.0, 3.0)))
    assert zone_overlaps_polygon(
        _zone(), ((-1.0, 0.5), (3.0, 0.5), (3.0, 1.0), (-1.0, 1.0))
    )
    # Fully inside the hole, fully outside, or degenerate.
    assert not zone_overlaps_polygon(zone, ((0.8, 0.8), (1.2, 0.8), (1.2, 1.2)))
    assert not zone_overlaps_polygon(zone, ((5.0, 5.0), (6.0, 5.0), (6.0, 6.0)))
    assert not zone_overlaps_polygon(zone, ((1.0, 1.0), (2.0, 2.0)))


@pytest.mark.parametrize(
    ("room", "overlaps"),
    [
        # Aligned edges with no vertex strictly inside the other shape.
        (((3.0, 0.0), (3.0, 2.0), (1.0, 2.0), (1.0, 0.0)), True),
        (SQUARE, True),
        # A room wholly inside the zone, meeting none of its edges.
        (((0.5, 0.5), (1.0, 0.5), (1.0, 1.0)), True),
        (((0.0, 0.0), (1.0, 0.0), (1.0, 2.0), (0.0, 2.0), (0.0, 2.0)), True),
        # Sharing an edge or a corner from outside is not shared area.
        (((2.0, 0.0), (3.0, 0.0), (3.0, 2.0), (2.0, 2.0)), False),
        (((2.0, 2.0), (3.0, 2.0), (3.0, 3.0)), False),
        (((0.0, 0.0), (-1.0, 0.0), (-1.0, -1.0)), False),
        # The zone sits inside the room, touching no room edge.
        (((-1.0, -1.0), (3.0, -1.0), (3.0, 3.0), (-1.0, 3.0)), True),
        # The bounds overlap but the room wraps around the zone's corner.
        (
            (
                (2.5, -1.0),
                (2.5, 2.5),
                (-1.0, 2.5),
                (-1.0, 2.2),
                (2.2, 2.2),
                (2.2, -1.0),
            ),
            False,
        ),
    ],
)
def test_zone_overlap_counts_only_shared_area(room, overlaps) -> None:
    assert zone_overlaps_polygon(_zone(), room) is overlaps


def test_zone_overlap_with_cleaning_circles() -> None:
    zone = _zone(holes=(HOLE,))

    assert zone_overlaps_circle(zone, (0.25, 0.25), 0.1)
    assert zone_overlaps_circle(zone, (2.2, 1.0), 0.3)
    assert zone_overlaps_circle(zone, (1.0, 1.0), 0.6)
    assert not zone_overlaps_circle(zone, (1.0, 1.0), 0.3)
    assert not zone_overlaps_circle(zone, (3.0, 3.0), 0.5)
    # A zero-length edge still measures distance to its point.
    pinched = _zone(outline=((0.0, 0.0), (0.0, 0.0), (2.0, 0.0), (2.0, 2.0)))
    assert zone_overlaps_circle(pinched, (-0.1, -0.1), 0.2)


def test_zone_coverage_counts_only_floor_the_robot_can_reach() -> None:
    room = Room("study", "Study", "study", b"", SQUARE)
    floor = FloorPlan(7, "floor", b"", (room,))
    zone = _zone()

    def drawn(x: float = 1.0) -> DrawnZone:
        return DrawnZone([(x, 1.0, 0.5)], floor)

    assert drawn().held_by((zone,))
    # Past the wall there is nothing to keep the robot out of.
    assert drawn(1.9).held_by((zone,))
    assert drawn(2.2).in_a_room
    assert not drawn(2.6).in_a_room
    # A hole, another floor's zone and no zone at all leave it open.
    assert not drawn().held_by((_zone(holes=(HOLE,)),))
    other = replace(zone, mission_id=8)
    assert not drawn().held_by((other,))
    assert not drawn().held_by(())
    # Two regions can hold a shape between them.
    halves = (
        _zone(outline=((0.0, 0.0), (1.0, 0.0), (1.0, 2.0), (0.0, 2.0))),
        _zone(outline=((1.0, 0.0), (2.0, 0.0), (2.0, 2.0), (1.0, 2.0))),
    )
    assert drawn(1.01).held_by(halves)
    assert not drawn(1.01).held_by(halves[:1])


def _box(low_x: float, low_y: float, high_x: float, high_y: float) -> MapZone:
    return _zone(
        outline=((low_x, low_y), (high_x, low_y), (high_x, high_y), (low_x, high_y))
    )


def test_a_drawn_shape_is_every_one_of_its_circles() -> None:
    room = Room("study", "Study", "study", b"", SQUARE)
    floor = FloorPlan(7, "floor", b"", (room, replace(room, boundary=SQUARE[:2])))
    # An L along two walls.
    path = [(0.3, 0.2 * step + 0.3, 0.1) for step in range(8)]
    drawn = DrawnZone([*path, *((y, x, r) for x, y, r in path)], floor)
    upright, flat = _box(0.18, 0.18, 0.42, 1.82), _box(0.18, 0.18, 1.82, 0.42)
    assert not drawn.held_by((upright,))
    assert drawn.held_by((upright, flat))

    # The corner between its arms is not part of it.
    assert drawn.touches(_box(1.2, 0.35, 1.4, 1.4))
    assert not drawn.touches(_box(0.6, 0.6, 1.4, 1.4))
    assert not drawn.touches(_box(3.0, 3.0, 4.0, 4.0))
    assert not drawn.touches(replace(upright, mission_id=8))


@pytest.mark.parametrize(
    ("circles", "joined"),
    [
        ([(1.0, 1.0, 0.3)], True),
        ([(1.0, 1.0, 0.3)] * 2, True),
        ([(1.0, 1.0, 0.3), (2.0, 1.0, 0.3), (1.5, 1.0, 0.3)], True),
        # Circles that only touch can come apart when the robot redraws them.
        ([(1.0, 1.0, 0.3), (1.6, 1.0, 0.3)], False),
        ([(1.0, 1.0, 0.3), (2.0, 1.0, 0.3)], False),
    ],
)
def test_a_drawing_is_in_one_piece_or_not(
    circles: list[tuple[float, float, float]], joined: bool
) -> None:
    assert DrawnZone(circles, FloorPlan(7, "floor", b"", ())).in_one_piece is joined


def test_a_shape_the_robot_changed_is_noticed() -> None:
    room = Room("study", "Study", "study", b"", SQUARE)
    drawn = DrawnZone([(1.0, 1.0, 0.5)], FloorPlan(7, "floor", b"", (room,)))
    circle = _zone(
        outline=tuple(
            (1 + 0.51 * math.cos(step / 8), 1 + 0.51 * math.sin(step / 8))
            for step in range(50)
        )
    )
    assert drawn.saved_as_drawn((), (circle,))
    # Its corners were filled, or part of it is gone.
    square = _box(0.5, 0.5, 1.5, 1.5)
    assert not drawn.saved_as_drawn((), (square,))
    assert not drawn.saved_as_drawn((), (_box(0.5, 0.5, 1.5, 1.2),))
    # What was in a zone before is no difference, nor is a zone left alone.
    joined = _box(0.4, 0.4, 1.6, 1.6)
    assert drawn.saved_as_drawn((square,), (_box(0.49, 0.49, 1.51, 1.51),))
    assert drawn.saved_as_drawn((joined,), (joined,))


def test_an_earlier_zone_is_held_only_while_all_of_it_is() -> None:
    old = _zone(holes=(HOLE,))
    bigger = ((-0.5, 0.0), (2.0, 0.0), (2.0, 2.0), (-0.5, 2.0))
    # Joined to more floor, redrawn a little smaller, or split in two.
    assert zones_cover_zone((_zone(outline=bigger),), old)
    redrawn = ((0.03, 0.03), (1.97, 0.03), (1.97, 1.97), (0.03, 1.97))
    assert zones_cover_zone((_zone(outline=redrawn, holes=(HOLE,)),), old)
    left = _zone(outline=((0.0, 0.0), (1.0, 0.0), (1.0, 2.0), (0.0, 2.0)))
    right = _zone(outline=((1.0, 0.0), (2.0, 0.0), (2.0, 2.0), (1.0, 2.0)))
    assert zones_cover_zone((left, right), old)
    # Trimmed, opened in the middle, gone, or now another kind or floor.
    assert not zones_cover_zone((left,), old)
    assert not zones_cover_zone((old,), _zone())
    assert not zones_cover_zone((), old)
    assert not zones_cover_zone((replace(old, class_value=3),), old)
    assert not zones_cover_zone((replace(old, mission_id=8),), old)


def test_a_shape_the_robot_cuts_off_at_a_wall_is_as_drawn() -> None:
    room = Room("study", "Study", "study", b"", SQUARE)
    path = [(1.9, 0.1 * step, 0.3) for step in range(21)]
    drawn = DrawnZone(path, FloorPlan(7, "floor", b"", (room,)))
    # The room ends at 2 m, and the drawing goes on to 2.2 m.
    clipped = _box(1.6, 0.0, 2.0, 2.0)
    assert drawn.held_by((clipped,))
    assert drawn.saved_as_drawn((), (clipped,))
    # Leaving out floor inside the room is still a difference.
    assert not drawn.saved_as_drawn((), (_box(1.6, 0.0, 2.0, 1.1),))


async def test_a_zone_removed_during_the_read_is_left_out() -> None:
    removed, kept = (
        HermesCollectionEntry(_key(7, 0, region_id), _value()) for region_id in (1, 2)
    )
    client = MaticHermesClient("robot.local", 1, hostname="robot.local")
    updates = (removed, kept, replace(removed, value=b""))
    read = AsyncMock(return_value=updates)
    with patch.object(client, "async_get_tracked_collection_entries", read):
        (zone,) = await client.async_get_zones()
    assert zone.region_id == 2
    # Telemetry's read, which skips a zone it can't decode.
    assert decode_zones(updates) == (zone,)
