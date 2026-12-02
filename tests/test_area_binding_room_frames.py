"""Custom-area identities when room boundaries or anchors change."""

from __future__ import annotations

import math
from dataclasses import replace
from unittest.mock import patch

import pytest

import custom_components.matic_robot.area_binding_geometry as abg
from custom_components.matic_robot.area_binding import (
    AreaBindingStatus,
    area_binding_status,
    binding_for_area,
)
from custom_components.matic_robot.area_binding_formats import (
    AREA_SCHEMA_VERSION,
)
from custom_components.matic_robot.area_geometry import (
    GeometryTooComplex,
)
from custom_components.matic_robot.client.models import FloorPlan
from tests import legacy_bindings
from tests.area_binding_fixtures import (
    example_floor_plan,
    make_room,
    make_scoped_area,
)


def test_unanchored_area_fails_closed_when_all_frame_extrema_change() -> None:
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (
            make_room(
                "left", "Left", ((0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (0.0, 10.0))
            ),
            make_room(
                "right", "Right", ((20.0, 0.0), (30.0, 0.0), (30.0, 10.0), (20.0, 10.0))
            ),
        ),
    )
    area = make_scoped_area(floor_plan, [{"x": 5.0, "y": 5.0, "radius": 0.2}])
    edited = replace(
        floor_plan,
        rooms=(
            *(
                replace(
                    room,
                    boundary=tuple((x + 1.0, y + 2.0) for x, y in room.boundary),
                )
                for room in floor_plan.rooms[:1]
            ),
            replace(
                floor_plan.rooms[1],
                boundary=((22.0, 1.0), (32.0, 1.0), (32.0, 13.0), (22.0, 13.0)),
            ),
        ),
    )

    assert not area["map_binding"]["local"]["segments_mm"]
    assert area_binding_status(area, edited) is AreaBindingStatus.GEOMETRY_CHANGED


def test_unanchored_area_fails_closed_when_all_containing_room_extrema_change() -> None:
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (
            make_room(
                "home", "Home", ((0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (0.0, 10.0))
            ),
            make_room(
                "remote",
                "Remote",
                ((20.0, 0.0), (30.0, 0.0), (30.0, 10.0), (20.0, 10.0)),
            ),
        ),
    )
    area = make_scoped_area(floor_plan, [{"x": 5.0, "y": 5.0, "radius": 0.2}])
    changed = replace(
        floor_plan,
        rooms=(
            replace(
                floor_plan.rooms[0],
                boundary=(
                    (1.0, 2.0),
                    (12.0, 2.0),
                    (12.0, 13.0),
                    (9.0, 13.0),
                    (10.0, 12.0),
                    (1.0, 13.0),
                ),
            ),
            floor_plan.rooms[1],
        ),
    )

    assert not area["map_binding"]["local"]["segments_mm"]
    assert area_binding_status(area, changed) is AreaBindingStatus.GEOMETRY_CHANGED


def test_unanchored_anchor_recomputation_budget_exhaustion_fails_closed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (
            make_room(
                "home", "Home", ((0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (0.0, 10.0))
            ),
        ),
    )
    area = make_scoped_area(floor_plan, [{"x": 5.0, "y": 5.0, "radius": 0.2}])
    moved = replace(
        floor_plan,
        rooms=(
            replace(
                floor_plan.rooms[0],
                boundary=((1.0, 0.0), (11.0, 0.0), (11.0, 10.0), (1.0, 10.0)),
            ),
        ),
    )

    def exhaust_budget(*args, **kwargs):
        raise GeometryTooComplex("synthetic anchor query exhaustion")

    monkeypatch.setattr(abg, "translation_room_anchors", exhaust_budget)
    assert area_binding_status(area, moved) is AreaBindingStatus.INVALID


def test_room_anchor_containment_uses_the_shared_geometry_budget() -> None:
    geometry = abg.room_geometry_index(example_floor_plan())
    geometry._query_work_remaining = 1

    with pytest.raises(GeometryTooComplex, match="query budget exhausted"):
        geometry.containing_indices(1.0, 0.5)

    assert geometry._query_work_remaining == 0


def test_room_anchor_containment_rejects_an_exhausted_shared_budget() -> None:
    geometry = abg.room_geometry_index(example_floor_plan())
    geometry._query_work_remaining = 0

    with pytest.raises(GeometryTooComplex, match="budget exhausted"):
        geometry.containing_indices(1.0, 0.5)


