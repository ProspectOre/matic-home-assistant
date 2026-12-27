"""The state stream goes quiet while the connection stays up."""

from __future__ import annotations

from dataclasses import replace

import pytest

from custom_components.matic_robot.client.exceptions import TransportError
from custom_components.matic_robot.session import HEALTH_SAMPLE_SECONDS
from tests.test_session import DOCKED, _client, _Robot, _started

CLEANING = replace(DOCKED, charging=False, cleaning=True, state_codes=(101, 119, 212))


async def _cleaning(hass) -> _Robot:
    client = _client()
    client.async_get_state.return_value = CLEANING
    robot = await _started(hass, client)
    client.async_get_state.reset_mock()
    client.async_watch_state.reset_mock()
    return robot


async def test_a_quiet_stream_that_missed_the_end_is_opened_again(hass) -> None:
    robot = await _cleaning(hass)
    robot.client.async_get_state.return_value = DOCKED

    await robot.wait(HEALTH_SAMPLE_SECONDS)

    robot.client.async_get_state.assert_awaited_once_with()
    robot.client.async_watch_state.assert_called_once()


async def test_a_quiet_robot_that_changed_nothing_keeps_its_stream(hass) -> None:
    robot = await _cleaning(hass)
    # The codes come in another order, and a charge alone is no other task.
    robot.client.async_get_state.return_value = replace(
        CLEANING, state_codes=(212, 119, 101), battery_percentage=1
    )
    for _ in range(3):
        await robot.wait(HEALTH_SAMPLE_SECONDS)
    assert robot.client.async_get_state.await_count == 3
    robot.client.async_watch_state.assert_not_called()


async def test_a_stream_that_talks_is_not_checked(hass) -> None:
    robot = await _cleaning(hass)
    for _ in range(3):
        await robot.push(CLEANING)
        await robot.wait(HEALTH_SAMPLE_SECONDS)
    robot.client.async_get_state.assert_not_awaited()


async def test_a_docked_robot_is_checked_less_often(hass) -> None:
    robot = await _started(hass)
    robot.client.async_get_state.reset_mock()
    for _ in range(9):
        await robot.wait(HEALTH_SAMPLE_SECONDS)
    robot.client.async_get_state.assert_not_awaited()
    await robot.wait(HEALTH_SAMPLE_SECONDS)
    robot.client.async_get_state.assert_awaited_once_with()


@pytest.mark.parametrize("during", ["push", "retrying", "stop", "nothing"])
async def test_only_an_unanswered_question_opens_the_stream_again(
    hass, during: str
) -> None:
    """A push or an interruption during the read already says what is going on."""
    robot = await _cleaning(hass)

    async def fail() -> None:
        if during == "push":
            await robot.push(CLEANING)
        elif during == "retrying":
            robot.status("retrying")
            robot.status("connected")
        elif during == "stop":
            robot.session._stopped = True
        raise TransportError("no state read")

    robot.client.async_get_state.side_effect = fail
    await robot.wait(HEALTH_SAMPLE_SECONDS)
    assert robot.client.async_watch_state.called is (during == "nothing")
