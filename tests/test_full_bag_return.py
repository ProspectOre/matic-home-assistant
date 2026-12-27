"""Going home from a full bag, or saying why the robot can't."""

from __future__ import annotations

from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from homeassistant.exceptions import ServiceValidationError

from custom_components.matic_robot import stop_return, vacuum
from custom_components.matic_robot.client import UserCommand
from tests.plans.fakes import memory_manager
from tests.session_fakes import direct_state
from tests.test_stop_return import ENTITY, _client, _manager, _run
from tests.test_vacuum import _entry

SERIAL = "synthetic-serial"
BAG_FULL = 206
UNKNOWN_ERROR = 999


@pytest.fixture(autouse=True)
def _no_wait_between_polls(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(stop_return, "DOCK_SETTLE_POLL_SECONDS", 0)


def _standing(error: int = BAG_FULL, *, session: bool | None = False):
    """Return an entry whose robot stands off its dock with an error."""
    entry = _entry(idle=True)
    state = entry.runtime_data.session.state.value
    operational = replace(
        state.operational,
        cleaning=False,
        charging=False,
        charging_idle=False,
        error_codes=(error,),
        state_codes=(109, 212),
    )
    entry.runtime_data.session.state.set(replace(state, operational=operational))
    client = entry.runtime_data.session.client
    client.async_get_active_cleaning_session_state = AsyncMock(return_value=session)
    client.async_get_state = AsyncMock(return_value=operational)
    return entry


def _sent(entry) -> list[UserCommand]:
    calls = entry.runtime_data.session.client.async_send_user_command.await_args_list
    return [item.args[0] for item in calls]


async def test_a_robot_with_a_full_bag_and_no_clean_left_goes_home(hass) -> None:
    entry = _standing()
    entry.runtime_data.cleaning_plans = memory_manager(hass)

    await vacuum.MaticVacuum(entry).async_return_to_base()

    assert _sent(entry) == [UserCommand.DOCK]


async def test_an_earlier_stop_that_waits_is_sent_again(hass) -> None:
    """Dock can turn into a resumed clean while a Stop is still settling."""
    entry = _standing()
    manager = memory_manager(hass)
    manager.control.mark_stop_pending(SERIAL, run_id=None)
    entry.runtime_data.cleaning_plans = manager

    await vacuum.MaticVacuum(entry).async_return_to_base()

    assert _sent(entry) == [UserCommand.STOP]


@pytest.mark.parametrize(
    ("error", "session", "reason"),
    [
        (BAG_FULL, True, "dock_held_by_alert"),
        (BAG_FULL, None, "dock_held_by_alert"),
        (UNKNOWN_ERROR, False, "dock_held_by_problem"),
    ],
)
async def test_go_home_says_why_a_robot_stays_where_it_is(
    hass, error: int, session: bool | None, reason: str
) -> None:
    entry = _standing(error, session=session)
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager

    with pytest.raises(ServiceValidationError) as refused:
        await vacuum.MaticVacuum(entry).async_return_to_base()

    assert refused.value.translation_key == reason
    assert _sent(entry) == [UserCommand.STOP]
    # The Stop counts, so the robot goes home once its clean is over.
    assert manager.control.stop_pending(SERIAL)


@pytest.mark.parametrize(
    ("fresh", "command", "reason"),
    [
        ({"lid_open": True}, UserCommand.STOP, "dock_held_by_problem"),
        ({"returning": True}, UserCommand.DOCK, None),
        ({"charging_idle": True}, UserCommand.DOCK, None),
        ({"cleaning": True}, UserCommand.STOP, None),
        # The robot didn't give a readable answer, so only its alert is known.
        ({"cleaning": None}, UserCommand.STOP, "dock_held_by_alert"),
    ],
)
async def test_go_home_answers_for_what_the_robot_says_now(
    hass, fresh: dict[str, bool | None], command: UserCommand, reason: str | None
) -> None:
    """Home Assistant can still show the full bag after the robot moved on."""
    entry = _standing()
    entry.runtime_data.cleaning_plans = memory_manager(hass)
    entry.runtime_data.session.client.async_get_state = AsyncMock(
        return_value=SimpleNamespace(**vars(direct_state()) | fresh)
    )

    going_home = vacuum.MaticVacuum(entry).async_return_to_base()
    if reason is None:
        await going_home
    else:
        with pytest.raises(ServiceValidationError) as refused:
            await going_home
        assert refused.value.translation_key == reason

    assert _sent(entry) == [command]


async def test_stop_docks_a_robot_whose_bag_is_full(hass) -> None:
    hass.states.async_set(ENTITY, "error", {})
    client = _client(session=False)
    client.async_get_state = AsyncMock(
        return_value=direct_state(
            blocking_error_codes=(BAG_FULL,), asks_only_for_care=True
        )
    )

    assert await _run(hass, client, _manager()) is True
    client.async_send_user_command.assert_awaited_once_with(UserCommand.DOCK)


async def test_stop_waits_for_the_lid_before_it_docks(hass) -> None:
    """Nobody at the robot with the lid open wants it to drive off."""
    hass.states.async_set(ENTITY, "error", {})
    client = _client(session=False)
    opened = direct_state()
    opened.lid_open = True
    client.async_get_state = AsyncMock(side_effect=[opened, direct_state()])

    assert await _run(hass, client, _manager()) is True
    assert client.async_get_state.await_count == 2
    client.async_send_user_command.assert_awaited_once_with(UserCommand.DOCK)


async def _watch(hass, manager, client, refresh, *, token: int | None, **kwargs):
    return await stop_return.async_dock_when_stop_settles(
        hass,
        client=client,
        refresh=refresh,
        manager=manager,
        serial_number=SERIAL,
        entity_id=ENTITY,
        stop_fence_token=token,
        **kwargs,
    )


def _stopped(hass) -> tuple[SimpleNamespace, int]:
    manager = memory_manager(hass)
    manager.control.mark_stop_pending(SERIAL, run_id=None)
    token = manager.control.stop_fence_token(SERIAL)
    assert token is not None
    return manager, token


@pytest.mark.parametrize("working", ["cleaning", "paused"])
async def test_a_clean_resumed_in_the_matic_app_ends_the_wait_for_the_stop(
    hass, monkeypatch: pytest.MonkeyPatch, working: str
) -> None:
    """Otherwise Matic Map says "Stopping" of a robot that cleans on."""
    monkeypatch.setattr(stop_return, "DOCK_SETTLE_TRANSITION_GRACE_SECONDS", 0)
    hass.states.async_set(ENTITY, working, {})
    manager, token = _stopped(hass)
    client = _client(session=True)

    assert await _watch(hass, manager, client, AsyncMock(), token=token) is False
    client.async_send_user_command.assert_not_awaited()
    assert not manager.control.stop_pending(SERIAL)


async def test_a_newer_stop_keeps_its_own_wait(
    hass, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(stop_return, "DOCK_SETTLE_TRANSITION_GRACE_SECONDS", 0)
    hass.states.async_set(ENTITY, "cleaning", {})
    manager, _token = _stopped(hass)

    assert (
        await _watch(hass, manager, _client(session=True), AsyncMock(), token=None)
        is False
    )
    assert manager.control.stop_pending(SERIAL)


@pytest.mark.parametrize(("after", "waits"), [("cleaning", False), ("idle", True)])
async def test_work_after_the_dock_command_ends_the_wait_too(
    hass, monkeypatch: pytest.MonkeyPatch, after: str, waits: bool
) -> None:
    monkeypatch.setattr(stop_return, "DOCK_CONFIRM_POLL_SECONDS", 0, raising=False)
    monkeypatch.setattr(stop_return, "DOCK_CONFIRM_TRANSITION_GRACE_SECONDS", 0)
    monkeypatch.setattr(stop_return, "DOCK_CONFIRM_TIMEOUT_SECONDS", 0, raising=False)
    hass.states.async_set(ENTITY, "idle", {})
    manager, token = _stopped(hass)
    refresh = AsyncMock(side_effect=lambda: hass.states.async_set(ENTITY, after, {}))

    assert (
        await _watch(hass, manager, _client(session=False), refresh, token=token)
        is True
    )
    assert manager.control.stop_pending(SERIAL) is waits
