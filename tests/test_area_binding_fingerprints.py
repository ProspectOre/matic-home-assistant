"""Geometry fingerprints and the scope of a saved custom area."""

from __future__ import annotations

from dataclasses import replace

import pytest

import custom_components.matic_robot.area_binding_geometry as abg
from custom_components.matic_robot.area_binding import (
    AreaBindingStatus,
    area_binding_status,
    binding_for_area,
    valid_binding,
)
from custom_components.matic_robot.area_binding_formats import (
    MAP_BINDING_VERSION,
)
from custom_components.matic_robot.area_binding_geometry import (
    floor_plan_geometry_fingerprint,
    translation_invariant_geometry_fingerprint,
)
from custom_components.matic_robot.client.models import FloorPlan
from tests.area_binding_fixtures import (
    example_floor_plan,
    make_room,
    make_scoped_area,
)


def test_fingerprint_ignores_labels_order_start_winding_and_polygon_closure() -> None:
    floor_plan = example_floor_plan()
    kitchen, study = floor_plan.rooms
    equivalent = replace(
        floor_plan,
        rooms=(
            replace(
                study,
                id="renumbered-study",
                name="Work room",
                protocol_id="different-protocol",
                boundary=((3.0, 1.0), (3.0, 0.0), (2.0, 0.0), (2.0, 1.0)),
            ),
            replace(
                kitchen,
                id="renumbered-kitchen",
                name="Galley",
                protocol_id="another-protocol",
                boundary=(
                    (2.0, 1.5),
                    (2.0, 0.0),
                    (0.0, -0.0),
                    (0.0, 1.5),
                    (2.0, 1.5),
                ),
            ),
        ),
    )

    assert floor_plan_geometry_fingerprint(equivalent) == (
        floor_plan_geometry_fingerprint(floor_plan)
    )


def test_fingerprint_quantizes_to_millimeters_and_detects_real_change() -> None:
    floor_plan = example_floor_plan()
    kitchen, study = floor_plan.rooms
    submillimeter = replace(
        floor_plan,
        rooms=(
            replace(
                kitchen,
                boundary=((0.0004, 0.0), *kitchen.boundary[1:]),
            ),
            study,
        ),
    )
    changed = replace(
        floor_plan,
        rooms=(
            replace(
                kitchen,
                boundary=((0.001, 0.0), *kitchen.boundary[1:]),
            ),
            study,
        ),
    )

    original = floor_plan_geometry_fingerprint(floor_plan)
    assert floor_plan_geometry_fingerprint(submillimeter) == original
    assert floor_plan_geometry_fingerprint(changed) != original


def test_fingerprint_preserves_duplicate_polygons() -> None:
    floor_plan = example_floor_plan()
    duplicate = replace(
        floor_plan,
        rooms=(*floor_plan.rooms, replace(floor_plan.rooms[0], id="duplicate")),
    )

    assert floor_plan_geometry_fingerprint(duplicate) != (
        floor_plan_geometry_fingerprint(floor_plan)
    )


@pytest.mark.parametrize(
    "floor_plan, error",
    [
        (replace(example_floor_plan(), rooms=()), "no room geometry"),
        (
            replace(
                example_floor_plan(),
                rooms=(
                    replace(
                        example_floor_plan().rooms[0],
                        boundary=((0.0, 0.0), (0.0004, 0.0), (0.0, 0.0004)),
                    ),
                ),
            ),
            "fewer than three",
        ),
        (
            replace(
                example_floor_plan(),
                rooms=(
                    replace(
                        example_floor_plan().rooms[0],
                        boundary=((float("nan"), 0.0), (1.0, 0.0), (0.0, 1.0)),
                    ),
                ),
            ),
            "finite",
        ),
        (
            replace(
                example_floor_plan(),
                rooms=(
                    replace(
                        example_floor_plan().rooms[0],
                        boundary=((1e308, 0.0), (1.0, 0.0), (0.0, 1.0)),
                    ),
                ),
            ),
            "out of range",
        ),
        (
            replace(
                example_floor_plan(),
                rooms=(
                    replace(
                        example_floor_plan().rooms[0],
                        boundary=((1e16, 0.0), (1.0, 0.0), (0.0, 1.0)),
                    ),
                ),
            ),
            "out of range",
        ),
    ],
)
def test_fingerprint_rejects_unusable_geometry(
    floor_plan: FloorPlan, error: str
) -> None:
    with pytest.raises(ValueError, match=error):
        floor_plan_geometry_fingerprint(floor_plan)


