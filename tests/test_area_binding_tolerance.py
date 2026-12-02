"""Custom-area recovery across small wall and probe changes."""

from __future__ import annotations

from dataclasses import replace

import pytest

from custom_components.matic_robot.area_binding import (
    AreaBindingStatus,
    area_binding_allows_review,
    area_binding_status,
    binding_for_area,
)
from custom_components.matic_robot.area_binding_geometry import (
    floor_plan_geometry_fingerprint,
)
from custom_components.matic_robot.area_geometry import (
    RoomGeometryIndex,
)
from custom_components.matic_robot.client.models import FloorPlan
from tests.area_binding_fixtures import (
    example_floor_plan,
    make_room,
    make_scoped_area,
)


def test_scoped_binding_automatically_recovers_after_local_subcentimeter_jitter() -> (
    None
):
    original = example_floor_plan()
    floor_plan = replace(
        original,
        rooms=(
            replace(
                original.rooms[0],
                boundary=((0.004, 0.0), *original.rooms[0].boundary[1:]),
            ),
            original.rooms[1],
        ),
    )
    circles = [{"x": 0.1, "y": 0.5, "radius": 0.05}]
    area = make_scoped_area(floor_plan, circles)
    kitchen, study = floor_plan.rooms
    jittered = replace(
        floor_plan,
        rooms=(
            replace(
                kitchen,
                boundary=((0.006, 0.0), *kitchen.boundary[1:]),
            ),
            study,
        ),
    )

    assert floor_plan_geometry_fingerprint(jittered) != (
        floor_plan_geometry_fingerprint(floor_plan)
    )
    assert area_binding_status(area, jittered) is AreaBindingStatus.CURRENT
    assert not area_binding_allows_review(area, jittered)


def test_scoped_binding_automatically_recovers_after_probe_occupancy_flip() -> None:
    floor_plan = example_floor_plan()
    circles = [{"x": 0.35, "y": 0.5, "radius": 0.1}]
    area = make_scoped_area(floor_plan, circles)
    kitchen, study = floor_plan.rooms
    jittered = replace(
        floor_plan,
        rooms=(
            replace(
                kitchen,
                boundary=(
                    (0.002, 0.0),
                    *kitchen.boundary[1:-1],
                    (0.002, 1.5),
                ),
            ),
            study,
        ),
    )

    current_binding = binding_for_area(jittered, circles)
    assert (
        area["map_binding"]["local"]["occupancy"]
        != current_binding["local"]["occupancy"]
    )
    assert area_binding_status(area, jittered) is AreaBindingStatus.CURRENT
    assert not area_binding_allows_review(area, jittered)


@pytest.mark.parametrize("narrow_half_width", [0.05, 0.34])
def test_scoped_binding_rejects_unexplained_probe_occupancy_change(
    narrow_half_width: float,
) -> None:
    narrow = make_room(
        "narrow",
        "Narrow",
        (
            (-narrow_half_width, -narrow_half_width),
            (narrow_half_width, -narrow_half_width),
            (narrow_half_width, narrow_half_width),
            (-narrow_half_width, narrow_half_width),
        ),
    )
    enclosing = make_room(
        "enclosing",
        "Enclosing",
        ((-1.0, -1.0), (1.0, -1.0), (1.0, 1.0), (-1.0, 1.0)),
    )
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (narrow, enclosing),
    )
    circles = [{"x": 0.0, "y": 0.0, "radius": 0.1}]
    area = make_scoped_area(floor_plan, circles)
    changed = replace(floor_plan, rooms=(narrow,))

    current_binding = binding_for_area(changed, circles)
    assert (
        area["map_binding"]["local"]["segments_mm"]
        == current_binding["local"]["segments_mm"]
    )
    assert (
        area["map_binding"]["local"]["occupancy"]
        != current_binding["local"]["occupancy"]
    )
    geometry = RoomGeometryIndex(
        [
            {
                "room_id": str(index),
                "name": room.name,
                "boundary": [list(point) for point in room.boundary],
            }
            for index, room in enumerate(changed.rooms)
        ]
    )
    status = area_binding_status(area, changed, room_geometry=geometry)
    assert status is AreaBindingStatus.GEOMETRY_CHANGED
    remaining = geometry._query_work_remaining
    assert area_binding_allows_review(
        area,
        changed,
        status=status,
        room_geometry=geometry,
    )
    assert geometry._query_work_remaining == remaining
    assert area_binding_allows_review(area, changed)


