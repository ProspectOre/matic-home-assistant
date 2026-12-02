"""Validity and review decisions for saved custom-area bindings."""

from __future__ import annotations

from dataclasses import replace

import pytest

import custom_components.matic_robot.area_binding_comparison as abcmp
from custom_components.matic_robot.area_binding import (
    AreaBindingStatus,
    area_binding_allows_review,
    area_binding_status,
    binding_for_area,
)
from custom_components.matic_robot.area_binding_formats import (
    AREA_SCHEMA_VERSION,
    MAP_BINDING_VERSION,
)
from custom_components.matic_robot.area_binding_geometry import (
    floor_plan_geometry_fingerprint,
    translation_invariant_geometry_fingerprint,
)
from custom_components.matic_robot.client.models import FloorPlan
from tests import legacy_bindings
from tests.area_binding_fixtures import (
    binding_kind,
    example_floor_plan,
    make_area,
    make_room,
    make_scoped_area,
    refined_partition,
)


@pytest.mark.parametrize("partition_changed", [False, True])
def test_walls_binding_accepts_exactly_anchored_remote_refinement(
    partition_changed: bool,
) -> None:
    floor_plan = example_floor_plan()
    circles = [{"x": 0.5, "y": 0.5, "radius": 0.2}]
    area = make_scoped_area(floor_plan, circles)
    assert binding_kind(area["map_binding"]) == "walls"

    assert (
        area_binding_status(
            area,
            refined_partition(floor_plan, partition_changed=partition_changed),
        )
        is AreaBindingStatus.CURRENT
    )


@pytest.mark.parametrize("partition_changed", [False, True])
def test_walls_binding_rejects_new_overlapping_room(partition_changed: bool) -> None:
    floor_plan = example_floor_plan()
    circles = [{"x": 0.5, "y": 0.5, "radius": 0.2}]
    area = make_scoped_area(floor_plan, circles)
    changed = refined_partition(floor_plan, partition_changed=partition_changed)
    overlap = make_room(
        "overlap",
        "Overlap",
        ((-10.0, -10.0), (11.0, -10.0), (11.0, 11.0), (-10.0, 11.0)),
    )
    changed = replace(changed, rooms=(*changed.rooms, overlap))

    assert area_binding_status(area, changed) is AreaBindingStatus.GEOMETRY_CHANGED


@pytest.mark.parametrize("partition_changed", [False, True])
@pytest.mark.parametrize("drift", ["global_shift", "local_move", "rekey"])
def test_walls_binding_rejects_frame_or_identity_drift(
    partition_changed: bool, drift: str
) -> None:
    floor_plan = example_floor_plan()
    circles = [{"x": 0.5, "y": 0.5, "radius": 0.2}]
    area = make_scoped_area(floor_plan, circles)
    if drift == "global_shift":
        rooms = tuple(
            replace(
                room,
                boundary=tuple((x + 1.0, y + 1.0) for x, y in room.boundary),
            )
            for room in floor_plan.rooms
        )
    elif drift == "local_move":
        moved = replace(
            floor_plan.rooms[0],
            boundary=tuple((x + 0.2, y) for x, y in floor_plan.rooms[0].boundary),
        )
        rooms = (moved, floor_plan.rooms[1])
    else:
        rekeyed = replace(
            floor_plan.rooms[0],
            id="renamed-kitchen",
            protocol_id="protocol-renamed-kitchen",
            id_wire=b"renamed-kitchen",
        )
        rooms = (rekeyed, floor_plan.rooms[1])
    changed = replace(
        refined_partition(floor_plan, partition_changed=partition_changed),
        rooms=(*rooms, refined_partition(floor_plan).rooms[-1]),
    )

    assert area_binding_status(area, changed) in {
        AreaBindingStatus.GEOMETRY_CHANGED,
        AreaBindingStatus.INVALID,
    }