def test_unanchored_area_ignores_moved_remote_duplicate_room() -> None:
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (
            make_room(
                "home", "Home", ((0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (0.0, 10.0))
            ),
            make_room(
                "remote",
                "Remote",
                ((20.0, 0.0), (30.0, 0.0), (30.0, 10.0), (20.0, 10.0)),
            ),
        ),
    )
    area = make_scoped_area(floor_plan, [{"x": 5.0, "y": 5.0, "radius": 0.2}])
    area["map_binding"] = legacy_bindings.v3(floor_plan, area["circles"])
    anchor = area["map_binding"]["translation_room_anchors"][0]
    anchor["circle_keys"] = [key.upper() for key in anchor["circle_keys"]]
    changed = replace(
        floor_plan,
        rooms=(
            floor_plan.rooms[0],
            replace(
                floor_plan.rooms[1],
                boundary=((21.0, 0.0), (31.0, 0.0), (31.0, 10.0), (21.0, 10.0)),
            ),
        ),
    )

    assert len(area["map_binding"]["translation_room_anchors"]) == 1
    assert area_binding_status(area, changed) is AreaBindingStatus.CURRENT


def test_mixed_room_anchors_cannot_substitute_another_room() -> None:
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (
            make_room("lower", "Lower", ((0.0, 0.0), (10.0, 0.0), (0.0, 10.0))),
            make_room("upper", "Upper", ((10.0, 10.0), (10.0, 0.0), (0.0, 10.0))),
        ),
    )
    circles = [
        {"x": 0.4, "y": 0.4, "radius": 0.1},
        {"x": 8.0, "y": 8.0, "radius": 0.1},
    ]
    area = make_scoped_area(floor_plan, circles)
    moved_upper = replace(
        floor_plan,
        rooms=(
            floor_plan.rooms[0],
            replace(
                floor_plan.rooms[1],
                boundary=tuple((x + 0.1, y) for x, y in floor_plan.rooms[1].boundary),
            ),
        ),
    )

    anchors = area["map_binding"]["frame"]["rooms"]
    assert len(anchors) == 2
    assert anchors[0]["circle_keys"] != anchors[1]["circle_keys"]
    assert area_binding_status(area, moved_upper) is AreaBindingStatus.GEOMETRY_CHANGED


@pytest.mark.parametrize("partition_changed", [False, True])
def test_room_frame_reconciles_remote_reshaping_with_unchanged_bounds(
    partition_changed: bool,
) -> None:
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (
            make_room(
                "living",
                "Living",
                ((0.0, 0.0), (20.0, 0.0), (20.0, 20.0), (0.0, 20.0)),
            ),
        ),
    )
    circles = [{"x": 5.0, "y": 5.0, "radius": 0.2}]
    area = make_scoped_area(floor_plan, circles)
    reshaped = replace(
        floor_plan,
        rooms=(
            replace(
                floor_plan.rooms[0],
                boundary=(
                    (0.0, 0.0),
                    (20.0, 0.0),
                    (20.0, 20.0),
                    (12.0, 20.0),
                    (12.0, 19.0),
                    (8.0, 19.0),
                    (8.0, 20.0),
                    (0.0, 20.0),
                ),
            ),
        ),
    )
    if partition_changed:
        reshaped = replace(
            reshaped,
            partition_protocol_id="refined-partition",
            partition_id_wire=b"refined-partition",
        )

    saved = area["map_binding"]["frame"]["rooms"][0]["boundary_mm"]
    current = abg.translation_room_anchors(reshaped, circles)[0]["boundary_mm"]
    assert abg.room_bounds(saved) == abg.room_bounds(current)
    assert saved != current
    assert area_binding_status(area, reshaped) is AreaBindingStatus.CURRENT


def test_scoped_binding_rejects_malformed_translation_room_anchors() -> None:
    area = make_scoped_area()
    original = area["map_binding"]["frame"]["rooms"]
    invalid_anchor_sets = [
        "not-a-list",
        [None],
        [{**original[0], "fingerprint": "0" * 64}],
        [{**original[0], "boundary_mm": [[0, 0], [1, 1]]}],
        [{**original[0], "boundary_mm": [[0, 0], [0, 0], [0, 0]]}],
        [
            {
                **original[0],
                "room_key": "invalid",
            }
        ],
        [
            {
                **original[0],
                "circle_keys": [original[0]["circle_keys"][0]] * 2,
            }
        ],
    ]
    for anchors in invalid_anchor_sets:
        corrupted = {**area, "map_binding": dict(area["map_binding"])}
        corrupted["map_binding"]["frame"]["rooms"] = anchors
        assert (
            area_binding_status(corrupted, example_floor_plan())
            is AreaBindingStatus.INVALID
        )

    corrupted = {**area, "map_binding": dict(area["map_binding"])}
    corrupted["map_binding"]["frame"]["rooms"] = [*original]
    with patch.object(abg, "MAX_TRANSLATION_ROOM_ANCHORS", 0):
        assert (
            area_binding_status(corrupted, example_floor_plan())
            is AreaBindingStatus.INVALID
        )
    with patch.object(abg, "MAX_TRANSLATION_ROOM_CIRCLE_ASSOCIATIONS", 0):
        assert (
            area_binding_status(corrupted, example_floor_plan())
            is AreaBindingStatus.INVALID
        )


