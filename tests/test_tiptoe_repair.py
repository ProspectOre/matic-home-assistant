"""The Repair that names the household's Tiptoe hours while a restore fails."""

from dataclasses import replace
from unittest.mock import AsyncMock, patch

import pytest
from homeassistant.helpers import issue_registry as ir
from pytest_homeassistant_custom_component.common import MockEntityPlatform

from custom_components.matic_robot.client import MaticError, Tiptoe
from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.switch import TiptoeSwitch
from custom_components.matic_robot.tiptoe import TiptoeSchedule, async_remove_tiptoe
from tests.client.test_setting_confirmation import _client
from tests.test_entities import _entry
from tests.test_tiptoe import NOW

ISSUE = "tiptoe_restore_synthetic"


def _issue(hass):
    return ir.async_get(hass).async_get_issue(DOMAIN, ISSUE)


async def _failing(hass, enabled: bool, **record):
    schedule = TiptoeSchedule(hass, "synthetic", _client())
    original = {"start": 72000, "end": 23400, "enabled": enabled}
    await schedule.store.async_save(
        {"original": original, "expected": {**original, "end": 68400}, **record}
    )
    schedule.read = AsyncMock(side_effect=MaticError("offline"))
    return schedule, original


@pytest.mark.parametrize("enabled", [True, False])
async def test_failed_restore_names_the_hours_until_restored(hass, enabled):
    schedule, original = await _failing(hass, enabled)
    await schedule.recover_if_possible()
    issue = _issue(hass)
    assert issue is not None and not issue.is_persistent
    assert issue.translation_key == (
        "tiptoe_restore_on" if enabled else "tiptoe_restore_off"
    )
    assert issue.translation_placeholders["start"] == "20:00"
    assert issue.translation_placeholders["end"] == "06:30"
    assert issue.translation_placeholders["name"]

    schedule.read = AsyncMock(
        return_value=Tiptoe(**{**original, "end": 68400}, active=False)
    )
    schedule.client.async_set_tiptoe = AsyncMock(return_value=None)
    await schedule.recover_if_possible()
    assert not schedule.pending
    assert _issue(hass) is None


async def test_restore_waiting_for_a_late_reply_raises_no_repair(hass):
    schedule, _ = await _failing(
        hass, False, sending="end", settle_until=NOW.timestamp() + 120
    )
    with patch("custom_components.matic_robot.tiptoe.dt_util.utcnow", return_value=NOW):
        await schedule.recover_if_possible()
    assert schedule.pending
    assert _issue(hass) is None


async def test_failed_restore_after_a_room_raises_the_repair(hass):
    schedule = TiptoeSchedule(hass, "synthetic", _client())
    state = Tiptoe(False, 72000, 23400, False)
    online = True

    async def read():
        if not online:
            raise MaticError("offline")
        return state

    async def change(key, value, *, expected, before_send=None):
        nonlocal state
        if before_send:
            await before_send()
        state = replace(state, **{key: value}, active=True)
        return state

    schedule.read = read
    schedule.client.async_set_tiptoe = change
    with patch("custom_components.matic_robot.tiptoe.dt_util.utcnow", return_value=NOW):
        # A room that finished keeps the restore failure as its own error.
        with pytest.raises(MaticError):
            async with schedule.room("UTC", lambda: None, budget=3600):
                online = False
    assert schedule.pending
    assert _issue(hass).translation_key == "tiptoe_restore_off"

    await async_remove_tiptoe(hass, "synthetic")
    assert _issue(hass) is None
    assert not await TiptoeSchedule(hass, "synthetic", _client()).store.async_load()


async def test_switch_stays_unknown_with_its_attributes_while_a_restore_fails(hass):
    entry = _entry()
    session = entry.runtime_data.session
    session.tiptoe, original = await _failing(hass, True)
    session.tiptoe.publish = lambda state: session.telemetry.set(
        replace(session.telemetry.value, tiptoe=state)
    )
    session.telemetry.set(
        replace(session.telemetry.value, tiptoe=Tiptoe(**original, active=False))
    )
    switch = TiptoeSwitch(entry)
    await MockEntityPlatform(hass, domain="switch").async_add_entities([switch])
    assert hass.states.get(switch.entity_id).state == "on"

    await session.tiptoe.recover_if_possible()
    state = hass.states.get(switch.entity_id)
    assert state.state == "unknown"
    assert state.attributes["matic_setting"] == "tiptoe"
    assert state.attributes["restoration_pending"] is True


async def test_switch_reports_a_restore_that_fails_as_a_room_ends(hass):
    entry = _entry()
    session = entry.runtime_data.session
    schedule = session.tiptoe = TiptoeSchedule(hass, "synthetic", _client())
    schedule.publish = lambda state: session.telemetry.set(
        replace(session.telemetry.value, tiptoe=state)
    )
    state = Tiptoe(False, 72000, 23400, False)
    online = True

    async def read():
        if not online:
            raise MaticError("offline")
        return state

    async def change(key, value, *, expected, before_send=None):
        nonlocal state
        if before_send:
            await before_send()
        state = replace(state, **{key: value}, active=True)
        return state

    schedule.read = read
    schedule.client.async_set_tiptoe = change
    switch = TiptoeSwitch(entry)
    await MockEntityPlatform(hass, domain="switch").async_add_entities([switch])
    with patch("custom_components.matic_robot.tiptoe.dt_util.utcnow", return_value=NOW):
        with pytest.raises(MaticError):
            async with schedule.room("UTC", lambda: None, budget=3600):
                assert hass.states.get(switch.entity_id).state == "on"
                assert not hass.states.get(switch.entity_id).attributes[
                    "restoration_pending"
                ]
                assert hass.states.get(switch.entity_id).attributes["room_hours"]
                online = False
    shown = hass.states.get(switch.entity_id)
    assert shown.state == "unknown"
    assert shown.attributes["matic_setting"] == "tiptoe"
    assert shown.attributes["restoration_pending"] is True
