"""A clean begins in the Matic app just before Home Assistant sends its own.

Home Assistant finds the robot idle, then has to get a channel to send on. After
a lost connection that takes a while, and the app can start a clean meanwhile.
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from typing import Any
from unittest.mock import patch
from uuid import uuid4

import pytest

from custom_components.matic_robot.client import (
    CleaningMode,
    CoverageGuardError,
    CoverageGuardReason,
    CoverageSetting,
)
from custom_components.matic_robot.client.commands import encode_coverage_command
from custom_components.matic_robot.client.hermes_connection import HermesConnection
from custom_components.matic_robot.client.models import FloorPlan

from .hermes_sim import PAUSE_PAYLOAD, SimulatedRobot
from .plan_run import PlanRun


class _SlowChannel:
    """Holds the first START until the test lets its channel arrive."""

    def __init__(self) -> None:
        self.wanted = asyncio.Event()
        self.ready = asyncio.Event()


@pytest.fixture
def slow() -> Iterator[_SlowChannel]:
    held = _SlowChannel()
    transmit = HermesConnection._async_transmit_channel_payload

    async def wait(self: Any, channel: Any, name: str, *args: Any, **kw: Any) -> str:
        if str(kw.get("command_name")).startswith("START_"):
            held.wanted.set()
            await held.ready.wait()
        return await transmit(self, channel, name, *args, **kw)

    with patch.object(HermesConnection, "_async_transmit_channel_payload", wait):
        yield held


def _app_start(floor_plan: FloorPlan) -> bytes:
    return encode_coverage_command(
        mission_id=floor_plan.mission_id,
        partition_id=floor_plan.partition_protocol_id,
        region_ids=[floor_plan.rooms[-1].protocol_id],
        cleaning_mode=CleaningMode.VACUUM,
        coverage_setting=CoverageSetting.QUICK,
        ordered=False,
        session_id=uuid4(),
    )


@pytest.mark.parametrize("kind", ["room", "area", "mixed"])
@pytest.mark.parametrize("paused", [False, True])
async def test_our_start_is_not_sent_over_a_clean_from_the_app(
    plan: PlanRun,
    robot: SimulatedRobot,
    slow: _SlowChannel,
    kind: str,
    paused: bool,
) -> None:
    client = plan.entry.runtime_data.client
    floor_plan = plan.entry.runtime_data.session.floor.value
    rooms = [room.protocol_id for room in floor_plan.rooms[:2]]
    if kind == "area":
        start = client.async_start_custom_coverage(
            floor_plan,
            [(0.0, 0.0, 0.35)],
            cleaning_mode=CleaningMode.VACUUM,
            coverage_setting=CoverageSetting.QUICK,
            session_id=uuid4(),
        )
    elif kind == "room":
        start = client.async_start_coverage(
            floor_plan,
            rooms,
            cleaning_mode=CleaningMode.VACUUM,
            coverage_setting=CoverageSetting.QUICK,
            require_settings_readback=True,
        )
    else:

        async def nothing() -> None:
            return None

        start = client.async_start_mixed_coverage(
            floor_plan,
            rooms,
            [CoverageSetting.QUICK] * 2,
            [CleaningMode.VACUUM, CleaningMode.MOP],
            first_room_name=floor_plan.rooms[0].name,
            require_current=lambda: None,
            require_owned=lambda: None,
            prepare_stop=nothing,
            rollback_stop=nothing,
        )
    ours = asyncio.create_task(start)
    async with asyncio.timeout(10):
        await slow.wanted.wait()
    robot.apply_command("user_command", _app_start(floor_plan))
    if paused:
        robot.apply_command("user_command", PAUSE_PAYLOAD)
    theirs = robot.session
    since = len(robot.received())
    slow.ready.set()
    with pytest.raises(CoverageGuardError) as refused:
        await ours
    assert refused.value.reason is CoverageGuardReason.NATIVE_SESSION_ACTIVE
    assert robot.session is theirs
    assert robot.received()[since:] == []