def test_scoped_binding_tolerates_quantized_probe_flip_with_distant_change() -> None:
    floor_plan = example_floor_plan()
    kitchen, study = floor_plan.rooms
    floor_plan = replace(
        floor_plan,
        rooms=(
            replace(
                kitchen,
                boundary=(
                    (0.0001, 0.0),
                    *kitchen.boundary[1:-1],
                    (0.0001, 1.5),
                ),
            ),
            study,
        ),
    )
    # The lower-left diagonal probe lands at x=0.00025, between both wall
    # positions, while the wall remains inside the local segment neighborhood.
    circles = [{"x": 0.2477373734152916, "y": 0.5, "radius": 0.1}]
    area = make_scoped_area(floor_plan, circles)
    jittered = replace(
        floor_plan,
        rooms=(
            replace(
                floor_plan.rooms[0],
                boundary=(
                    (0.0004, 0.0),
                    *floor_plan.rooms[0].boundary[1:-1],
                    (0.0004, 1.5),
                ),
            ),
            replace(
                study,
                boundary=((2.0, 0.0), (3.1, 0.0), (3.1, 1.0), (2.0, 1.0)),
            ),
        ),
    )

    current_binding = binding_for_area(jittered, circles)
    assert floor_plan_geometry_fingerprint(jittered) != (
        floor_plan_geometry_fingerprint(floor_plan)
    )
    assert (
        area["map_binding"]["local"]["occupancy"]
        != current_binding["local"]["occupancy"]
    )
    assert (
        area["map_binding"]["local"]["segments_mm"]
        == current_binding["local"]["segments_mm"]
    )
    assert area_binding_status(area, jittered) is AreaBindingStatus.CURRENT


def test_scoped_binding_preserves_raw_semantic_bounds_after_quantization() -> None:
    nearby = make_room(
        "nearby",
        "Nearby",
        ((0.0, -1.0), (0.15049, -1.0), (0.15049, 1.0), (0.0, 1.0)),
    )
    enclosing = make_room(
        "enclosing",
        "Enclosing",
        ((-2.0, -2.0), (2.0, -2.0), (2.0, 2.0), (-2.0, 2.0)),
    )
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (nearby, enclosing),
    )
    circles = [{"x": 0.50051, "y": 0.0, "radius": 0.10049}]
    area = make_scoped_area(floor_plan, circles)
    changed = replace(floor_plan, rooms=(enclosing,))

    current_binding = binding_for_area(changed, circles)
    assert area["map_binding"]["local"]["segments_mm"]
    assert current_binding["local"]["segments_mm"] == []
    assert (
        area["map_binding"]["local"]["occupancy"]
        == current_binding["local"]["occupancy"]
    )
    assert area_binding_status(area, changed) is AreaBindingStatus.GEOMETRY_CHANGED


@pytest.mark.parametrize("partition_changed", [False, True])
def test_scoped_binding_automatically_recovers_after_fractional_wall_movement(
    partition_changed: bool,
) -> None:
    circle = {"x": 0.963543, "y": 0.0, "radius": 1.533657}
    saved_wall = 2.737451
    current_wall = 2.747381
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (
            make_room(
                "fractional",
                "Fractional",
                ((-2.0, -3.0), (saved_wall, -3.0), (saved_wall, 3.0), (-2.0, 3.0)),
            ),
        ),
    )
    circles = [circle]
    area = make_scoped_area(floor_plan, circles)
    jittered = replace(
        floor_plan,
        rooms=(
            replace(
                floor_plan.rooms[0],
                boundary=(
                    (-2.0, -3.0),
                    (current_wall, -3.0),
                    (current_wall, 3.0),
                    (-2.0, 3.0),
                ),
            ),
        ),
    )
    if partition_changed:
        jittered = replace(
            jittered,
            partition_protocol_id="refined-partition",
            partition_id_wire=b"refined-partition",
        )

    current_binding = binding_for_area(jittered, circles)
    assert area["map_binding"]["local"]["segments_mm"] == [[2737, -3000, 2737, 3000]]
    assert current_binding["local"]["segments_mm"] == [[2747, -3000, 2747, 3000]]
    assert (
        area["map_binding"]["local"]["occupancy"]
        != current_binding["local"]["occupancy"]
    )
    assert area_binding_status(area, jittered) is AreaBindingStatus.CURRENT
    assert not area_binding_allows_review(area, jittered)


def test_scoped_binding_recovers_at_expanded_guard() -> None:
    saved_wall = 0.8509
    current_wall = 0.8608
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (
            make_room(
                "fractional-guard",
                "Fractional Guard",
                ((0.0, -1.0), (saved_wall, -1.0), (saved_wall, 1.0), (0.0, 1.0)),
            ),
        ),
    )
    circles = [{"x": 0.50049, "y": 0.0, "radius": 0.10049}]
    area = make_scoped_area(floor_plan, circles)
    jittered = replace(
        floor_plan,
        rooms=(
            replace(
                floor_plan.rooms[0],
                boundary=(
                    (0.0, -1.0),
                    (current_wall, -1.0),
                    (current_wall, 1.0),
                    (0.0, 1.0),
                ),
            ),
        ),
    )

    current_binding = binding_for_area(jittered, circles)
    assert [851, -1000, 851, 1000] in area["map_binding"]["local"]["segments_mm"]
    assert [861, -1000, 861, 1000] in current_binding["local"]["segments_mm"]
    assert (
        area["map_binding"]["local"]["occupancy"]
        != current_binding["local"]["occupancy"]
    )
    assert area_binding_status(area, jittered) is AreaBindingStatus.CURRENT
    assert not area_binding_allows_review(area, jittered)


