"""Room-length quiet hours and ownership of temporary schedule changes."""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from unittest.mock import patch
from zoneinfo import ZoneInfo

import pytest

from custom_components.matic_robot.client import MaticError, Tiptoe
from custom_components.matic_robot.tiptoe import TiptoeSchedule, _window
from tests.client.test_setting_confirmation import _client

HOUR = 3600
MAX_BUDGET = 12 * HOUR + 600


@pytest.mark.parametrize(
    "utc_start",
    [
        datetime(2026, 3, 8, 9, 59, 59, tzinfo=UTC),  # Spring forward.
        datetime(2026, 11, 1, 8, 59, 59, tzinfo=UTC),  # First occurrence of 01:59.
        datetime(2026, 11, 1, 9, 59, 59, tzinfo=UTC),  # Second occurrence.
        datetime(2026, 1, 1, 7, 59, 59, tzinfo=UTC),  # Local midnight.
    ],
)
def test_entire_budget_stays_quiet_across_clock_changes(utc_start):
    zone = ZoneInfo("America/Los_Angeles")
    start = utc_start.astimezone(zone)
    local = start.hour * HOUR + start.minute * 60
    existing = Tiptoe(True, local, (local + 4 * HOUR) % 86400, True)
    target = _window(existing, start, MAX_BUDGET)
    duration = (target["end"] - target["start"]) % 86400
    for seconds in range(0, MAX_BUDGET + 301, 15):
        now = (utc_start + timedelta(seconds=seconds)).astimezone(zone)
        clock = now.hour * HOUR + now.minute * 60 + now.second
        assert (clock - target["start"]) % 86400 < duration


def test_unrepresentable_budget_is_rejected():
    with pytest.raises(MaticError, match="window"):
        _window(Tiptoe(True, 0, HOUR, True), datetime.now(UTC), 86400)


@pytest.mark.parametrize("exit_reason", ["complete", "cancel", "edit", "restart"])
async def test_extend_active_window_and_restore_only_owned_end(hass, exit_reason):
    original = Tiptoe(True, 19 * HOUR, 7 * HOUR, True)
    state = original
    client = _client()
    schedule = TiptoeSchedule(hass, "long-room", client)
    writes = []
    connected = True

    async def read():
        if not connected:
            raise MaticError("offline")
        return state

    async def change(key, value, *, expected, before_send=None):
        nonlocal state
        assert state == expected
        if before_send:
            await before_send()
        writes.append(key)
        state = replace(state, **{key: value})

    client.async_set_tiptoe = change
    schedule.read = read
    now = datetime(2026, 1, 1, 3, tzinfo=UTC)
    with patch("custom_components.matic_robot.tiptoe.dt_util.utcnow", return_value=now):
        try:
            async with schedule.room("UTC", lambda: None, budget=MAX_BUDGET):
                assert writes == ["end"]
                assert state.end > 3 * HOUR + MAX_BUDGET
                if exit_reason == "cancel":
                    raise InterruptedError
                if exit_reason == "edit":
                    state = replace(state, end=9 * HOUR)
                if exit_reason == "restart":
                    connected = False
        except InterruptedError:
            assert exit_reason == "cancel"
        except MaticError:
            assert exit_reason == "restart" and schedule.pending
            connected = True
            schedule = TiptoeSchedule(hass, "long-room", client)
            schedule.read = read
            await schedule.recover()

    if exit_reason == "edit":
        assert state == replace(original, end=9 * HOUR)
        assert writes == ["end"]
    else:
        assert state == original
        assert writes == ["end", "end"]
    assert not schedule.pending
    assert not await schedule.store.async_load()
