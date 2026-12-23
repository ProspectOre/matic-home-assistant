"""A used-up connection is replaced before the robot ends it."""

from __future__ import annotations

import asyncio

import pytest

from custom_components.matic_robot.client import supervisor as supervisor_module
from custom_components.matic_robot.client import transport
from custom_components.matic_robot.client.auth import HermesCredential
from custom_components.matic_robot.client.commands import UserCommand
from custom_components.matic_robot.client.models import RobotActivity

from .conftest import hermes_client
from .hermes_sim import RunningSimulator, SimulatedRobot


def _kinds(client: object) -> list[tuple[str, str]]:
    records = client.activity_journal.transport_snapshot  # type: ignore[attr-defined]
    return [(record["kind"], record["reason"]) for record in records]


async def test_no_read_command_or_watch_fails_across_the_request_limit(
    simulator: RunningSimulator, robot: SimulatedRobot, credential: HermesCredential
) -> None:
    """Pass the robot's real limit twice with reads and commands in flight."""
    robot.start_cleaning("Kitchen")
    seen: asyncio.Queue[RobotActivity] = asyncio.Queue()

    async def on_state(state: object) -> None:
        seen.put_nowait(state.activity)  # type: ignore[attr-defined]

    async with hermes_client(simulator, credential) as client:
        watch = asyncio.create_task(client.async_watch_state(on_state))
        assert await seen.get() is RobotActivity.CLEANING

        async def read() -> None:
            for _ in range(500):
                # One attempt: a lost answer fails the test.
                await client.async_get_property("active_session_key")

        async def command() -> None:
            for _ in range(50):
                await client.async_send_user_command(UserCommand.PAUSE)
                await client.async_send_user_command(UserCommand.RESUME)

        async with asyncio.timeout(60):
            await asyncio.gather(*(read() for _ in range(4)), command())
        while not seen.empty():
            seen.get_nowait()
        robot.finish_session()
        async with asyncio.timeout(5):
            assert await seen.get() is not RobotActivity.CLEANING
        kinds = _kinds(client)

    await watch
    assert kinds == [("hermes_link_replaced", "requests")] * 2
    assert simulator.link.connections == 3
    assert len(robot.received()) == 100
    # The state watch stayed on the connection that opened it.
    assert robot.reads["kabuki_state"] == 1


async def test_a_command_waiting_for_its_answer_outlives_the_replacement(
    simulator: RunningSimulator,
    robot: SimulatedRobot,
    credential: HermesCredential,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(transport, "REQUEST_BUDGET", 10)
    robot.start_cleaning("Kitchen")
    async with hermes_client(simulator, credential) as client:
        robot.faults.stall("user_command")
        pause = asyncio.create_task(client.async_send_user_command(UserCommand.PAUSE))
        async with asyncio.timeout(5):
            while not _kinds(client):
                await client.async_get_property("active_session_key")
        assert not pause.done()
        robot.faults.clear()
        await pause
        state = await client.async_get_state()
        assert client.command_health["user_command"] == "acknowledged"

    assert state.activity is RobotActivity.PAUSED


async def test_an_old_connection_is_replaced_before_the_robot_ends_it(
    simulator: RunningSimulator,
    credential: HermesCredential,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(supervisor_module, "MAX_LINK_SECONDS", 0.2)
    async with hermes_client(simulator, credential) as client:
        async with asyncio.timeout(5):
            while not _kinds(client):
                await client.async_get_property("active_session_key")
                await asyncio.sleep(0.01)
        await client.async_get_property("active_session_key")
        kinds = _kinds(client)

    assert set(kinds) == {("hermes_link_replaced", "age")}
