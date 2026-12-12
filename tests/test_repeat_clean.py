"""Check the identity of a clean before sending the dashboard's Repeat command."""

from __future__ import annotations

from dataclasses import replace

import pytest
from homeassistant.exceptions import ServiceValidationError

from custom_components.matic_robot import vacuum
from custom_components.matic_robot.client.models import CleaningModeResult
from custom_components.matic_robot.run_history import native_run_id, repeat_target
from tests.test_entities import _SESSION_KEY, _entry, _session_record


def test_repeat_does_not_guess_an_incomplete_target() -> None:
    current = _session_record(
        _SESSION_KEY, "2026-10-29T10:00:00Z", "2026-10-29T11:00:00Z"
    )
    assert repeat_target(replace(current, key=b"")) is None
    for rooms in ((), ("Hall", "  "), tuple(f"Room {i}" for i in range(65))):
        unnamed = replace(current, session=replace(current.session, rooms=rooms))
        assert repeat_target(unnamed) is None


async def test_repeat_sends_only_the_session_named_by_home() -> None:
    entry = _entry(idle=True)
    client = entry.runtime_data.session.client
    entity = vacuum.MaticVacuum(entry)
    current = _session_record(
        _SESSION_KEY, "2026-10-29T10:00:00Z", "2026-10-29T11:00:00Z"
    )
    newer = _session_record(
        _SESSION_KEY[:-1] + b"\x01", "2026-10-30T10:00:00Z", "2026-10-30T10:30:00Z"
    )

    def with_id(room_id):
        result = CleaningModeResult("Kitchen", "vacuum", "completed", 60, room_id)
        return replace(
            current, session=replace(current.session, mode_results=(result,))
        )

    current = with_id("kitchen-a")
    reviewed = repeat_target(current)
    assert reviewed
    expected = reviewed["id"]
    corrected = replace(current, session=replace(current.session, rooms=("Other",)))
    for records, token in (
        ((newer, current), expected),
        ((corrected,), expected),
        ((with_id("kitchen-b"),), expected),
        ((current,), native_run_id(_SESSION_KEY)),
        ((), expected),
        ((current,), None),
        ((current,), ""),
    ):
        client.async_get_cleaning_session_records.return_value = records
        with pytest.raises(ServiceValidationError) as changed:
            await entity.async_send_command(
                "redo_last_clean", {"expected_session_id": token}
            )
        assert changed.value.translation_key == "redo_session_changed"
    client.async_redo_clean.assert_not_awaited()

    client.async_get_cleaning_session_records.return_value = (current,)
    await entity.async_send_command(
        "redo_last_clean", {"expected_session_id": expected}
    )
    client.async_redo_clean.assert_awaited_once_with(_SESSION_KEY)