@pytest.mark.parametrize(
    "floor_plan",
    [
        replace(example_floor_plan(), mission_id=-1),
        replace(example_floor_plan(), mission_id=1 << 32),
        replace(example_floor_plan(), mission_id=True),
        replace(example_floor_plan(), partition_protocol_id=""),
    ],
)
def test_binding_rejects_invalid_floor_identity(floor_plan: FloorPlan) -> None:
    with pytest.raises(ValueError):
        abg.floor_identity(floor_plan)


def test_scoped_binding_contains_private_local_geometry_signature() -> None:
    floor_plan = example_floor_plan()
    circles = [
        {"x": 0.5, "y": 0.5, "radius": 0.1},
        {"x": 0.7, "y": 0.5, "radius": 0.15},
    ]

    binding = binding_for_area(floor_plan, circles)
    frame = binding["frame"]
    assert binding == {
        "version": MAP_BINDING_VERSION,
        "mission_id": 42,
        "partition_id": "synthetic-partition",
        "geometry_sha256": floor_plan_geometry_fingerprint(floor_plan),
        "local": {"occupancy": [511, 511], "segments_mm": []},
        "frame": {
            "shape_sha256": frame["shape_sha256"],
            "floor_sha256": translation_invariant_geometry_fingerprint(floor_plan),
            "rooms": [
                {
                    "room_key": frame["rooms"][0]["room_key"],
                    "circle_keys": frame["rooms"][0]["circle_keys"],
                    "boundary_mm": [[0, 0], [0, 1500], [2000, 1500], [2000, 0]],
                }
            ],
        },
    }
    assert valid_binding(binding)
    assert len(frame["rooms"][0]["circle_keys"]) == 2
    assert binding_for_area(floor_plan, list(reversed(circles))) == binding


def test_scoped_binding_fails_closed_when_unanchored_containing_room_changes() -> None:
    floor_plan = example_floor_plan()
    area = make_scoped_area(floor_plan)
    kitchen, study = floor_plan.rooms
    changed_elsewhere = replace(
        floor_plan,
        rooms=(
            replace(
                kitchen,
                boundary=((0.0, 0.0), (2.2, 0.0), (2.2, 1.5), (0.0, 1.5)),
            ),
            replace(
                study,
                boundary=((2.2, 0.0), (3.2, 0.0), (3.2, 1.0), (2.2, 1.0)),
            ),
        ),
    )

    assert floor_plan_geometry_fingerprint(changed_elsewhere) != (
        floor_plan_geometry_fingerprint(floor_plan)
    )
    assert (
        area_binding_status(area, changed_elsewhere)
        is AreaBindingStatus.GEOMETRY_CHANGED
    )


def test_scoped_binding_rejects_translated_remote_room_with_same_invariant(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    floor_plan = example_floor_plan()
    area = make_scoped_area(floor_plan, [{"x": 0.1, "y": 0.5, "radius": 0.05}])
    moved_remote_room = replace(
        floor_plan,
        rooms=(
            floor_plan.rooms[0],
            replace(
                floor_plan.rooms[1],
                boundary=tuple(
                    (x + 1.0, y + 2.0) for x, y in floor_plan.rooms[1].boundary
                ),
            ),
        ),
    )
    monkeypatch.setattr(
        abg,
        "translation_invariant_geometry_fingerprint",
        lambda example_floor_plan: area["map_binding"]["frame"]["floor_sha256"],
    )

    assert (
        area_binding_status(area, moved_remote_room)
        is AreaBindingStatus.GEOMETRY_CHANGED
    )


def test_scoped_binding_rejects_translated_map_without_local_boundary_anchor() -> None:
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (
            make_room(
                "room", "Room", ((0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (0.0, 10.0))
            ),
        ),
    )
    circles = [{"x": 5.0, "y": 5.0, "radius": 0.35}]
    area = make_scoped_area(floor_plan, circles)
    translated = replace(
        floor_plan,
        rooms=(
            replace(
                floor_plan.rooms[0],
                boundary=((1.0, 0.0), (11.0, 0.0), (11.0, 10.0), (1.0, 10.0)),
            ),
        ),
    )

    assert area["map_binding"]["local"]["segments_mm"] == []
    assert (
        binding_for_area(translated, circles)["local"] == (area["map_binding"]["local"])
    )
    assert floor_plan_geometry_fingerprint(translated) != (
        floor_plan_geometry_fingerprint(floor_plan)
    )
    assert area_binding_status(area, translated) is AreaBindingStatus.GEOMETRY_CHANGED


def test_scoped_binding_rejects_altered_circles_before_map_drift_fallback() -> None:
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (
            make_room(
                "room", "Room", ((0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (0.0, 10.0))
            ),
        ),
    )
    area = make_scoped_area(floor_plan, [{"x": 5.0, "y": 5.0, "radius": 0.35}])
    altered = {**area, "circles": [{"x": 5.5, "y": 5.0, "radius": 0.35}]}
    translated = replace(
        floor_plan,
        rooms=(
            replace(
                floor_plan.rooms[0],
                boundary=((1.0, 0.0), (11.0, 0.0), (11.0, 10.0), (1.0, 10.0)),
            ),
        ),
    )

    assert area_binding_status(altered, translated) is AreaBindingStatus.INVALID


def test_scoped_binding_uses_union_of_separated_mark_neighborhoods() -> None:
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (
            make_room(
                "outer",
                "Outer",
                ((0.0, 0.0), (10.0, 0.0), (10.0, 2.0), (0.0, 2.0)),
            ),
            make_room(
                "middle",
                "Middle",
                ((4.5, 0.5), (5.5, 0.5), (5.5, 1.5), (4.5, 1.5)),
            ),
        ),
    )
    circles = [
        {"x": 1.0, "y": 1.0, "radius": 0.1},
        {"x": 9.0, "y": 1.0, "radius": 0.1},
    ]
    area = make_scoped_area(floor_plan, circles)
    changed_between_marks = replace(
        floor_plan,
        rooms=(
            floor_plan.rooms[0],
            replace(
                floor_plan.rooms[1],
                boundary=((4.4, 0.5), (5.6, 0.5), (5.6, 1.5), (4.4, 1.5)),
            ),
        ),
    )

    assert floor_plan_geometry_fingerprint(changed_between_marks) != (
        floor_plan_geometry_fingerprint(floor_plan)
    )
    assert area_binding_status(area, changed_between_marks) is AreaBindingStatus.CURRENT


