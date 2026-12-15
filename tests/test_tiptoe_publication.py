"""Dedicated schedule readbacks must outlive older heartbeat snapshots."""

import asyncio
from dataclasses import replace
from datetime import UTC, datetime
from unittest.mock import patch

import pytest

from custom_components.matic_robot.client import MaticError, RobotTelemetry, Tiptoe
from tests.session_fakes import idle_client, start_session

ORIGINAL = Tiptoe(True, 19 * 3600, 7 * 3600, False)
QUIET = Tiptoe(True, 19 * 3600, 13 * 3600, True)


@pytest.mark.parametrize("initial_failure", [False, True])
async def test_readback_survives_cached_and_failed_refresh(hass, initial_failure):
    client = idle_client(RobotTelemetry(tiptoe=ORIGINAL, protocol_version=25))
    if initial_failure:
        client.async_get_telemetry.side_effect = MaticError("No settings")
    session = await start_session(hass, client)
    heartbeat = session.heartbeat
    client.async_set_tiptoe.return_value = QUIET
    await session.tiptoe.change("end", QUIET.end)
    assert session.telemetry.value.tiptoe == QUIET
    await heartbeat.async_refresh()
    assert client.async_get_telemetry.await_count == 1
    client.async_get_telemetry.side_effect = MaticError("No settings")
    await heartbeat.async_request_full_refresh()
    assert session.telemetry.value.tiptoe == QUIET
    client.async_get_telemetry.side_effect = None
    await heartbeat.async_request_full_refresh()
    assert session.telemetry.value.tiptoe == ORIGINAL
    await heartbeat.async_stop()


@pytest.mark.parametrize("during", ["read", "history"])
@pytest.mark.parametrize("newer", [QUIET, ORIGINAL, None])
async def test_older_heartbeat_cannot_republish_old_hours(hass, during, newer):
    stale = ORIGINAL if newer == QUIET else QUIET
    client = idle_client(RobotTelemetry(tiptoe=stale))
    session = await start_session(hass, client)
    heartbeat = session.heartbeat
    started = asyncio.Event()
    release = asyncio.Event()

    async def wait():
        started.set()
        await release.wait()

    async def slow_read():
        if during == "read":
            await wait()
        return RobotTelemetry(tiptoe=stale, protocol_version=27)

    async def slow_history(*_):
        if during == "history":
            await wait()
        return session.history.value

    client.async_get_telemetry.side_effect = slow_read
    with patch.object(heartbeat, "_async_cleaning_history", slow_history):
        async with asyncio.timeout(3):
            task = asyncio.create_task(heartbeat.async_request_full_refresh())
            await started.wait()
            heartbeat.async_publish_tiptoe(newer)
            release.set()
            await task
    assert session.telemetry.value.tiptoe == newer
    assert session.telemetry.value.protocol_version == 27
    client.async_get_telemetry.side_effect = None
    client.async_get_telemetry.return_value = RobotTelemetry(tiptoe=ORIGINAL)
    await heartbeat.async_refresh()
    assert session.telemetry.value.tiptoe == (newer or ORIGINAL)
    assert client.async_get_telemetry.await_count == (3 if newer is None else 2)
    await heartbeat.async_stop()


@pytest.mark.parametrize("exit_reason", ["stop", "offline", "oem"])
async def test_room_exit_reports_verified_state_or_unknown(hass, exit_reason):
    state = ORIGINAL
    client = idle_client(RobotTelemetry(tiptoe=state))
    session = await start_session(hass, client)
    schedule = session.tiptoe
    offline = False

    async def read():
        if offline:
            raise MaticError("Disconnected")
        return state

    async def write(key, value, *, expected, before_send=None):
        nonlocal state
        assert expected == state
        if before_send:
            await before_send()
        state = replace(state, **{key: value}, active=value != ORIGINAL.end)
        return state

    schedule.read = read
    client.async_set_tiptoe.side_effect = write
    now = datetime(2026, 1, 1, 12, tzinfo=UTC)
    with patch("custom_components.matic_robot.tiptoe.dt_util.utcnow", return_value=now):
        with pytest.raises(InterruptedError):
            async with schedule.room("UTC", lambda: None, budget=330):
                assert session.telemetry.value.tiptoe == state
                assert state.active
                await session.heartbeat.async_refresh()
                assert session.telemetry.value.tiptoe == state
                offline = exit_reason == "offline"
                if exit_reason == "oem":
                    state = replace(ORIGINAL, end=8 * 3600)
                raise InterruptedError
    if offline:
        assert schedule.pending
        assert session.telemetry.value.tiptoe is None
        client.async_get_telemetry.side_effect = MaticError("No settings")
        await session.heartbeat.async_refresh()
        assert session.telemetry.value.tiptoe is None
        offline = False
        await session.heartbeat.async_refresh()
    assert not schedule.pending
    assert session.telemetry.value.tiptoe == state
    assert state == (
        replace(ORIGINAL, end=8 * 3600) if exit_reason == "oem" else ORIGINAL
    )
    assert client.async_set_tiptoe.await_count == (1 if exit_reason == "oem" else 2)
    await session.heartbeat.async_stop()
