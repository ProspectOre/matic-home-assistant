"""A slow link never passes an older clean off as the robot's last one."""

from __future__ import annotations

import pytest

from custom_components.matic_robot.client import hermes_reads
from custom_components.matic_robot.client.api import MaticHermesClient
from custom_components.matic_robot.client.exceptions import CannotConnectError
from custom_components.matic_robot.run_history import last_ended_session

from .hermes_sim import SimulatedRobot

HISTORY = "coverage_session_history"


async def _last_clean(client: MaticHermesClient) -> bytes:
    record = last_ended_session(await client.async_get_cleaning_session_records())
    assert record is not None
    return record.key


def _add_clean(robot: SimulatedRobot) -> bytes:
    robot.add_foreign_history()
    entries = robot.entries(HISTORY)
    assert entries is not None
    return entries[-1][0]


async def test_a_gap_before_the_newest_record_does_not_hide_it(
    client: MaticHermesClient, robot: SimulatedRobot, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(hermes_reads, "HISTORY_GAP_SECONDS", 1.5)
    newest = _add_clean(robot)
    robot.faults.delay(HISTORY, 0.4)
    assert await _last_clean(client) == newest


async def test_a_slower_read_still_brings_every_known_record(
    client: MaticHermesClient, robot: SimulatedRobot
) -> None:
    newest = _add_clean(robot)
    assert await _last_clean(client) == newest
    # Longer than any gap the read allows on its own.
    robot.faults.delay(HISTORY, 0.4)
    assert await _last_clean(client) == newest
    telemetry = await client.async_get_telemetry()
    assert telemetry.local_cleaning_sessions == 2


async def test_an_incomplete_history_is_no_history(
    client: MaticHermesClient, robot: SimulatedRobot, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(hermes_reads, "HISTORY_READ_SECONDS", 0.5)
    _add_clean(robot)
    await _last_clean(client)
    entries = robot.entries(HISTORY)
    assert entries is not None
    robot.set_collection(HISTORY, entries[:-1])
    with pytest.raises(CannotConnectError, match="incomplete"):
        await client.async_get_cleaning_session_records()
    # The robot really has fewer now, as after its history was cleared.
    assert await _last_clean(client) == entries[0][0]


async def test_two_stalled_reads_do_not_forget_the_history(
    client: MaticHermesClient, robot: SimulatedRobot, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(hermes_reads, "HISTORY_READ_SECONDS", 0.5)
    _add_clean(robot)
    await _last_clean(client)
    entries = robot.entries(HISTORY)
    assert entries is not None
    robot.set_collection(HISTORY, [])
    with pytest.raises(CannotConnectError, match="incomplete"):
        await client.async_get_cleaning_session_records()
    assert await client.async_get_cleaning_session_records() == ()
    # Part of the history is still known to be only a part.
    robot.set_collection(HISTORY, entries[:-1])
    with pytest.raises(CannotConnectError, match="incomplete"):
        await client.async_get_cleaning_session_records()