@pytest.mark.parametrize("kind", ["v4", "frameless"])
def test_frameless_bindings_fail_closed_on_partition_and_geometry_churn(
    kind: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    floor_plan = example_floor_plan()
    circles = [{"x": 0.5, "y": 0.5, "radius": 0.2}]
    monkeypatch.setattr(abcmp, "MAX_LOCAL_SEGMENT_MATCH_SEGMENTS", -1)
    if kind == "v4":
        binding = legacy_bindings.v4(floor_plan, circles)
    else:
        binding = binding_for_area(floor_plan, circles)
        del binding["frame"]
    area = {
        "schema_version": AREA_SCHEMA_VERSION,
        "circles": circles,
        "map_binding": binding,
    }

    assert (
        area_binding_status(area, refined_partition(floor_plan))
        is AreaBindingStatus.PARTITION_CHANGED
    )


@pytest.mark.parametrize("partition_changed", [False, True])
def test_bounded_binding_accepts_exactly_anchored_remote_refinement(
    monkeypatch: pytest.MonkeyPatch, partition_changed: bool
) -> None:
    edge = tuple(
        [(index / 200 * 20, 0.0) for index in range(201)]
        + [(20.0, index / 100 * 2) for index in range(101)]
        + [(20 - index / 200 * 20, 2.0) for index in range(201)]
        + [(0.0, 2 - index / 100 * 2) for index in range(101)]
    )
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (make_room("main", "Main", edge),),
    )
    circles = [
        {"x": 1.0, "y": 0.3, "radius": 0.2},
        {"x": 19.0, "y": 0.3, "radius": 0.2},
    ]
    monkeypatch.setattr(abcmp, "MAX_LOCAL_SEGMENT_MATCH_SEGMENTS", 1)
    area = make_scoped_area(floor_plan, circles)
    assert binding_kind(area["map_binding"]) == "neighbourhood"

    assert (
        area_binding_status(
            area,
            refined_partition(floor_plan, partition_changed=partition_changed),
        )
        is AreaBindingStatus.CURRENT
    )


def test_v3_binding_rejects_tampered_tolerance_evidence() -> None:
    floor_plan = example_floor_plan()
    circles = [{"x": 0.1, "y": 0.5, "radius": 0.05}]
    area = make_scoped_area(floor_plan, circles)
    binding = legacy_bindings.v3(floor_plan, circles)
    assert binding["local_segments_mm"]
    binding["local_segments_mm"][0][0] += 1

    assert (
        area_binding_status({**area, "map_binding": binding}, floor_plan)
        is AreaBindingStatus.INVALID
    )


def test_scoped_binding_rejects_self_consistent_wrong_local_evidence() -> None:
    floor_plan = example_floor_plan()
    circles = [{"x": 0.1, "y": 0.5, "radius": 0.05}]
    changed_floor = replace(
        floor_plan,
        rooms=(
            replace(
                floor_plan.rooms[0],
                boundary=((0.05, 0.0), *floor_plan.rooms[0].boundary[1:]),
            ),
            floor_plan.rooms[1],
        ),
    )
    wrong_binding = binding_for_area(changed_floor, circles)
    wrong_binding["geometry_sha256"] = floor_plan_geometry_fingerprint(floor_plan)

    assert (
        area_binding_status(
            {
                "schema_version": AREA_SCHEMA_VERSION,
                "circles": circles,
                "map_binding": wrong_binding,
            },
            floor_plan,
        )
        is AreaBindingStatus.INVALID
    )


def test_scoped_binding_blocks_a_new_local_boundary() -> None:
    floor_plan = example_floor_plan()
    circles = [{"x": 0.5, "y": 0.5, "radius": 0.1}]
    area = make_scoped_area(floor_plan, circles)
    added_boundary = replace(
        floor_plan,
        rooms=(
            *floor_plan.rooms,
            make_room(
                "overlap",
                "Overlap",
                ((0.4, 0.4), (0.6, 0.4), (0.6, 0.6), (0.4, 0.6)),
            ),
        ),
    )

    assert (
        area_binding_status(area, added_boundary) is AreaBindingStatus.GEOMETRY_CHANGED
    )


def test_scoped_binding_blocks_nearby_geometry_and_circle_changes() -> None:
    floor_plan = example_floor_plan()
    circles = [{"x": 0.1, "y": 0.5, "radius": 0.05}]
    area = make_scoped_area(floor_plan, circles)
    kitchen, study = floor_plan.rooms
    nearby_change = replace(
        floor_plan,
        rooms=(
            replace(
                kitchen,
                boundary=((0.05, 0.0), *kitchen.boundary[1:]),
            ),
            study,
        ),
    )

    assert (
        area_binding_status(area, nearby_change) is AreaBindingStatus.GEOMETRY_CHANGED
    )
    changed_circles = {**area, "circles": [{"x": 0.2, "y": 0.5, "radius": 0.05}]}
    assert area_binding_status(changed_circles, floor_plan) is AreaBindingStatus.INVALID
    missing_circles = {key: value for key, value in area.items() if key != "circles"}
    assert area_binding_status(missing_circles, floor_plan) is AreaBindingStatus.INVALID


