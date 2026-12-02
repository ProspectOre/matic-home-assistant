"""Segment correspondence, occupancy evidence and work limits for custom areas."""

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
from custom_components.matic_robot.area_binding_comparison import (
    _add_flow_edge,
    _local_segment_correspondence,
    _minimum_cost_maximum_flow,
    _occupancy_changes_are_explained,
    _segment_context,
    _wall_pair_explains_probe,
)
from custom_components.matic_robot.area_binding_formats import (
    valid_segments,
)
from custom_components.matic_robot.area_binding_geometry import (
    NeighbourhoodWorkExhausted,
    _smallest_rotation,
    neighbourhood_fingerprint,
    point_near_segment,
)
from custom_components.matic_robot.area_geometry import (
    GeometryTooComplex,
)
from custom_components.matic_robot.client.models import FloorPlan
from tests.area_binding_fixtures import (
    binding_kind,
    example_floor_plan,
    make_room,
    make_scoped_area,
)


@pytest.mark.parametrize(
    "points",
    [
        ((2, 0), (1, 0), (3, 0)),
        ((1, 0), (1, 0), (0, 0), (1, 0)),
        ((0, 1), (0, 0), (0, 1), (0, 0)),
    ],
)
def test_linear_smallest_rotation_matches_reference(
    points: tuple[tuple[int, int], ...],
) -> None:
    expected = min(points[index:] + points[:index] for index in range(len(points)))
    assert _smallest_rotation(points) == expected


def test_dense_floor_area_binding_fails_closed_at_work_budget() -> None:
    """Decoder-valid dense geometry must not exceed synchronous query work."""
    side_points = 2_000
    boundary = tuple(
        [(index / side_points * 10, 0.0) for index in range(side_points)]
        + [(10.0, index / side_points * 10) for index in range(side_points)]
        + [(10 - index / side_points * 10, 10.0) for index in range(side_points)]
        + [(0.0, 10 - index / side_points * 10) for index in range(side_points)]
    )
    floor_plan = FloorPlan(
        1,
        "dense-partition",
        b"dense-partition",
        (make_room("dense", "Dense", boundary),),
    )
    circles = [
        {
            "x": 5.0 + (index % 16) * 0.01,
            "y": 5.0 + (index // 16) * 0.01,
            "radius": 0.1,
        }
        for index in range(512)
    ]

    with pytest.raises(GeometryTooComplex, match="query budget exhausted"):
        binding_for_area(floor_plan, circles)


def test_area_binding_rejects_excess_local_segments() -> None:
    """Robot-controlled local walls cannot make persisted evidence unbounded."""
    floor_plan = FloorPlan(
        1,
        "duplicate-partition",
        b"duplicate-partition",
        tuple(
            make_room(str(index), "Duplicate", ((0.0, 0.0), (1.0, 0.0), (0.0, 1.0)))
            for index in range(2)
        ),
    )

    with (
        patch.object(abg, "MAX_STORED_LOCAL_SEGMENTS", 1),
        pytest.raises(ValueError, match="too many local floor-plan segments"),
    ):
        binding_for_area(floor_plan, [{"x": 0.2, "y": 0.2, "radius": 0.1}])


def test_dense_walls_binding_remains_reviewable_after_map_drift() -> None:
    zigzag = tuple(
        (5.4 - index / 750, 5.3 if index % 2 else 4.7) for index in range(601)
    )
    boundary = (
        (0.0, 0.0),
        (10.0, 0.0),
        (10.0, 10.0),
        (5.5, 10.0),
        *zigzag,
        (0.0, 10.0),
    )
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (make_room("dense", "Dense", boundary),),
    )
    circles = [{"x": 5.0, "y": 4.4, "radius": 0.1}]
    with patch.object(abcmp, "MAX_LOCAL_SEGMENT_MATCH_SEGMENTS", 4096):
        area = make_scoped_area(floor_plan, circles)

    assert len(area["map_binding"]["local"]["segments_mm"]) > 256
    changed_boundary = list(boundary)
    changed_boundary[304] = (changed_boundary[304][0], 4.9)
    changed = replace(
        floor_plan,
        rooms=(replace(floor_plan.rooms[0], boundary=tuple(changed_boundary)),),
    )

    def over_match_budget(*args, **kwargs):
        raise GeometryTooComplex("synthetic segment count exceeds matcher cap")

    with patch.object(
        abcmp,
        "_local_segment_correspondence",
        side_effect=over_match_budget,
    ):
        assert area_binding_status(area, changed) is AreaBindingStatus.GEOMETRY_CHANGED
    with patch.object(
        abcmp,
        "_local_segment_correspondence",
        side_effect=over_match_budget,
    ):
        assert area_binding_allows_review(area, changed)


