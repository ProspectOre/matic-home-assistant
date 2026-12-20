"""The fallback must not guess locations, flood the robot or affect health."""

import asyncio
from dataclasses import replace
from datetime import UTC, datetime
from time import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from custom_components.matic_robot import pose_recovery
from custom_components.matic_robot.client import MaticError
from custom_components.matic_robot.client.models import FloorPlan, RobotPose, Room


@pytest.fixture
def session() -> SimpleNamespace:
    floor = FloorPlan(
        1,
        "test",
        b"floor",
        (Room("room", "Room", "id", b"id", ((0, 0), (1, 0), (1, 1))),),
    )
    return SimpleNamespace(
        hass=object(),
        error=SimpleNamespace(value=None),
        client=SimpleNamespace(connected=True, async_get_latest_pose=AsyncMock()),
        floor=SimpleNamespace(value=floor),
        state=SimpleNamespace(
            value=SimpleNamespace(
                operational=SimpleNamespace(
                    paused=False,
                    cleaning=True,
                    returning=False,
                )
            ),
        ),
        pose_on=Mock(return_value=None),
    )


@pytest.fixture
def recovery(monkeypatch, session):
    monkeypatch.setattr(pose_recovery, "async_track_time_interval", Mock())
    accept = AsyncMock()
    recovery = pose_recovery.PoseRecovery(session, accept)
    recovery.start()
    return recovery, accept


@pytest.mark.parametrize(
    "condition",
    ("idle", "paused", "disconnected", "error", "floor", "stopped", "fresh"),
)
async def test_probe_is_idle_when_not_needed_or_not_safe(condition, session, recovery):
    probe, accept = recovery
    op = session.state.value.operational
    if condition == "idle":
        op.cleaning = False
    elif condition == "paused":
        op.paused = True
    elif condition == "disconnected":
        session.client.connected = False
    elif condition == "error":
        session.error.value = MaticError("test")
    elif condition == "floor":
        session.floor.value = None
    elif condition == "stopped":
        probe.stop()
        probe.stop()
    else:
        session.pose_on.return_value = RobotPose(0.5, 0.5, 0, 1, time())
    await probe._async_probe(datetime.now(UTC))
    session.client.async_get_latest_pose.assert_not_awaited()
    accept.assert_not_awaited()


@pytest.mark.parametrize(
    "result",
    ("missing", "wrong_mission", "undated", "stale", "duplicate", "timeout", "error"),
)
async def test_unhelpful_reads_back_off_and_do_not_publish(result, session, recovery):
    probe, accept = recovery
    read = session.client.async_get_latest_pose
    now = time()
    pose = RobotPose(0.5, 0.5, 0, 1, now)
    if result == "error":
        read.side_effect = MaticError("test")
    elif result == "timeout":
        read.side_effect = TimeoutError
    elif result == "missing":
        read.return_value = None
    elif result == "wrong_mission":
        read.return_value = replace(pose, mission_id=2)
    elif result == "undated":
        read.return_value = replace(pose, observed_at=None)
    elif result == "stale":
        read.return_value = replace(pose, observed_at=now - 60)
    else:
        pose = replace(pose, observed_at=now - 3)
        read.return_value = session.pose_on.return_value = pose
    await probe._async_probe(datetime.now(UTC))
    await probe._async_probe(datetime.now(UTC))
    read.assert_awaited_once_with(1)
    accept.assert_not_awaited()
    assert session.error.value is None


async def test_live_push_and_floor_transition_during_slow_probe(session, recovery):
    probe, accept = recovery
    entered = asyncio.Event()
    resume = asyncio.Event()

    async def pending(mission_id):
        entered.set()
        await resume.wait()
        return RobotPose(0.5, 0.5, 0, mission_id, time())

    read = session.client.async_get_latest_pose
    read.side_effect = pending
    task = asyncio.create_task(probe._async_probe(datetime.now(UTC)))
    await entered.wait()
    await probe._async_probe(datetime.now(UTC))
    read.assert_awaited_once_with(1)
    session.floor.value = replace(session.floor.value, mission_id=2)
    resume.set()
    await task
    accept.assert_not_awaited()
