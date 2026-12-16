"""Tiptoe's mission and floor checks at recovery and dispatch."""

from contextlib import asynccontextmanager
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from homeassistant.exceptions import ServiceValidationError

from custom_components.matic_robot.managed_dispatch import async_dispatch_leg_command
from custom_components.matic_robot.managed_run import RoomTakenOverError
from custom_components.matic_robot.plan_model import CleaningRoom
from custom_components.matic_robot.tiptoe_leg import tiptoe_leg
from tests.session_fakes import FakeRobot

ROOM = CleaningRoom("k", "Kitchen", "vacuum", "standard")


@pytest.mark.parametrize("case", ["missing", "unknown", "floor", "takeover", "owned"])
async def test_recovery_only_borrows_hours_for_its_own_room(case):
    events = []

    @asynccontextmanager
    async def quiet(zone, guard, verify, *, budget):
        assert budget == 43800
        await verify()
        events.append("borrowed")
        try:
            yield
        finally:
            events.append("restored")

    current = b"another" if case == "takeover" else b"owned"
    port = replace(
        FakeRobot().port(
            session_identity=AsyncMock(return_value=current),
            active_session=AsyncMock(return_value=True),
        ),
        tiptoe=None if case == "missing" else SimpleNamespace(room=quiet),
        time_zone="UTC",
    )
    run = SimpleNamespace(
        call=SimpleNamespace(data={"start_timeout": 600, "completion_timeout": 43200}),
        robot=port,
        tiptoe_rooms=lambda: frozenset({ROOM.room_id}),
        recovered_dispatch=SimpleNamespace(
            native_identity=b"" if case == "unknown" else b"owned"
        ),
        floor_is_current=lambda: case != "floor",
        raise_if_cancelled=lambda: None,
    )
    if case == "owned":
        async with tiptoe_leg(run, [ROOM]):
            assert events == ["borrowed"]
        assert events == ["borrowed", "restored"]
    else:
        with pytest.raises(ServiceValidationError) as exc:
            async with tiptoe_leg(run, [ROOM]):
                pytest.fail("An unverified room must not resume")
        assert exc.value.translation_key == "tiptoe_unavailable"
        assert events == []
    assert run.robot is port


async def test_mission_change_during_tiptoe_setup_prevents_start():
    before, start = AsyncMock(), AsyncMock()
    port = replace(
        FakeRobot().port(session_identity=AsyncMock(side_effect=[b"", b"", b"other"])),
        before_room=before,
        start=start,
    )
    with pytest.raises(RoomTakenOverError, match="during Tiptoe setup"):
        await async_dispatch_leg_command(port, [ROOM], 1, floor_token="floor")
    before.assert_awaited_once_with(b"")
    start.assert_not_awaited()


async def test_idle_retained_identity_can_start_a_tiptoe_room():
    robot = FakeRobot()
    before = AsyncMock()

    async def identity():
        return await robot.owned() if robot.started else b"completed"

    port = replace(robot.port(session_identity=identity), before_room=before)
    await async_dispatch_leg_command(port, [ROOM], 1, floor_token="floor")
    before.assert_awaited_once_with(b"completed")
    assert len(robot.started) == 1 and robot.started[0].require_tiptoe


async def test_identity_replaced_during_idle_read_blocks_tiptoe():
    before, start = AsyncMock(), AsyncMock()
    port = replace(
        FakeRobot().port(session_identity=AsyncMock(side_effect=[b"old", b"new"])),
        before_room=before,
        start=start,
    )
    with pytest.raises(RoomTakenOverError):
        await async_dispatch_leg_command(port, [ROOM], 1, floor_token="floor")
    before.assert_not_awaited()
    start.assert_not_awaited()


@pytest.mark.parametrize("active", [True, None])
async def test_idle_lost_before_schedule_write_blocks_override(active):
    writes = []

    @asynccontextmanager
    async def quiet(zone, guard, verify, *, budget):
        assert budget == 43800
        await verify()
        writes.append("borrowed")
        yield

    robot = FakeRobot()
    port = replace(
        robot.port(
            session_identity=AsyncMock(return_value=b"completed"),
            active_session=AsyncMock(side_effect=[False, False, active]),
        ),
        tiptoe=SimpleNamespace(room=quiet),
        time_zone="UTC",
    )
    run = SimpleNamespace(
        call=SimpleNamespace(data={"start_timeout": 600, "completion_timeout": 43200}),
        robot=port,
        tiptoe_rooms=lambda: {ROOM.room_id},
        recovered_dispatch=None,
        floor_is_current=lambda: True,
        raise_if_cancelled=lambda: None,
    )
    with pytest.raises(ServiceValidationError):
        async with tiptoe_leg(run, [ROOM]):
            await async_dispatch_leg_command(run.robot, [ROOM], 1, floor_token="floor")
    assert not writes and not robot.started
