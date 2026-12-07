"""Regression tests for matching native run history to the live trail."""

from __future__ import annotations

from datetime import UTC, datetime
from unittest.mock import patch

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util

from custom_components.matic_robot import run_trails
from custom_components.matic_robot.run_trails import LIVE_TRAIL_ID, RunTrails

MAP = "synthetic-map-frame"
START = "2026-10-29T16:00:00+00:00"
END = "2026-10-29T16:00:04.8+00:00"


def _run_times() -> tuple[float, float]:
    start = dt_util.as_timestamp(dt_util.parse_datetime(START))
    end = dt_util.as_timestamp(dt_util.parse_datetime(END))
    return start, end


async def _live_trail(hass: HomeAssistant, entry: str) -> tuple[RunTrails, float]:
    trails = RunTrails(hass, entry)
    start, end = _run_times()
    with patch.object(
        run_trails.dt_util,
        "utcnow",
        return_value=datetime(2026, 10, 29, 16, 0, 0, 200_000, tzinfo=UTC),
    ):
        trails.observe(
            run_id=None,
            native_active=True,
            map_key=MAP,
            point=(0, 0),
            observed_at=start + 0.2,
        )
    trails.observe(
        run_id=None,
        native_active=True,
        map_key=MAP,
        point=(0.5, 0),
        observed_at=end - 0.6,
    )
    return trails, end


async def test_late_stationary_pose_does_not_keep_finished_trail_live(
    hass: HomeAssistant,
) -> None:
    trails, end = await _live_trail(hass, "native-late-idle")
    trails.observe(
        run_id=None,
        native_active=True,
        map_key=MAP,
        point=(0.5, 0),
        observed_at=end + 0.1,
    )
    live = trails._data()["live"]
    assert live["seen"] > end
    assert live["last_point_seen"] < end

    trails.finish_native(START, END)

    assert trails.live(MAP) is None
    (reference,) = trails.references(MAP, window=(START, END))
    assert reference["id"] != LIVE_TRAIL_ID
    assert trails.segments(reference["id"], MAP) == [
        [(0, 0, 1793289600), (0.5, 0, 1793289604)]
    ]


async def test_retained_pose_after_run_end_stays_unmatched(hass: HomeAssistant) -> None:
    trails, end = await _live_trail(hass, "native-post-end-pose")
    trails.observe(
        run_id=None,
        native_active=True,
        map_key=MAP,
        point=(0.8, 0),
        observed_at=end + 0.1,
    )

    trails.finish_native(START, END)

    assert trails.live(MAP)
    assert not trails.references(MAP, window=(START, END))


@pytest.mark.parametrize("omit_seen", [False, True])
async def test_legacy_checkpoint_uses_conservative_rounded_pose_bound(
    hass: HomeAssistant, hass_storage, omit_seen: bool
) -> None:
    trails, end = await _live_trail(hass, "legacy-pose-bound")
    trails.observe(
        run_id=None,
        native_active=True,
        map_key=MAP,
        point=(0.5, 0),
        observed_at=end + 0.1,
    )
    live = trails._data()["live"]
    live.pop("last_point_seen")
    if omit_seen:
        live.pop("seen")
    hass_storage["matic_robot.run_trails.legacy-pose-bound"] = {
        "version": 1,
        "minor_version": 2,
        "key": "matic_robot.run_trails.legacy-pose-bound",
        "data": {"trails": [], "live": live},
    }
    restored = RunTrails(hass, "legacy-pose-bound")
    await restored.async_load()

    assert restored._data()["live"]["last_point_seen"] == end - 0.3
    uncertain_end = "2026-10-29T16:00:04.4+00:00"
    restored.finish_native(START, uncertain_end)
    assert restored.live(MAP)

    safe_end = "2026-10-29T16:00:04.6+00:00"
    restored.finish_native(START, safe_end)
    assert restored.live(MAP) is None
