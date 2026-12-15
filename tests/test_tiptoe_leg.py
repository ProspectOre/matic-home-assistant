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
    async def quiet(zone, guard, verify):
        await verify()
        events.append("borrowed")
        try:
            yield
        finally:
            events.append("restored")

    current = b"another" if case == "takeover" else b"owned"
    port = replace(
        FakeRobot().port(session_identity=AsyncMock(return_value=current)),
        tiptoe=None if case == "missing" else SimpleNamespace(room=quiet),
        time_zone="UTC",
    )
    run = SimpleNamespace(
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
        FakeRobot().port(session_identity=AsyncMock(side_effect=[b"", b"other"])),
        before_room=before,
        start=start,
    )
    with pytest.raises(RoomTakenOverError, match="during Tiptoe setup"):
        await async_dispatch_leg_command(port, [ROOM], 1, floor_token="floor")
    before.assert_awaited_once_with(b"")
    start.assert_not_awaited()