def test_matcher_work_exhaustion_keeps_valid_drift_reviewable() -> None:
    floor_plan = example_floor_plan()
    circles = [{"x": 1.8, "y": 0.75, "radius": 0.1}]
    area = make_scoped_area(floor_plan, circles)
    changed = replace(
        floor_plan,
        rooms=(
            replace(
                floor_plan.rooms[0],
                boundary=((0.0, 0.0), (2.05, 0.0), (2.05, 1.5), (0.0, 1.5)),
            ),
            floor_plan.rooms[1],
        ),
    )

    def exhaust_match_work(*args, **kwargs):
        raise GeometryTooComplex("synthetic matcher work budget exhausted")

    with patch.object(
        abcmp,
        "_local_segment_correspondence",
        side_effect=exhaust_match_work,
    ):
        assert area_binding_status(area, changed) is AreaBindingStatus.GEOMETRY_CHANGED
    with patch.object(
        abcmp,
        "_local_segment_correspondence",
        side_effect=exhaust_match_work,
    ):
        assert area_binding_allows_review(area, changed)


def test_hash_fingerprint_work_exhaustion_keeps_valid_drift_reviewable() -> None:
    boundary = (
        (0.0, 0.0),
        (10.0, 0.0),
        (10.0, 10.0),
        (5.5, 10.0),
        *((5.4 - index / 750, 5.3 if index % 2 else 4.7) for index in range(601)),
        (0.0, 10.0),
    )
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (make_room("dense", "Dense", boundary),),
    )
    circles = [{"x": 5.0, "y": 4.4, "radius": 0.1}]
    area = make_scoped_area(floor_plan, circles)
    assert binding_kind(area["map_binding"]) == "neighbourhood"
    changed_boundary = (*boundary[:-1], (0.0, 10.1))
    changed = replace(
        floor_plan,
        rooms=(replace(floor_plan.rooms[0], boundary=changed_boundary),),
    )

    with patch.object(
        abg,
        "neighbourhood_fingerprint",
        side_effect=NeighbourhoodWorkExhausted(
            "synthetic fingerprint work exhausted after validation"
        ),
    ):
        assert area_binding_status(area, changed) is AreaBindingStatus.GEOMETRY_CHANGED
        assert area_binding_allows_review(area, changed)
        assert area_binding_status(area, floor_plan) is AreaBindingStatus.INVALID
    shared_geometry = abg.room_geometry_index(changed)
    shared_geometry._query_work_remaining = 0
    with (
        patch.object(
            abg,
            "neighbourhood_fingerprint",
            side_effect=NeighbourhoodWorkExhausted(
                "synthetic fingerprint work exhausted after validation"
            ),
        ),
        patch.object(abg, "room_geometry_index") as create_index,
    ):
        assert (
            area_binding_status(area, changed, room_geometry=shared_geometry)
            is AreaBindingStatus.GEOMETRY_CHANGED
        )
        assert shared_geometry._query_work_remaining == 0
        create_index.assert_not_called()
    invalid_area = {**area, "circles": [{"x": 500.0, "y": 500.0, "radius": 0.1}]}
    assert area_binding_status(invalid_area, changed) is AreaBindingStatus.INVALID


def test_hash_fingerprint_exhaustion_keeps_saved_center_tolerance() -> None:
    floor_plan = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (
            make_room(
                "near-edge",
                "Near Edge",
                ((0.0, 0.0), (2.0, 0.0), (2.0, 2.0), (0.0, 2.0)),
            ),
        ),
    )
    circles = [{"x": 1.995, "y": 1.0, "radius": 0.1}]
    with patch.object(abcmp, "MAX_LOCAL_SEGMENT_MATCH_SEGMENTS", 0):
        area = make_scoped_area(floor_plan, circles)
    assert binding_kind(area["map_binding"]) == "neighbourhood"
    changed = replace(
        floor_plan,
        rooms=(
            replace(
                floor_plan.rooms[0],
                boundary=((0.0, 0.0), (1.99, 0.0), (1.99, 2.0), (0.0, 2.0)),
            ),
        ),
    )

    def exhaust_after_validation(*args, center_tolerance, room_geometry):
        assert center_tolerance == abg.LOCAL_GEOMETRY_TOLERANCE_METERS
        abg._validate_area_circles(
            args[0],
            args[1],
            center_tolerance=center_tolerance,
            room_geometry=room_geometry,
        )
        raise NeighbourhoodWorkExhausted(
            "synthetic fingerprint work exhausted after validation"
        )

    with patch.object(
        abg,
        "neighbourhood_fingerprint",
        side_effect=exhaust_after_validation,
    ):
        assert area_binding_status(area, changed) is AreaBindingStatus.GEOMETRY_CHANGED


