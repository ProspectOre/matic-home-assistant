"""Bounded neighbourhood hashes for dense custom-area geometry."""

from __future__ import annotations

from dataclasses import replace
from unittest.mock import patch

import pytest

import custom_components.matic_robot.area_binding_comparison as abcmp
import custom_components.matic_robot.area_binding_geometry as abg
from custom_components.matic_robot.area_binding import (
    AreaBindingStatus,
    area_binding_allows_review,
    area_binding_status,
    binding_for_area,
)
from custom_components.matic_robot.area_binding_formats import (
    AREA_SCHEMA_VERSION,
)
from custom_components.matic_robot.area_binding_geometry import (
    floor_plan_geometry_fingerprint,
    translation_invariant_geometry_fingerprint,
)
from custom_components.matic_robot.area_geometry import (
    GeometryTooComplex,
)
from custom_components.matic_robot.client.models import FloorPlan
from tests.area_binding_fixtures import (
    binding_kind,
    example_floor_plan,
    make_room,
    refined_partition,
)


def test_large_local_geometry_uses_room_anchored_hash_binding() -> None:
    floor_plan = example_floor_plan()
    circles = [{"x": 0.5, "y": 0.5, "radius": 0.5}]
    boundary = [
        *((index / 75, 0.0) for index in range(75)),
        *((1.0, index / 75) for index in range(75)),
        *((1.0 - index / 75, 1.0) for index in range(75)),
        *((0.0, 1.0 - index / 75) for index in range(75)),
    ]
    floor_plan = replace(
        floor_plan, rooms=(replace(floor_plan.rooms[0], boundary=tuple(boundary)),)
    )
    binding = binding_for_area(floor_plan, circles)
    assert binding_kind(binding) == "neighbourhood"
    area = {
        "schema_version": AREA_SCHEMA_VERSION,
        "circles": circles,
        "map_binding": binding,
    }
    assert area_binding_status(area, floor_plan) is AreaBindingStatus.CURRENT
    changed = replace(
        floor_plan,
        rooms=(replace(floor_plan.rooms[0], boundary=(*boundary[:-1], (0.0, 0.9))),),
    )
    assert area_binding_status(area, changed) is not AreaBindingStatus.CURRENT


def test_anchored_hash_binding_survives_unrelated_map_updates() -> None:
    circles = [{"x": 0.5, "y": 0.5, "radius": 0.5}]
    boundary = tuple(
        [(index / 75, 0.0) for index in range(75)]
        + [(1.0, index / 75) for index in range(75)]
        + [(1.0 - index / 75, 1.0) for index in range(75)]
        + [(0.0, 1.0 - index / 75) for index in range(75)]
    )
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (make_room("room", "Room", boundary),),
    )
    binding = binding_for_area(floor_plan, circles)
    area = {
        "schema_version": AREA_SCHEMA_VERSION,
        "circles": circles,
        "map_binding": binding,
    }
    assert binding_kind(binding) == "neighbourhood"

    unrelated_room = make_room(
        "remote", "Remote", ((20.0, 20.0), (21.0, 20.0), (21.0, 21.0), (20.0, 21.0))
    )
    changed = replace(floor_plan, rooms=(*floor_plan.rooms, unrelated_room))
    assert floor_plan_geometry_fingerprint(changed) != binding["geometry_sha256"]
    assert (
        translation_invariant_geometry_fingerprint(changed)
        != binding["frame"]["floor_sha256"]
    )
    assert area_binding_status(area, changed) is AreaBindingStatus.CURRENT
    assert area_binding_allows_review(area, changed) is False


@pytest.mark.parametrize("partition_changed", [False, True])
def test_anchored_hash_binding_rejects_new_room_covering_saved_circle(
    partition_changed: bool,
) -> None:
    circles = [{"x": 0.5, "y": 0.5, "radius": 0.5}]
    boundary = tuple(
        [(index / 75, 0.0) for index in range(75)]
        + [(1.0, index / 75) for index in range(75)]
        + [(1.0 - index / 75, 1.0) for index in range(75)]
        + [(0.0, 1.0 - index / 75) for index in range(75)]
    )
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (make_room("room", "Room", boundary),),
    )
    binding = binding_for_area(floor_plan, circles)
    area = {
        "schema_version": AREA_SCHEMA_VERSION,
        "circles": circles,
        "map_binding": binding,
    }
    assert binding_kind(binding) == "neighbourhood"

    overlapping_room = make_room(
        "overlap",
        "Overlap",
        ((-10.0, -10.0), (11.0, -10.0), (11.0, 11.0), (-10.0, 11.0)),
    )
    changed = refined_partition(floor_plan, partition_changed=partition_changed)
    changed = replace(changed, rooms=(*changed.rooms, overlapping_room))
    assert area_binding_status(area, changed) in {
        AreaBindingStatus.GEOMETRY_CHANGED,
        AreaBindingStatus.INVALID,
    }