def test_mixed_area_checks_frame_anchor_for_every_circle() -> None:
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (
            make_room("near", "Near", ((0.0, 0.0), (4.0, 0.0), (4.0, 4.0), (0.0, 4.0))),
            make_room(
                "interior",
                "Interior",
                ((20.0, 0.0), (40.0, 0.0), (40.0, 20.0), (20.0, 20.0)),
            ),
        ),
    )
    circles = [
        {"x": 0.2, "y": 2.0, "radius": 0.05},
        {"x": 30.0, "y": 10.0, "radius": 0.2},
    ]
    area = make_scoped_area(floor_plan, circles)
    translated_interior = replace(
        floor_plan,
        rooms=(
            floor_plan.rooms[0],
            replace(
                floor_plan.rooms[1],
                boundary=tuple(
                    (x + 1.0, y + 2.0) for x, y in floor_plan.rooms[1].boundary
                ),
            ),
        ),
    )

    assert area["map_binding"]["local"]["segments_mm"]
    assert area_binding_status(area, translated_interior) is (
        AreaBindingStatus.GEOMETRY_CHANGED
    )


def test_mixed_area_rejects_incomplete_saved_circle_anchor_coverage() -> None:
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (
            make_room("near", "Near", ((0.0, 0.0), (4.0, 0.0), (4.0, 4.0), (0.0, 4.0))),
            make_room(
                "interior",
                "Interior",
                ((20.0, 0.0), (40.0, 0.0), (40.0, 20.0), (20.0, 20.0)),
            ),
        ),
    )
    circles = [
        {"x": 0.2, "y": 2.0, "radius": 0.05},
        {"x": 30.0, "y": 10.0, "radius": 0.2},
    ]
    area = make_scoped_area(floor_plan, circles)
    translated_interior = replace(
        floor_plan,
        rooms=(
            floor_plan.rooms[0],
            replace(
                floor_plan.rooms[1],
                boundary=tuple(
                    (x + 1.0, y + 2.0) for x, y in floor_plan.rooms[1].boundary
                ),
            ),
        ),
    )
    anchors = area["map_binding"]["frame"]["rooms"]
    assert len(anchors) == 2

    omitted_anchor = {**area, "map_binding": dict(area["map_binding"])}
    omitted_anchor["map_binding"]["frame"]["rooms"] = [anchors[0]]
    assert area_binding_status(omitted_anchor, translated_interior) is (
        AreaBindingStatus.GEOMETRY_CHANGED
    )

    omitted_circle = {**area, "map_binding": dict(area["map_binding"])}
    omitted_circle["map_binding"]["frame"]["rooms"] = [
        {**anchors[0], "circle_keys": anchors[0]["circle_keys"][:0]},
        anchors[1],
    ]
    assert area_binding_status(omitted_circle, translated_interior) is (
        AreaBindingStatus.INVALID
    )