def test_hash_fingerprint_wraps_work_exhaustion_after_validation() -> None:
    floor_plan = example_floor_plan()
    circles = [{"x": 1.5, "y": 0.75, "radius": 0.1}]
    geometry = abg.room_geometry_index(floor_plan)
    validate = abg._validate_area_circles

    def validate_then_exhaust(*args, **kwargs):
        normalized = validate(*args, **kwargs)
        geometry._query_work_remaining = 0
        return normalized

    with (
        patch.object(
            abg,
            "_validate_area_circles",
            side_effect=validate_then_exhaust,
        ),
        pytest.raises(NeighbourhoodWorkExhausted),
    ):
        neighbourhood_fingerprint(floor_plan, circles, room_geometry=geometry)


def test_local_segment_correspondence_enforces_work_limits() -> None:
    """Dense compatible walls fail closed before building or scanning a graph."""
    segments = ((0, 0, 1000, 0), (0, 0, 1000, 0))
    shape = ((500, 0, 100),)

    with (
        patch.object(abcmp, "MAX_LOCAL_SEGMENT_MATCH_SEGMENTS", 1),
        pytest.raises(GeometryTooComplex),
    ):
        _local_segment_correspondence(segments, segments, shape)
    with (
        patch.object(abcmp, "MAX_LOCAL_SEGMENT_MATCH_WORK", 1),
        pytest.raises(GeometryTooComplex),
    ):
        _local_segment_correspondence(segments[:1], segments[:1], shape)


def test_local_segment_matching_caps_duplicate_index_reference_visits() -> None:
    context = (True, 0, 0, ((0, 0), (0, 0)))
    saved = ((0, 0, 100, 0),)
    current = ((0, 0, 100, 0),)

    with (
        patch.object(abcmp, "MAX_LOCAL_SEGMENT_MATCH_WORK", 25),
        patch.object(abcmp, "_segment_context", return_value=context),
        pytest.raises(GeometryTooComplex),
    ):
        _local_segment_correspondence(saved, current, ((50, 0, 1),))


def test_local_segment_matching_reference_budget_is_scan_wide() -> None:
    context = (True, 0, 0, ((0, 0), (1, 0)))
    saved = ((0, 0, 100, 0), (0, 0, 100, 0))
    current = ((0, 0, 100, 0),)

    with (
        patch.object(abcmp, "_segment_context", return_value=context),
        patch.object(abcmp, "MAX_LOCAL_SEGMENT_MATCH_WORK", 25),
        pytest.raises(GeometryTooComplex),
    ):
        _local_segment_correspondence(saved, current, ((50, 0, 1),))


def test_saved_local_segments_have_a_bounded_numeric_shape() -> None:
    assert valid_segments([[0, 0, 1, 1]] * 257)
    assert not valid_segments([[0, 0, 1, "bad"]])


def test_area_geometry_charges_fallback_neighborhood_intersection_checks() -> None:
    floor_plan = example_floor_plan()
    circles = [{"x": 0.5, "y": 0.5, "radius": 0.1}]
    geometry = abg.room_geometry_index(floor_plan)
    boundary_edge_count = sum(len(room.boundary) for room in floor_plan.rooms)

    with (
        patch.object(
            geometry, "charge_query_work", wraps=geometry.charge_query_work
        ) as charge_work,
        patch.object(abg, "_MAX_NEIGHBORHOOD_QUERY_CELLS", 0),
    ):
        abg.area_geometry_components(floor_plan, circles, room_geometry=geometry)

    assert charge_work.call_count >= (2 * boundary_edge_count) + 3