def test_stale_same_map_area_can_be_reviewed_without_blind_rebinding() -> None:
    floor_plan = example_floor_plan()
    circles = [{"x": 0.5, "y": 0.5, "radius": 0.1}]
    area = {**make_area(floor_plan), "circles": circles}
    changed = replace(
        floor_plan,
        rooms=(
            replace(
                floor_plan.rooms[0],
                boundary=((0.01, 0.0), *floor_plan.rooms[0].boundary[1:]),
            ),
            floor_plan.rooms[1],
        ),
    )

    assert area_binding_allows_review(area, changed) is True
    assert (
        area_binding_allows_review(
            area, replace(changed, mission_id=changed.mission_id + 1)
        )
        is False
    )
    assert (
        area_binding_allows_review(
            {**area, "circles": [{"x": 20.0, "y": 20.0, "radius": 0.1}]},
            changed,
        )
        is False
    )


@pytest.mark.parametrize(
    ("area", "floor_plan", "expected"),
    [
        ({}, example_floor_plan(), AreaBindingStatus.LEGACY),
        ({"schema_version": 0}, example_floor_plan(), AreaBindingStatus.LEGACY),
        ({"schema_version": False}, example_floor_plan(), AreaBindingStatus.INVALID),
        ({"schema_version": True}, example_floor_plan(), AreaBindingStatus.INVALID),
        ({"schema_version": 2}, example_floor_plan(), AreaBindingStatus.INVALID),
        (
            {"schema_version": AREA_SCHEMA_VERSION},
            example_floor_plan(),
            AreaBindingStatus.INVALID,
        ),
        (
            {
                "schema_version": AREA_SCHEMA_VERSION,
                "map_binding": {**make_area()["map_binding"], "unexpected": "field"},
            },
            example_floor_plan(),
            AreaBindingStatus.INVALID,
        ),
        (
            make_area(),
            replace(example_floor_plan(), mission_id=43),
            AreaBindingStatus.MISSION_CHANGED,
        ),
        (
            make_area(),
            replace(example_floor_plan(), partition_protocol_id="new-partition"),
            AreaBindingStatus.CURRENT,
        ),
        (
            make_area(),
            replace(
                example_floor_plan(),
                rooms=(
                    replace(
                        example_floor_plan().rooms[0],
                        boundary=(
                            (0.01, 0.0),
                            *example_floor_plan().rooms[0].boundary[1:],
                        ),
                    ),
                    example_floor_plan().rooms[1],
                ),
            ),
            AreaBindingStatus.GEOMETRY_CHANGED,
        ),
        (
            make_area(),
            replace(example_floor_plan(), rooms=()),
            AreaBindingStatus.INVALID,
        ),
        (make_area(), example_floor_plan(), AreaBindingStatus.CURRENT),
    ],
)
def test_area_binding_status_is_conservative(
    area: dict[str, object],
    floor_plan: FloorPlan,
    expected: AreaBindingStatus,
) -> None:
    assert area_binding_status(area, floor_plan) is expected


def test_binding_status_rejects_malformed_values() -> None:
    floor_plan = example_floor_plan()
    binding = make_area()["map_binding"]
    for key, value in (
        ("geometry_sha256", binding["geometry_sha256"].upper()),
        ("version", True),
        ("version", MAP_BINDING_VERSION + 1),
        ("mission_id", True),
        ("mission_id", -1),
        ("partition_id", ""),
        ("geometry_sha256", "not-a-digest"),
    ):
        malformed = make_area()
        malformed["map_binding"] = {**binding, key: value}
        assert area_binding_status(malformed, floor_plan) is AreaBindingStatus.INVALID


def test_scoped_binding_rejects_translated_two_room_map_with_invariant_fingerprint():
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
    circles = [{"x": 5.0, "y": 5.0, "radius": 0.2}]
    area = make_scoped_area(floor_plan, circles)
    translated = replace(
        floor_plan,
        rooms=tuple(
            replace(room, boundary=tuple((x + 1.0, y + 2.0) for x, y in room.boundary))
            for room in floor_plan.rooms
        ),
    )
    assert area_binding_status(area, translated) is AreaBindingStatus.GEOMETRY_CHANGED


def test_translation_invariant_fingerprint_rejects_empty_floor_plan() -> None:
    floor_plan = FloorPlan(42, "synthetic-partition", b"synthetic-partition", ())
    with pytest.raises(ValueError, match="no room geometry"):
        translation_invariant_geometry_fingerprint(floor_plan)


def test_scoped_binding_rejects_unknown_binding_field() -> None:
    area = make_scoped_area()
    binding = dict(area["map_binding"])
    binding["unexpected"] = True
    area["map_binding"] = binding
    assert area_binding_status(area, example_floor_plan()) is AreaBindingStatus.INVALID
