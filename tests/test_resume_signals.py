"""Either report of resuming must wake the owner check before the next poll."""

import asyncio
from contextlib import nullcontext

import pytest

from custom_components.matic_robot import managed_observation as observation
from custom_components.matic_robot.managed_run import RoomTakenOverError
from custom_components.matic_robot.plan_model import CleaningRoom
from tests.session_fakes import FakeRobot

ROOM = CleaningRoom("room-a", "Kitchen", "vacuum", "standard")


@pytest.mark.parametrize("observed", [True, False])
@pytest.mark.parametrize("identity", [b"original", b"other"])
async def test_resume_during_identity_read_wakes_a_fresh_check(
    hass, monkeypatch, observed, identity
):
    # No retry can rescue a missed signal before the operation's own deadline.
    monkeypatch.setattr(observation, "ACTIVE_SESSION_UNKNOWN_RETRY_SECONDS", 60)
    cleaning = asyncio.Event()
    recorded = asyncio.Event()
    reads = 0

    async def activity(*_args):
        await cleaning.wait()

    async def read():
        nonlocal reads
        reads += 1
        if reads == 1:
            signal = recorded if observed else cleaning
            signal.set()
            await asyncio.sleep(0)
            return b"original"
        return identity

    monkeypatch.setattr(observation, "_async_wait_for_robot_activity", activity)
    with (
        pytest.raises(RoomTakenOverError) if identity != b"original" else nullcontext()
    ):
        await observation.async_wait_for_owned_resume(
            FakeRobot().port(session_identity=read),
            1,
            None,
            ROOM,
            b"original",
            resume_event=recorded,
        )
    assert reads == 2


async def test_an_observed_resume_cannot_spin_while_identity_is_unknown(
    hass, monkeypatch
):
    """The consumed event must not trigger more reads until activity or a retry."""
    monkeypatch.setattr(observation, "ACTIVE_SESSION_UNKNOWN_RETRY_SECONDS", 60)
    recorded = asyncio.Event()
    cleaning = asyncio.Event()
    reads = 0

    async def activity(*_args):
        await cleaning.wait()

    async def read():
        nonlocal reads
        reads += 1
        if reads == 1:
            recorded.set()
            return b"original"
        if reads == 2:
            asyncio.get_running_loop().call_later(0.01, cleaning.set)
            return None
        return b"original" if cleaning.is_set() else b"other"

    monkeypatch.setattr(observation, "_async_wait_for_robot_activity", activity)
    await observation.async_wait_for_owned_resume(
        FakeRobot().port(session_identity=read),
        1,
        None,
        ROOM,
        b"original",
        resume_event=recorded,
    )
    assert reads == 3