def test_area_geometry_charges_neighborhood_index_cell_visits() -> None:
    floor_plan = example_floor_plan()
    circles = [{"x": 0.5, "y": 0.5, "radius": 0.1}]
    indexed_geometry = abg.room_geometry_index(floor_plan)
    fallback_geometry = abg.room_geometry_index(floor_plan)

    with patch.object(abg, "_MAX_NEIGHBORHOOD_QUERY_CELLS", 4_096):
        abg.area_geometry_components(
            floor_plan, circles, room_geometry=indexed_geometry
        )
    with patch.object(abg, "_MAX_NEIGHBORHOOD_QUERY_CELLS", 0):
        abg.area_geometry_components(
            floor_plan, circles, room_geometry=fallback_geometry
        )

    assert (
        indexed_geometry._query_work_remaining < fallback_geometry._query_work_remaining
    )


def test_occupancy_explanation_rejects_malformed_evidence() -> None:
    assert not _occupancy_changes_are_explained(
        (),
        (0,),
        (),
        (),
        ((0, 0, 100),),
        ({"x": 0.0, "y": 0.0, "radius": 0.1},),
    )


def test_occupancy_explanation_skips_unchanged_neighborhoods() -> None:
    shape = ((0, 0, 100), (1000, 0, 100))
    segment = (650, -500, 650, 500)

    assert _occupancy_changes_are_explained(
        (0, 0),
        (0, 2),
        (segment,),
        (segment,),
        shape,
        (
            {"x": 0.0, "y": 0.0, "radius": 0.1},
            {"x": 1.0, "y": 0.0, "radius": 0.1},
        ),
    )


def test_point_near_degenerate_segment() -> None:
    assert point_near_segment((1.0, 1.0), (0, 0, 0, 0))


def test_wall_pair_probe_explanation_rejects_incompatible_and_degenerate() -> None:
    shape = ((0, 0, 100),)
    horizontal = (0, 0, 100, 0)
    vertical = (0, 0, 0, 100)
    degenerate = (0, 0, 0, 0)

    assert not _wall_pair_explains_probe(
        horizontal,
        _segment_context(horizontal, shape),
        horizontal,
        _segment_context(horizontal, shape),
        (1000.0, 1000.0),
        shape,
    )
    assert not _wall_pair_explains_probe(
        horizontal,
        _segment_context(horizontal, shape),
        vertical,
        _segment_context(vertical, shape),
        (0.0, 0.0),
        shape,
    )
    assert not _wall_pair_explains_probe(
        degenerate,
        _segment_context(degenerate, shape),
        (1, 1, 1, 1),
        _segment_context((1, 1, 1, 1), shape),
        (0.0, 0.0),
        shape,
    )


def test_wall_pair_probe_explanation_aligns_reversed_wall_directions() -> None:
    shape = ((0, 0, 100),)
    saved = (339, -1000, 341, 1000)
    current = (339, 1000, 341, -1000)

    assert not _wall_pair_explains_probe(
        saved,
        _segment_context(saved, shape),
        current,
        _segment_context(current, shape),
        (350.0, 0.0),
        shape,
    )


def test_local_segment_matching_finds_non_greedy_pairing() -> None:
    saved = ((0, 0, 100, 0), (0, 10, 100, 10))
    current = ((0, 1, 100, 1), (1, -10, 101, -10))

    assert _local_segment_correspondence(saved, current, ((50, 0, 0),)) is not None


def test_local_segment_correspondence_charges_candidate_generation() -> None:
    geometry = abg.room_geometry_index(example_floor_plan())
    geometry._query_work_remaining = 5
    context = (frozenset({0}), frozenset({0}), (), frozenset({(1, 1)}))

    with (
        patch.object(abcmp, "_segment_context", return_value=context),
        patch.object(abcmp, "_local_segment_contexts_match") as match,
        pytest.raises(GeometryTooComplex),
    ):
        _local_segment_correspondence(
            ((0, 0, 100, 0),),
            ((0, 0, 100, 0),),
            ((50, 0, 0),),
            room_geometry=geometry,
        )

    assert geometry._query_work_remaining == 0
    match.assert_not_called()


def test_segment_context_stops_before_materializing_excessive_cells() -> None:
    remaining = 8

    def charge(work: int = 1) -> None:
        nonlocal remaining
        if work > remaining:
            remaining = 0
            raise GeometryTooComplex("local segment matching work budget exhausted")
        remaining -= work

    with pytest.raises(GeometryTooComplex):
        abcmp._segment_context(
            (0, 0, 10_000_000, 0), ((5_000_000, 0, 5_000_000),), charge_work=charge
        )

    assert remaining == 0


