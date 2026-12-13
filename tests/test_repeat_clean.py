"""Check the identity of a clean before sending the dashboard's Repeat command."""

from __future__ import annotations

from dataclasses import replace

import pytest
from homeassistant.exceptions import ServiceValidationError

from custom_components.matic_robot import vacuum
from custom_components.matic_robot.client.cleaning_session import (
    decode_cleaning_session,
)
from custom_components.matic_robot.client.models import (
    CleaningModeResult,
    CleaningSessionRecord,
)
from custom_components.matic_robot.run_history import native_run_id, repeat_target
from tests.test_entities import _SESSION_KEY, _entry, _session_record
from tests.wire_builders import _bfield, _vfield


@pytest.mark.parametrize(("key", "suffix"), [(b"b", b"x"), (b"a", b"y")])
async def test_repeat_checks_the_original_legacy_scope(key, suffix):
    def record(room_key, ending):
        detail = _bfield(3, b"A" * 128 + ending) + _vfield(5, 2)
        room = _bfield(1, room_key) + _bfield(2, detail)
        summary = _bfield(4, _bfield(1, _vfield(1, 1800000000))) + _bfield(
            6, _bfield(1, room)
        )
        session = decode_cleaning_session(_bfield(5, summary))
        assert session
        return CleaningSessionRecord(_SESSION_KEY, session)

    reviewed = repeat_target(record(b"a", b"x"))
    assert reviewed
    entry = _entry(idle=True)
    client = entry.runtime_data.session.client
    client.async_get_cleaning_session_records.return_value = (record(key, suffix),)
    with pytest.raises(ServiceValidationError) as changed:
        await vacuum.MaticVacuum(entry).async_send_command(
            "redo_last_clean", {"expected_session_id": reviewed["id"]}
        )
    assert changed.value.translation_key == "redo_session_changed"
    client.async_redo_clean.assert_not_awaited()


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


async def test_recent_repeat_rechecks_the_selected_session_and_five_run_window():
    entry = _entry(idle=True)
    client = entry.runtime_data.session.client
    entity = vacuum.MaticVacuum(entry)
    records = tuple(
        _session_record(
            _SESSION_KEY[:-1] + bytes([day]),
            f"2026-10-0{day}T10:00:00Z",
            f"2026-10-0{day}T11:00:00Z",
        )
        for day in range(1, 7)
    )
    client.async_get_cleaning_session_records.return_value = records
    chosen = repeat_target(records[1])
    expired = repeat_target(records[0])
    assert chosen and expired
    for params in (None, {}, {"expected_session_id": expired["id"]}):
        with pytest.raises(ServiceValidationError):
            await entity.async_send_command("redo_recent_clean", params)
    client.async_redo_clean.assert_not_awaited()
    await entity.async_send_command(
        "redo_recent_clean", {"expected_session_id": chosen["id"]}
    )
    client.async_redo_clean.assert_awaited_once_with(records[1].key)