def test_anchored_hash_binding_rejects_area_room_frame_translation() -> None:
    circles = [{"x": 0.5, "y": 0.5, "radius": 0.5}]
    boundary = tuple(
        [(index / 75, 0.0) for index in range(75)]
        + [(1.0, index / 75) for index in range(75)]
        + [(1.0 - index / 75, 1.0) for index in range(75)]
        + [(0.0, 1.0 - index / 75) for index in range(75)]
    )
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (make_room("room", "Room", boundary),),
    )
    binding = binding_for_area(floor_plan, circles)
    area = {
        "schema_version": AREA_SCHEMA_VERSION,
        "circles": circles,
        "map_binding": binding,
    }
    translated = replace(
        floor_plan,
        rooms=(
            replace(
                floor_plan.rooms[0],
                boundary=tuple((x + 0.1, y) for x, y in boundary),
            ),
        ),
    )
    assert area_binding_status(area, translated) is AreaBindingStatus.GEOMETRY_CHANGED


def test_saved_room_frame_match_rejects_inconsistent_evidence() -> None:
    floor_plan = example_floor_plan()
    circles = [{"x": 1.0, "y": 0.75, "radius": 0.2}]
    room_geometry = abg.room_geometry_index(floor_plan)
    anchors = abg.translation_room_anchors(
        floor_plan, circles, room_geometry=room_geometry
    )
    assert anchors
    match = abcmp.saved_room_frames_match

    assert not match([anchors[0], anchors[0]], circles, floor_plan, room_geometry)
    assert not match(
        [{**anchors[0], "circle_keys": []}],
        circles,
        floor_plan,
        room_geometry,
    )
    failed_room_keys = {"stale-room"}
    associations_valid = [True]
    assert not match(
        [{**anchors[0], "circle_keys": ["0" * 64]}],
        circles,
        floor_plan,
        room_geometry,
        failed_room_keys=failed_room_keys,
        associations_valid=associations_valid,
    )
    assert not failed_room_keys
    assert associations_valid == [False]

    with patch.object(
        abcmp,
        "translation_room_anchors",
        return_value=[anchors[0], anchors[0]],
    ):
        assert not match(anchors, circles, floor_plan, room_geometry)
    with patch.object(abcmp, "translation_room_anchors", return_value=[]):
        assert not match(anchors, circles, floor_plan, room_geometry)
    with (
        patch.object(abcmp, "translation_room_anchors", return_value=anchors),
        patch.object(abcmp, "room_frame_matches", return_value=False),
    ):
        assert not match(anchors, circles, floor_plan, room_geometry)


def test_anchored_hash_binding_fails_closed_without_frame_proof() -> None:
    floor_plan = example_floor_plan()
    circles = [{"x": 1.0, "y": 0.75, "radius": 0.2}]
    with patch.object(abcmp, "MAX_LOCAL_SEGMENT_MATCH_SEGMENTS", -1):
        binding = binding_for_area(floor_plan, circles)
    assert binding_kind(binding) == "neighbourhood"
    area = {
        "schema_version": AREA_SCHEMA_VERSION,
        "circles": circles,
        "map_binding": binding,
    }
    changed = replace(
        floor_plan,
        rooms=(
            *floor_plan.rooms,
            make_room(
                "remote",
                "Remote",
                ((20.0, 20.0), (21.0, 20.0), (21.0, 21.0), (20.0, 21.0)),
            ),
        ),
    )
    local_hash = binding["local"]["sha256"]

    with (
        patch.object(
            abg,
            "neighbourhood_fingerprint",
            return_value=local_hash,
        ),
        patch.object(abcmp, "saved_room_frames_match", return_value=False),
    ):
        assert area_binding_status(area, changed) is AreaBindingStatus.GEOMETRY_CHANGED

    with (
        patch.object(
            abg,
            "neighbourhood_fingerprint",
            return_value=local_hash,
        ),
        patch.object(abcmp, "saved_room_frames_match", return_value=True),
        patch.object(
            abg,
            "translation_invariant_geometry_fingerprint",
            return_value=binding["frame"]["floor_sha256"],
        ),
    ):
        assert area_binding_status(area, changed) is AreaBindingStatus.GEOMETRY_CHANGED

    with (
        patch.object(
            abg,
            "neighbourhood_fingerprint",
            return_value=local_hash,
        ),
        patch.object(
            abcmp,
            "saved_room_frames_match",
            side_effect=GeometryTooComplex("frame evidence budget exhausted"),
        ),
    ):
        assert area_binding_status(area, changed) is AreaBindingStatus.GEOMETRY_CHANGED