def test_scoped_binding_recovers_near_moved_boundary() -> None:
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (
            make_room(
                "boundary-center",
                "Boundary Center",
                ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)),
            ),
        ),
    )
    circles = [{"x": 1.0, "y": 0.5, "radius": 0.1}]
    area = make_scoped_area(floor_plan, circles)
    jittered = replace(
        floor_plan,
        rooms=(
            replace(
                floor_plan.rooms[0],
                boundary=((0.0, 0.0), (0.998, 0.0), (0.998, 1.0), (0.0, 1.0)),
            ),
        ),
    )
    moved = replace(
        floor_plan,
        rooms=(
            replace(
                floor_plan.rooms[0],
                boundary=((0.0, 0.0), (0.98, 0.0), (0.98, 1.0), (0.0, 1.0)),
            ),
        ),
    )

    assert area_binding_status(area, jittered) is AreaBindingStatus.CURRENT
    assert area_binding_status(area, moved) is AreaBindingStatus.INVALID


def test_scoped_binding_automatically_recovers_at_guard_band_cutoff() -> None:
    floor_plan = example_floor_plan()
    kitchen, study = floor_plan.rooms
    floor_plan = replace(
        floor_plan,
        rooms=(
            replace(
                kitchen,
                boundary=(
                    (0.139, 0.0),
                    *kitchen.boundary[1:-1],
                    (0.139, 1.5),
                ),
            ),
            study,
        ),
    )
    circles = [{"x": 0.5, "y": 0.5, "radius": 0.1}]
    area = make_scoped_area(floor_plan, circles)
    jittered = replace(
        floor_plan,
        rooms=(
            replace(
                floor_plan.rooms[0],
                boundary=(
                    (0.141, 0.0),
                    *floor_plan.rooms[0].boundary[1:-1],
                    (0.141, 1.5),
                ),
            ),
            study,
        ),
    )

    current_binding = binding_for_area(jittered, circles)
    assert area["map_binding"]["local"]["segments_mm"] == []
    assert current_binding["local"]["segments_mm"]
    assert area_binding_status(area, jittered) is AreaBindingStatus.CURRENT
    assert not area_binding_allows_review(area, jittered)


def test_scoped_binding_automatically_recovers_after_diagonal_boundary_movement() -> (
    None
):
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (
            make_room(
                "sloped",
                "Sloped",
                ((0.0, 0.136), (1.0, 0.156), (1.0, 1.5), (0.0, 1.5)),
            ),
        ),
    )
    circles = [{"x": 0.5, "y": 0.5, "radius": 0.1}]
    area = make_scoped_area(floor_plan, circles)
    jittered = replace(
        floor_plan,
        rooms=(
            replace(
                floor_plan.rooms[0],
                boundary=((0.0, 0.138), (1.0, 0.158), (1.0, 1.5), (0.0, 1.5)),
            ),
        ),
    )

    assert area["map_binding"]["local"]["segments_mm"] == [[0, 136, 1000, 156]]
    assert area_binding_status(area, jittered) is AreaBindingStatus.CURRENT
    assert not area_binding_allows_review(area, jittered)


def test_scoped_binding_automatically_recovers_after_shared_wall_movement() -> None:
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (
            make_room(
                "left",
                "Left",
                ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)),
            ),
            make_room(
                "right",
                "Right",
                ((1.0, 0.0), (2.0, 0.0), (2.0, 1.0), (1.0, 1.0)),
            ),
        ),
    )
    circles = [{"x": 1.0, "y": 0.5, "radius": 0.1}]
    area = make_scoped_area(floor_plan, circles)
    jittered = replace(
        floor_plan,
        rooms=(
            floor_plan.rooms[0],
            replace(
                floor_plan.rooms[1],
                boundary=(
                    (1.002, 0.0),
                    *floor_plan.rooms[1].boundary[1:-1],
                    (1.002, 1.0),
                ),
            ),
        ),
    )

    assert area["map_binding"]["local"]["segments_mm"] == [
        [1000, 0, 1000, 1000],
        [1000, 0, 1000, 1000],
    ]
    assert area_binding_status(area, jittered) is AreaBindingStatus.CURRENT
    assert not area_binding_allows_review(area, jittered)


def test_scoped_binding_automatically_recovers_at_overlapping_circle_guard_cutoff() -> (
    None
):
    floor_plan = example_floor_plan()
    kitchen, study = floor_plan.rooms
    floor_plan = replace(
        floor_plan,
        rooms=(
            replace(
                kitchen,
                boundary=(
                    (0.139, 0.0),
                    *kitchen.boundary[1:-1],
                    (0.139, 1.5),
                ),
            ),
            study,
        ),
    )
    circles = [
        {"x": 0.45, "y": 0.5, "radius": 0.1},
        {"x": 0.5, "y": 0.5, "radius": 0.1},
    ]
    area = make_scoped_area(floor_plan, circles)
    jittered = replace(
        floor_plan,
        rooms=(
            replace(
                floor_plan.rooms[0],
                boundary=(
                    (0.141, 0.0),
                    *floor_plan.rooms[0].boundary[1:-1],
                    (0.141, 1.5),
                ),
            ),
            study,
        ),
    )

    assert area_binding_status(area, jittered) is AreaBindingStatus.CURRENT
    assert not area_binding_allows_review(area, jittered)
