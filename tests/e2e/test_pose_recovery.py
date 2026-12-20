"""Verify bounded pose readback over the pinned and authenticated simulator."""

import asyncio
from datetime import UTC, datetime, timedelta

import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.matic_robot import pose_recovery

from .hermes_sim import SimulatedRobot
from .plan_run import VACUUM, state_becomes
from .sim_mission import (
    SimFloor,
    bytes_field,
    fixed32_float,
    fixed32_int,
    varint_field,
)


class QuietRobot(SimulatedRobot):
    def replace_pose_snapshot(self, entries: list[tuple[bytes, bytes]]) -> None:
        # Replace the served snapshot without incrementing the push version.
        self._collections["latest_pose"] = entries


@pytest.fixture
def robot(floor: SimFloor) -> QuietRobot:
    robot = QuietRobot()
    robot.set_floor(floor)
    return robot


@pytest.fixture
def fast_pose_probe(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(pose_recovery, "_PROBE_INTERVAL", timedelta(seconds=0.05))
    monkeypatch.setattr(pose_recovery, "_RECENT_SECONDS", 0.2)


async def test_active_pose_snapshot_recovers_silent_push(
    fast_pose_probe: None, loaded_entry: MockConfigEntry, robot: QuietRobot
) -> None:
    session = loaded_entry.runtime_data.session
    floor = session.floor.value
    assert floor is not None
    robot.start_cleaning("Kitchen")
    await state_becomes(session.hass, VACUUM, "cleaning")
    changed = asyncio.Event()
    unsubscribe = session.poses.subscribe(changed.set)
    try:
        if session.pose_on(floor) is None:
            await asyncio.wait_for(changed.wait(), 5)
    finally:
        unsubscribe()
    before = session.pose_on(floor)
    assert before is not None

    now = datetime.now(UTC)
    stamp = varint_field(1, int(now.timestamp())) + varint_field(
        2, now.microsecond * 1000
    )
    position = b"".join(fixed32_float(1, component) for component in (1.25, 2.5, 0.0))
    payload = bytes_field(2, bytes_field(1, position)) + bytes_field(
        5, bytes_field(1, stamp)
    )
    prior_stamp = varint_field(1, int(now.timestamp()) - 1)
    prior = bytes_field(2, bytes_field(1, position)) + bytes_field(
        5, bytes_field(1, prior_stamp)
    )
    reads_before = robot.reads["latest_pose"]
    # The tracked collection must advance past older and other-mission entries.
    robot.replace_pose_snapshot(
        [
            (b"x", b"malformed"),
            (fixed32_int(2, floor.mission_id + 1), payload),
            (
                fixed32_int(2, floor.mission_id),
                bytes_field(2, bytes_field(1, position)),
            ),
            (fixed32_int(2, floor.mission_id), prior),
            (fixed32_int(2, floor.mission_id), payload),
            (fixed32_int(2, floor.mission_id), prior),
        ],
    )
    assert session.pose_on(floor) == before
    changed.clear()
    unsubscribe = session.poses.subscribe(changed.set)
    try:
        await asyncio.wait_for(changed.wait(), 5)
    finally:
        unsubscribe()
    after = session.pose_on(floor)
    assert after is not None
    assert (after.x, after.y, after.mission_id) == (1.25, 2.5, floor.mission_id)
    assert after.observed_at == pytest.approx(now.timestamp(), abs=0.000_001)
    assert robot.reads["latest_pose"] >= reads_before + 1
    assert not robot.received()