def test_incomplete_room_anchors_fall_back_to_bounded_hash_binding() -> None:
    floor_plan = example_floor_plan()
    circles = [{"x": 1.0, "y": 0.75, "radius": 0.2}]
    with (
        patch.object(abcmp, "MAX_LOCAL_SEGMENT_MATCH_SEGMENTS", -1),
        patch.object(abg, "translation_room_anchors", return_value=[]),
    ):
        binding = binding_for_area(floor_plan, circles)

    assert binding_kind(binding) == "frameless"


def test_frameless_neighbourhood_binding_fails_closed_on_map_drift() -> None:
    circles = [{"x": 0.5, "y": 0.5, "radius": 0.5}]
    boundary = tuple(
        [(index / 75, 0.0) for index in range(75)]
        + [(1.0, index / 75) for index in range(75)]
        + [(1.0 - index / 75, 1.0) for index in range(75)]
        + [(0.0, 1.0 - index / 75) for index in range(75)]
    )
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (make_room("room", "Room", boundary),),
    )
    with patch.object(
        abg,
        "translation_room_anchors",
        side_effect=GeometryTooComplex("synthetic anchor work exhausted"),
    ):
        binding = binding_for_area(floor_plan, circles)
    assert binding_kind(binding) == "frameless"

    area = {
        "schema_version": AREA_SCHEMA_VERSION,
        "circles": circles,
        "map_binding": binding,
    }
    changed = replace(
        floor_plan,
        rooms=(
            *floor_plan.rooms,
            make_room(
                "remote",
                "Remote",
                ((20.0, 20.0), (21.0, 20.0), (21.0, 21.0), (20.0, 21.0)),
            ),
        ),
    )
    assert area_binding_status(area, changed) is AreaBindingStatus.GEOMETRY_CHANGED


def test_dense_area_hash_keeps_separated_circle_union_scope(monkeypatch) -> None:
    edge = tuple(
        [(index / 200 * 20, 0.0) for index in range(201)]
        + [(20.0, index / 100 * 2) for index in range(101)]
        + [(20 - index / 200 * 20, 2.0) for index in range(201)]
        + [(0.0, 2 - index / 100 * 2) for index in range(101)]
    )
    base = FloorPlan(1, "partition", b"partition", (make_room("main", "Main", edge),))
    circles = [
        {"x": 1.0, "y": 0.3, "radius": 0.2},
        {"x": 19.0, "y": 0.3, "radius": 0.2},
    ]
    monkeypatch.setattr(abcmp, "MAX_LOCAL_SEGMENT_MATCH_SEGMENTS", 1)
    binding = binding_for_area(base, circles)
    assert binding_kind(binding) == "neighbourhood"

    gap = make_room("gap", "Gap", ((9.5, 0.5), (10.5, 0.5), (10.5, 1.5), (9.5, 1.5)))
    changed = replace(base, rooms=(*base.rooms, gap))
    area = {
        "schema_version": AREA_SCHEMA_VERSION,
        "circles": circles,
        "map_binding": binding,
    }
    assert area_binding_status(area, changed) is AreaBindingStatus.CURRENT
    assert area_binding_allows_review(area, changed) is False
    duplicated_boundary = replace(
        base,
        rooms=(*base.rooms, make_room("duplicate", "Duplicate", edge)),
    )
    assert (
        area_binding_status(
            {
                "schema_version": AREA_SCHEMA_VERSION,
                "circles": circles,
                "map_binding": binding,
            },
            duplicated_boundary,
        )
        is AreaBindingStatus.GEOMETRY_CHANGED
    )


def test_dense_hash_verification_accepts_saved_center_boundary_tolerance(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    floor_plan = FloorPlan(
        1,
        "partition",
        b"partition",
        (
            make_room(
                "main", "Main", ((0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (0.0, 10.0))
            ),
        ),
    )
    circles = [{"x": 0.005, "y": 5.0, "radius": 0.2}]
    monkeypatch.setattr(abcmp, "MAX_LOCAL_SEGMENT_MATCH_SEGMENTS", -1)
    binding = binding_for_area(floor_plan, circles)
    boundary_moved_inward = replace(
        floor_plan,
        rooms=(
            replace(
                floor_plan.rooms[0],
                boundary=((0.01, 0.0), (10.0, 0.0), (10.0, 10.0), (0.01, 10.0)),
            ),
        ),
    )
    area = {
        "schema_version": AREA_SCHEMA_VERSION,
        "circles": circles,
        "map_binding": binding,
    }

    assert binding_kind(binding) == "neighbourhood"
    assert (
        area_binding_status(area, boundary_moved_inward)
        is AreaBindingStatus.GEOMETRY_CHANGED
    )