def test_duplicate_current_room_anchor_keys_fail_closed() -> None:
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (
            make_room("lower", "Lower", ((0.0, 0.0), (10.0, 0.0), (0.0, 10.0))),
            make_room("upper", "Upper", ((10.0, 10.0), (10.0, 0.0), (0.0, 10.0))),
        ),
    )
    area = make_scoped_area(
        floor_plan,
        [
            {"x": 0.4, "y": 0.4, "radius": 0.1},
            {"x": 8.0, "y": 8.0, "radius": 0.1},
        ],
    )
    moved = replace(
        floor_plan,
        rooms=(
            floor_plan.rooms[0],
            replace(
                floor_plan.rooms[1],
                boundary=tuple((x + 0.1, y) for x, y in floor_plan.rooms[1].boundary),
            ),
        ),
    )
    with patch.object(abg, "_translation_room_key", return_value="a" * 64):
        assert area_binding_status(area, moved) is AreaBindingStatus.GEOMETRY_CHANGED


def test_unanchored_area_fails_closed_for_ambiguous_moved_duplicate_rooms() -> None:
    boundary = ((0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (0.0, 10.0))
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (
            make_room("first", "First", boundary),
            make_room("second", "Second", boundary),
        ),
    )
    area = make_scoped_area(floor_plan, [{"x": 5.0, "y": 5.0, "radius": 0.2}])
    shifted = replace(
        floor_plan,
        rooms=tuple(
            replace(
                room,
                boundary=tuple((x + 1.0, y + 2.0) for x, y in room.boundary),
            )
            for room in floor_plan.rooms
        ),
    )

    assert len(area["map_binding"]["frame"]["rooms"]) == 2
    assert area_binding_status(area, shifted) is AreaBindingStatus.GEOMETRY_CHANGED


def test_unanchored_area_ignores_coincident_remote_extrema_edits() -> None:
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (
            make_room(
                "left",
                "Left",
                ((-20.0, 0.0), (-10.0, 0.0), (-10.0, 10.0), (-20.0, 10.0)),
            ),
            make_room(
                "home", "Home", ((0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (0.0, 10.0))
            ),
            make_room(
                "right", "Right", ((20.0, 0.0), (30.0, 0.0), (30.0, 10.0), (20.0, 10.0))
            ),
        ),
    )
    area = make_scoped_area(floor_plan, [{"x": 5.0, "y": 5.0, "radius": 0.2}])
    changed = replace(
        floor_plan,
        rooms=(
            replace(
                floor_plan.rooms[0],
                boundary=((-19.0, 0.0), (-9.0, 0.0), (-9.0, 10.0), (-19.0, 10.0)),
            ),
            floor_plan.rooms[1],
            replace(
                floor_plan.rooms[2],
                boundary=((21.0, 0.0), (31.0, 0.0), (31.0, 10.0), (21.0, 10.0)),
            ),
        ),
    )

    assert area_binding_status(area, changed) is AreaBindingStatus.CURRENT


def test_room_frame_rejects_translated_contour_that_keeps_old_right_corners() -> None:
    """Fixed contour vertices must be corresponding directional extrema."""
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (
            make_room(
                "home", "Home", ((0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (0.0, 10.0))
            ),
        ),
    )
    area = make_scoped_area(floor_plan, [{"x": 5.0, "y": 5.0, "radius": 0.2}])
    # Translate the frame by 15 mm. Keep the old right corners as ordinary
    # collinear contour vertices, then move one new extreme another 1 mm.
    # This defeats the old "two shared boundary points" check without being
    # one uniform landmark translation.
    translated = replace(
        floor_plan,
        rooms=(
            replace(
                floor_plan.rooms[0],
                boundary=(
                    (0.015, 0.0),
                    (10.0, 0.0),
                    (10.015, 0.0),
                    (10.016, 10.0),
                    (10.0, 10.0),
                    (0.015, 10.0),
                ),
            ),
        ),
    )
    assert area_binding_status(area, translated) is AreaBindingStatus.GEOMETRY_CHANGED


