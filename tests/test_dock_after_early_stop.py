"""Docking after a Stop that beat the robot's first report of the clean."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from custom_components.matic_robot import stop_return
from custom_components.matic_robot.client import UserCommand
from tests.session_fakes import direct_state
from tests.test_stop_return import ENTITY, _client, _manager, _run


@pytest.fixture(autouse=True)
def _no_wait_between_polls(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(stop_return, "DOCK_SETTLE_POLL_SECONDS", 0)


def _report_during(hass, client: SimpleNamespace, reader: str, state: str) -> None:
    """Let the robot's late report arrive while ``reader`` waits for its answer."""
    read = getattr(client, reader)
    answer = read.return_value

    async def reading() -> object:
        if read.await_count == 1:
            hass.states.async_set(ENTITY, state, {})
        return answer

    read.side_effect = reading


@pytest.mark.parametrize("before", ["docked", "charging", "idle"])
@pytest.mark.parametrize("late", ["cleaning", "paused"])
@pytest.mark.parametrize(
    "reader", ["async_get_active_cleaning_session_state", "async_get_state"]
)
async def test_a_late_report_of_the_stopped_clean_still_docks(
    hass, before: str, late: str, reader: str
) -> None:
    """The state from before the start does not prove that the stop settled."""
    hass.states.async_set(ENTITY, before, {})
    client = _client(session=False)
    _report_during(hass, client, reader, late)
    refresh = AsyncMock(side_effect=lambda: hass.states.async_set(ENTITY, "idle", {}))

    assert await _run(hass, client, _manager(), refresh) is True
    client.async_send_user_command.assert_awaited_once_with(UserCommand.DOCK)


async def test_a_direct_answer_that_still_shows_the_clean_is_read_again(hass) -> None:
    hass.states.async_set(ENTITY, "docked", {})
    client = _client(session=False)
    client.async_get_state = AsyncMock(
        side_effect=[direct_state(cleaning=True), direct_state()]
    )

    assert await _run(hass, client, _manager()) is True
    client.async_send_user_command.assert_awaited_once_with(UserCommand.DOCK)


async def test_a_clean_that_goes_on_past_the_grace_is_new_work(
    hass, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(stop_return, "DOCK_SETTLE_TRANSITION_GRACE_SECONDS", 0.05)
    hass.states.async_set(ENTITY, "docked", {})
    client = _client(session=False)
    _report_during(hass, client, "async_get_state", "cleaning")

    assert await _run(hass, client, _manager()) is False
    client.async_send_user_command.assert_not_awaited()


async def test_a_clean_after_the_robot_said_the_task_ended_is_new_work(hass) -> None:
    """Once the robot itself is on its way home, the grace no longer applies."""
    hass.states.async_set(ENTITY, "docked", {})
    client = _client(session=False)
    client.async_get_state = AsyncMock(return_value=direct_state(returning=True))
    refresh = AsyncMock(
        side_effect=lambda: hass.states.async_set(ENTITY, "cleaning", {})
    )

    assert await _run(hass, client, _manager(), refresh) is False
    refresh.assert_awaited_once()
    client.async_send_user_command.assert_not_awaited()