def test_local_segment_correspondence_caps_segment_count() -> None:
    segments = tuple((index, 0, index + 1, 0) for index in range(4_097))

    with pytest.raises(GeometryTooComplex):
        _local_segment_correspondence(segments, (), ((0, 0, 0),))


def test_local_segment_correspondence_caps_compatible_pairs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(abcmp, "MAX_LOCAL_SEGMENT_MATCH_SEGMENTS", 20_000)
    segments = tuple((index * 1_000, 0, index * 1_000, 1) for index in range(16_385))

    with pytest.raises(GeometryTooComplex):
        _local_segment_correspondence(segments, segments, ((0, 0, 20_000_000),))


def test_local_segment_correspondence_caps_fallback_work(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(abcmp, "MAX_LOCAL_SEGMENT_MATCH_WORK", 2)

    with pytest.raises(GeometryTooComplex):
        _local_segment_correspondence(
            ((0, 0, 100, 0),), ((0, 0, 100, 0),), ((50, 0, 0),)
        )


def test_minimum_cost_flow_rejects_nonnegative_path() -> None:
    graph: list[list[list[int]]] = [[], []]
    _add_flow_edge(graph, 0, 1, 0)

    work: list[int] = []
    _minimum_cost_maximum_flow(graph, 0, 1, charge_work=work.append)
    assert sum(work) > 0
    assert graph[0][0][2] == 1


def test_matching_reconsiders_a_queued_target_when_a_cheaper_path_reaches_it() -> None:
    graph: list[list[list[int]]] = [[], [], [], []]
    _add_flow_edge(graph, 0, 1, 0)
    _add_flow_edge(graph, 0, 2, -1)
    _add_flow_edge(graph, 1, 2, -2)
    _add_flow_edge(graph, 2, 3, -1)
    work: list[int] = []
    _minimum_cost_maximum_flow(graph, 0, 3, charge_work=work.append)
    assert graph[0][0][2] == 0
    assert graph[0][1][2] == 1


def test_area_binding_fails_closed_when_segment_matching_exhausts_budget() -> None:
    floor_plan = example_floor_plan()
    circles = [{"x": 1.5, "y": 0.75, "radius": 0.2}]
    area = make_scoped_area(floor_plan, circles)

    local = area["map_binding"]["local"]
    local["occupancy"] = [0] * len(local["occupancy"])

    with patch.object(
        abcmp,
        "_local_segment_correspondence",
        side_effect=GeometryTooComplex("test budget exhausted"),
    ):
        assert area_binding_status(area, floor_plan) is AreaBindingStatus.INVALID


def test_changed_map_remains_reviewable_when_segment_matching_exhausts_budget() -> None:
    floor_plan = example_floor_plan()
    circles = [{"x": 1.5, "y": 0.75, "radius": 0.2}]
    area = make_scoped_area(floor_plan, circles)
    changed = replace(
        floor_plan,
        rooms=(
            floor_plan.rooms[0],
            replace(
                floor_plan.rooms[1],
                boundary=tuple((x + 2.0, y) for x, y in floor_plan.rooms[1].boundary),
            ),
        ),
    )

    local = area["map_binding"]["local"]
    local["occupancy"] = [0] * len(local["occupancy"])

    with patch.object(
        abcmp,
        "_local_segment_correspondence",
        side_effect=GeometryTooComplex("test budget exhausted"),
    ):
        assert area_binding_status(area, changed) is AreaBindingStatus.GEOMETRY_CHANGED


def test_local_segment_matching_restricts_spatial_candidates() -> None:
    shape = tuple((index * 1000, 0, 0) for index in range(128))
    segments = tuple(
        (center_x - 100, 0, center_x + 100, 0) for center_x, _center_y, _radius in shape
    )

    with patch.object(
        abcmp,
        "_local_segment_contexts_match",
        wraps=abcmp._local_segment_contexts_match,
    ) as matches:
        assert _local_segment_correspondence(segments, segments, shape) is not None

    assert matches.call_count == len(segments)


def test_local_segment_matching_indexes_overlapping_neighborhoods() -> None:
    shape = ((0, 0, 2500),) * 64
    segments = tuple(
        (center_x, -100, center_x, 100) for center_x in range(-2520, 2521, 80)
    )

    with patch.object(
        abcmp,
        "_local_segment_contexts_match",
        wraps=abcmp._local_segment_contexts_match,
    ) as matches:
        assert _local_segment_correspondence(segments, segments, shape) is not None

    assert matches.call_count < len(segments) ** 2 // 8


def test_occupancy_explanation_caps_overlapping_neighborhood_work() -> None:
    shape = ((0, 0, 2500),) * 512
    circles = ({"x": 0.0, "y": 0.0, "radius": 2.5},) * len(shape)
    saved = tuple((center, -2500, center, 2500) for center in range(-2550, 2551, 20))
    current = tuple((-2500, center, 2500, center) for center in range(-2550, 2551, 20))

    with patch.object(
        abcmp,
        "_wall_pair_explains_probe",
        wraps=abcmp._wall_pair_explains_probe,
    ) as explains:
        with pytest.raises(GeometryTooComplex):
            _occupancy_changes_are_explained(
                (0,) * len(shape),
                (1, *(0 for _ in shape[1:])),
                saved,
                current,
                shape,
                circles,
            )

    assert explains.call_count < len(saved) * len(current) // 8


def test_occupancy_explanation_indexes_correspondence_by_probe() -> None:
    shape = tuple((index * 1000, 0, 100) for index in range(512))
    circles = tuple(
        {"x": center_x / 1000, "y": 0.0, "radius": 0.1}
        for center_x, _center_y, _radius in shape
    )
    saved = tuple(
        (center_x, -350, center_x, 350) for center_x, _center_y, _radius in shape
    )
    current = tuple(
        (center_x + 1, -350, center_x + 1, 350)
        for center_x, _center_y, _radius in shape
    )
    matches = tuple((index, index) for index in range(len(shape)))

    with patch.object(
        abcmp,
        "_wall_pair_explains_probe",
        wraps=abcmp._wall_pair_explains_probe,
    ) as explains:
        assert _occupancy_changes_are_explained(
            (0,) * len(shape),
            (1,) * len(shape),
            saved,
            current,
            shape,
            circles,
            matches,
        )

    assert explains.call_count <= len(shape) * 3


def test_occupancy_explanation_uses_one_to_one_wall_correspondence() -> None:
    shape = ((0, 0, 100),)
    circles = ({"x": 0.0, "y": 0.0, "radius": 0.1},)
    segments = ((345, -100, 345, 100), (355, -100, 355, 100))

    assert _local_segment_correspondence(segments, segments, shape) == ((0, 0),)
    assert not _occupancy_changes_are_explained(
        (0,),
        (4,),
        segments,
        segments,
        shape,
        circles,
    )


def test_occupancy_explanation_rejects_incomplete_segment_correspondence() -> None:
    shape = ((0, 0, 100),)
    circles = ({"x": 0.0, "y": 0.0, "radius": 0.1},)
    segments = ((345, -100, 345, 100),)

    with patch.object(abcmp, "_local_segment_correspondence", return_value=None):
        assert not _occupancy_changes_are_explained(
            (0,), (4,), segments, segments, shape, circles
        )


@pytest.mark.parametrize(
    ("saved", "current", "shape", "expected"),
    [
        (
            (0, 0, 100, 0),
            (0, 1, 100, 1),
            ((1000, 1000, 0), (50, 0, 0)),
            True,
        ),
        ((0, 0, 100, 0), (1000, 0, 1100, 0), ((50, 0, 0),), False),
        ((0, 0, 100, 0), (0, 1, 100, 1), ((1000, 1000, 0),), False),
        ((0, 0, 0, 0), (1, 1, 1, 1), ((0, 0, 0),), True),
        (
            (-997, -88, 996, 87),
            (-998, -78, 995, 97),
            ((0, 0, 2000),),
            True,
        ),
        ((-1, 0, 100, 0), (10, 0, 111, 0), ((50, 0, 0),), True),
    ],
)
def test_local_segment_geometry_matching_edge_cases(
    saved: tuple[int, int, int, int],
    current: tuple[int, int, int, int],
    shape: tuple[tuple[int, int, int], ...],
    expected: bool,
) -> None:
    assert (
        abcmp._local_segment_contexts_match(
            saved,
            _segment_context(saved, shape),
            current,
            _segment_context(current, shape),
            shape,
        )
        is expected
    )