@pytest.mark.parametrize(
    ("boundary", "circle", "angle"),
    [
        (
            ((0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (0.0, 0.2)),
            {"x": 8.0, "y": 7.0, "radius": 0.2},
            0.00065,
        ),
        (
            ((0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (0.0, 0.2)),
            {"x": 8.0, "y": 7.0, "radius": 0.2},
            0.0015,
        ),
        (
            ((0.0, 0.0), (10.0, 0.0), (10.0, 0.3), (0.0, 0.3)),
            {"x": 8.0, "y": 0.15, "radius": 0.05},
            0.0015,
        ),
        (
            ((0.0, 0.0), (30.0, 0.0), (30.0, 0.3), (0.0, 0.3)),
            {"x": 24.0, "y": 0.15, "radius": 0.05},
            0.0015,
        ),
        (
            ((0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (0.0, 10.0)),
            {"x": 8.0, "y": 7.0, "radius": 0.2},
            0.0015,
        ),
    ],
)
def test_room_frame_rejects_rotation_with_short_edge_fixed_extrema(
    boundary: tuple[tuple[float, float], ...],
    circle: dict[str, float],
    angle: float,
) -> None:
    """Rounded short-edge extrema cannot anchor an otherwise rotated frame."""
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (make_room("home", "Home", boundary),),
    )
    area = make_scoped_area(floor_plan, [circle])
    cosine = math.cos(angle)
    sine = math.sin(angle)
    rotated = replace(
        floor_plan,
        rooms=(
            replace(
                floor_plan.rooms[0],
                boundary=tuple(
                    (x * cosine - y * sine, x * sine + y * cosine) for x, y in boundary
                ),
            ),
        ),
    )

    saved_anchor = area["map_binding"]["frame"]["rooms"][0]
    current_anchor = abg.translation_room_anchors(rotated, [circle])[0]
    assert area_binding_status(area, rotated) is AreaBindingStatus.GEOMETRY_CHANGED
    assert not abg.room_frame_matches(
        saved_anchor,
        current_anchor,
        abg.room_geometry_index(rotated),
    )


def test_room_frame_accepts_one_millimeter_corner_refinement() -> None:
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (
            make_room(
                "home", "Home", ((0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (0.0, 10.0))
            ),
        ),
    )
    area = make_scoped_area(floor_plan, [{"x": 5.0, "y": 5.0, "radius": 0.2}])
    refined = replace(
        floor_plan,
        rooms=(
            replace(
                floor_plan.rooms[0],
                boundary=((0.0, 0.0), (10.0, 0.0), (10.001, 10.0), (0.0, 10.0)),
            ),
        ),
    )

    assert area_binding_status(area, refined) is AreaBindingStatus.CURRENT


def test_translation_room_anchor_count_is_bounded() -> None:
    floor_plan = example_floor_plan()
    with patch.object(abg, "MAX_TRANSLATION_ROOM_ANCHORS", 0):
        with pytest.raises(
            ValueError, match="too many rooms for scoped area frame anchors"
        ):
            binding_for_area(floor_plan, [{"x": 0.5, "y": 0.5, "radius": 0.1}])


def test_translation_room_circle_association_count_is_bounded() -> None:
    with (
        patch.object(abg, "MAX_TRANSLATION_ROOM_CIRCLE_ASSOCIATIONS", 0),
        pytest.raises(ValueError, match="too many circle-room frame anchors"),
    ):
        binding_for_area(example_floor_plan(), [{"x": 0.5, "y": 0.5, "radius": 0.1}])


def test_room_frames_must_keep_each_circle_in_its_room() -> None:
    floor = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (
            make_room("a", "A", ((0.0, 0.0), (4.0, 0.0), (4.0, 4.0))),
            make_room("b", "B", ((0.0, 0.0), (4.0, 4.0), (0.0, 4.0))),
        ),
    )
    circles = [{"x": 3.0, "y": 1.0, "radius": 0.1}, {"x": 1.0, "y": 3.0, "radius": 0.1}]
    binding = binding_for_area(floor, circles)
    first, second = binding["frame"]["rooms"]
    first["circle_keys"], second["circle_keys"] = (
        second["circle_keys"],
        first["circle_keys"],
    )
    remote = make_room("remote", "Remote", ((20.0, 20.0), (21.0, 20.0), (21.0, 21.0)))
    area = {
        "schema_version": AREA_SCHEMA_VERSION,
        "circles": circles,
        "map_binding": binding,
    }
    changed = replace(floor, rooms=(*floor.rooms, remote))
    assert area_binding_status(area, changed) is AreaBindingStatus.GEOMETRY_CHANGED
