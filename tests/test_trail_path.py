"""Tests for where a recorded robot trail breaks and what simplification keeps."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from homeassistant.core import HomeAssistant

from custom_components.matic_robot.run_trails import MAX_SAVED_TRAIL_POINTS, RunTrails
from custom_components.matic_robot.trail_path import (
    leaves_line,
    thin_segments_with_headings,
)

MAP = "a" * 64
T0 = 1_800_000_000
# The browser's trail recorder (trail-path.ts) is held to the same cases.
FIXTURE = json.loads(
    (Path(__file__).parent / "fixtures" / "trail_path_v1.json").read_text()
)


def _tuples(segments: list[list[list[float]]]) -> list[list[tuple]]:
    return [[tuple(point) for point in segment] for segment in segments]


def _observe(
    trails: RunTrails,
    x: float,
    y: float,
    at: float | None = None,
    heading: float | None = None,
) -> None:
    trails.observe(
        run_id="run-1",
        native_active=True,
        map_key=MAP,
        point=(x, y),
        observed_at=at,
        heading=heading,
    )


def _finish(trails: RunTrails) -> list[list[tuple]]:
    trails.observe(run_id=None, native_active=False, map_key=MAP, point=None)
    return trails.segments(trails.references(MAP, run_id="run-1")[0]["id"], MAP)


async def test_the_trail_breaks_where_the_robot_was_unseen_or_jumped(
    hass: HomeAssistant,
) -> None:
    trails = RunTrails(hass, "entry")
    for x, at in ((0.0, 0), (0.2, 1), (0.4, 2), (0.45, 9), (0.6, 12)):
        # A pose too close to keep still shows the robot was seen at 9 s.
        _observe(trails, x, 0, T0 + at)
    _observe(trails, 0.8, 0, T0 + 40)  # Unseen for 28 s.
    _observe(trails, 2.0, 0, T0 + 41)  # A 1.2 m jump within a second.
    expected = [
        [(0.0, 0, T0), (0.2, 0, T0 + 1), (0.4, 0, T0 + 2), (0.6, 0, T0 + 12)],
        [(0.8, 0, T0 + 40)],
        [(2.0, 0, T0 + 41)],
    ]
    assert trails.live(MAP) == expected
    assert _finish(trails) == expected


async def test_saving_a_retraced_pass_keeps_both_of_its_ends(
    hass: HomeAssistant,
) -> None:
    trails = RunTrails(hass, "entry")
    # Out 60 m, back past the start to -30 m, then home: 901 points in a line.
    path = [index * 0.2 for index in range(301)]
    path += [60 - index * 0.2 for index in range(1, 451)]
    path += [-30 + index * 0.2 for index in range(1, 151)]
    for x in path:
        _observe(trails, x, 0)
    (saved,) = _finish(trails)
    assert len(saved) <= MAX_SAVED_TRAIL_POINTS
    assert [saved[0], saved[-1]] == [(0.0, 0), (0.0, 0)]
    assert (60.0, 0) in saved
    assert (-30.0, 0) in saved


async def test_saving_parallel_lanes_keeps_every_turn(hass: HomeAssistant) -> None:
    trails = RunTrails(hass, "entry")
    turns = []
    for row in range(20):
        lane = [(column * 0.2, row * 0.3) for column in range(60)]
        lane = lane if row % 2 == 0 else lane[::-1]
        for x, y in lane:
            _observe(trails, x, y)
        turns += [(round(x, 2), round(y, 2)) for x, y in (lane[0], lane[-1])]
    (saved,) = _finish(trails)
    assert len(saved) == MAX_SAVED_TRAIL_POINTS
    assert [turn for turn in turns if turn not in saved] == []


async def test_turning_headings_keep_tight_curve_samples(hass: HomeAssistant) -> None:
    trails = RunTrails(hass, "entry")
    # Straight samples at 3 cm spacing thin to 6 cm. As the heading changes
    # by 20 degrees, the recorder keeps the next pose at the 2 cm turn step.
    _observe(trails, 0.00, 0.00, T0, 0.0)
    _observe(trails, 0.03, 0.00, T0 + 1, 0.0)
    _observe(trails, 0.06, 0.00, T0 + 2, 0.0)
    _observe(trails, 0.08, 0.00, T0 + 3, 0.0)
    _observe(trails, 0.10, 0.01, T0 + 4, 0.35)

    assert trails.live(MAP) == [
        [(0.0, 0.0, T0), (0.06, 0.0, T0 + 2), (0.1, 0.01, T0 + 4)]
    ]
    trail_id = trails.references(MAP, run_id="run-1")[0]["id"]
    assert trail_id is not None
    assert trails.headings(trail_id, MAP) == [[0.0, 0.0, 0.35]]


async def test_turn_threshold_accumulates_from_last_kept_heading(
    hass: HomeAssistant,
) -> None:
    trails = RunTrails(hass, "entry")
    _observe(trails, 0.00, 0.00, T0, 0.0)
    _observe(trails, 0.03, 0.00, T0 + 1, 0.17)
    _observe(trails, 0.06, 0.00, T0 + 2, 0.35)
    _observe(trails, 0.09, 0.00, T0 + 3, 0.52)

    assert trails.live(MAP) == [[(0.0, 0.0, T0), (0.06, 0.0, T0 + 2)]]


async def test_saved_thinning_preserves_a_short_backing_edge(
    hass: HomeAssistant,
) -> None:
    trails = RunTrails(hass, "entry")
    for index in range(MAX_SAVED_TRAIL_POINTS + 20):
        heading = 3.141592653589793 if index in (301, 302) else 0.0
        _observe(trails, index * 0.08, 0, T0 + index, heading)

    (saved,) = _finish(trails)
    assert len(saved) == MAX_SAVED_TRAIL_POINTS
    saved_xy = [point[:2] for point in saved]
    assert (24.08, 0) in saved_xy
    assert (24.16, 0) in saved_xy


@pytest.mark.parametrize("case", FIXTURE["record"], ids=lambda case: case["name"])
async def test_recording_matches_the_shared_cases(hass: HomeAssistant, case) -> None:
    trails = RunTrails(hass, "entry")
    for x, y, at in case["poses"]:
        _observe(trails, x, y, at)
    assert trails.live(MAP) == _tuples(case["segments"])


@pytest.mark.parametrize("case", FIXTURE["thin"], ids=lambda case: case["name"])
def test_thinning_matches_the_shared_cases(case) -> None:
    segments = _tuples(case["segments"])
    kept, _ = thin_segments_with_headings(
        segments, [[None] * len(segment) for segment in segments], case["limit"]
    )
    assert kept == _tuples(case["kept"])


def test_thinning_drops_a_malformed_heading_sidecar_without_losing_points() -> None:
    segments = [[(0.0, 0.0), (0.1, 0.0), (0.2, 0.0)]]

    kept, headings = thin_segments_with_headings(segments, [[0.5]], 3)

    assert kept == segments
    assert headings == [[None, None, None]]


def test_a_step_is_measured_against_the_last_kept_step() -> None:
    east = ((0.0, 0.0), (0.1, 0.0))

    assert leaves_line(*east, (0.07, 0.0)), "three centimetres back"
    assert leaves_line(*east, (0.12, -0.03)), "three centimetres aside"
    assert not leaves_line(*east, (0.13, 0.01)), "ahead, a centimetre off the line"
    # A restored trail can repeat a point; with no step to measure against,
    # distance alone decides.
    assert not leaves_line((0.1, 0.0), (0.1, 0.0), (0.07, 0.0))
