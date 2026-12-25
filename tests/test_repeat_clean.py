"""Check the identity of a clean before sending the dashboard's Repeat command."""

from __future__ import annotations

from dataclasses import replace

import pytest
from homeassistant.exceptions import ServiceValidationError

from custom_components.matic_robot import vacuum
from custom_components.matic_robot.client import native_session_hash
from custom_components.matic_robot.client.cleaning_session import (
    decode_cleaning_session,
)
from custom_components.matic_robot.client.models import (
    CleaningModeResult,
    CleaningSessionRecord,
)
from custom_components.matic_robot.repeat_clean import repeat_cleans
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


ASKED = {"cleaning_mode": "vacuum", "coverage_setting": "standard"}
KITCHEN = {"name": "Kitchen", "result": "completed", "room_id": "k", **ASKED}
STUDY = {"name": "Study", "result": "skipped", "room_id": "s", **ASKED}
HALL = {"name": "Hall", "result": "completed", "room_id": "h", **ASKED}


def _record(end: str, *rooms: str, key: bytes = _SESSION_KEY) -> CleaningSessionRecord:
    record = _session_record(key, "2026-10-29T10:00:00Z", end)
    return replace(record, session=replace(record.session, rooms=rooms))


def _robot(*rooms, keys=(_SESSION_KEY,), areas=()):
    return {
        "managed_native_sessions": {
            native_session_hash(key): {"run_id": "run-1"} for key in keys
        },
        "run_history": [{"run_id": "run-1", "rooms": list(rooms), "areas": areas}],
    }


def test_a_run_stands_in_for_a_record_that_lost_rooms() -> None:
    record = _record("2026-10-29T11:00:00Z", "Hall")
    last, recent, partial = repeat_cleans(_robot(KITCHEN, STUDY, HALL), [record])
    assert last is not None
    assert not partial
    assert recent == [last]
    assert last.target["rooms"] == ["Kitchen", "Hall"]
    assert last.target["ended_at"] == "2026-10-29T11:00:00+00:00"
    assert last.rooms == ({"room": "k", **ASKED}, {"room": "h", **ASKED})


def test_a_room_a_stopped_run_never_reached_is_repeated_too() -> None:
    den = {**HALL, "name": "Den", "room_id": "d", "result": "not_started"}
    record = _record("2026-10-29T11:00:00Z", "Hall", "Den")
    last, _, _ = repeat_cleans(_robot(KITCHEN, STUDY, HALL, den), [record])
    assert last is not None
    assert last.target["rooms"] == ["Kitchen", "Hall", "Den"]
    # Its settings may be unknown; then nothing passes for the whole clean.
    unknown = {"name": "Den", "result": "not_started"}
    last, recent, partial = repeat_cleans(
        _robot(KITCHEN, STUDY, HALL, unknown), [record]
    )
    assert (last, recent, partial) == (None, [], True)


def test_a_clean_ended_before_its_last_room_keeps_the_robots_record() -> None:
    hall = {**HALL, "result": "not_started"}
    record = _record("2026-10-29T11:00:00Z", "Kitchen")
    last, _, partial = repeat_cleans(_robot(KITCHEN, hall), [record])
    assert last is not None
    assert last.target["rooms"] == ["Kitchen"]
    assert last.rooms == ()
    assert not partial


def test_rooms_dropped_by_finish_after_this_room_stay_out_after_a_skip() -> None:
    den = {**HALL, "name": "Den", "room_id": "d", "result": "not_started"}
    record = _record("2026-10-29T11:00:00Z", "Hall")
    last, _, partial = repeat_cleans(_robot(KITCHEN, STUDY, HALL, den), [record])
    assert last is not None
    assert last.target["rooms"] == ["Kitchen", "Hall"]
    assert not partial


OLD = {"name": "Kitchen", "result": "completed"}


@pytest.mark.parametrize(
    "robot",
    [
        # Saved before a run kept its rooms' settings, or a room of its own name.
        _robot(OLD, STUDY, HALL),
        _robot(KITCHEN, {**HALL, "coverage_setting": "deep"}),
        _robot(KITCHEN, {**KITCHEN, "room_id": "k2"}, HALL),
        _robot(KITCHEN, HALL, areas=[{"name": "Rug", "result": "completed"}]),
    ],
)
def test_a_part_of_a_clean_is_never_offered_as_the_whole(robot) -> None:
    older = _record("2026-10-28T11:00:00Z", "Den", key=_SESSION_KEY[:-1] + b"\x01")
    last, recent, partial = repeat_cleans(
        robot, [_record("2026-10-29T11:00:00Z", "Hall"), older]
    )
    assert last is None
    assert partial
    assert [clean.target["rooms"] for clean in recent] == [["Den"]]


async def test_repeat_refuses_a_part_of_the_last_clean() -> None:
    entry = _entry(idle=True)
    client = entry.runtime_data.session.client
    record = _record("2026-10-29T11:00:00Z", "Hall")
    client.async_get_cleaning_session_records.return_value = (record,)
    area = [{"name": "Rug", "result": "completed"}]
    entry.runtime_data.cleaning_plans.history.repeat_cleans = lambda _, records: (
        repeat_cleans(_robot(KITCHEN, HALL, areas=area), records)
    )
    with pytest.raises(ServiceValidationError) as refused:
        await vacuum.MaticVacuum(entry).async_send_command("redo_last_clean")
    assert refused.value.translation_key == "redo_incomplete_record"
    client.async_redo_clean.assert_not_awaited()


@pytest.mark.parametrize(
    "robot",
    [
        {},
        {"managed_native_sessions": "damaged"},
        # A plan with a custom area, and every room in its record.
        _robot(HALL, areas=[{"name": "Rug", "result": "completed"}]),
        # The skipped room was the only one the record lacks.
        _robot(STUDY, HALL),
        # A run still under way, or one the history no longer keeps.
        {**_robot(KITCHEN, HALL), "run_history": []},
        # Another clean than the run's own.
        {**_robot(KITCHEN, HALL), "managed_native_sessions": {}},
    ],
)
def test_a_record_that_lacks_nothing_is_repeated_by_the_robot(robot) -> None:
    record = _record("2026-10-29T11:00:00Z", "Hall")
    last, recent, partial = repeat_cleans(robot, [record])
    assert last is not None
    assert not partial
    assert recent == [last]
    assert last.target == repeat_target(record)
    assert not last.rooms


def test_a_run_in_several_sessions_is_offered_once_or_by_session() -> None:
    first, second = _SESSION_KEY, _SESSION_KEY[:-1] + b"\x01"
    records = [
        _record("2026-10-29T11:00:00Z", "Kitchen", key=first),
        _record("2026-10-29T12:00:00Z", "Hall", key=second),
    ]
    whole = _robot(KITCHEN, HALL, keys=(first, second))
    _, recent, _ = repeat_cleans(whole, records)
    assert [clean.target["rooms"] for clean in recent] == [["Hall"], ["Kitchen"]]

    den = {**HALL, "name": "Den", "room_id": "d"}
    lost = _robot(KITCHEN, den, HALL, keys=(first, second))
    last, recent, partial = repeat_cleans(lost, records)
    assert last is not None
    assert not partial
    assert recent == [last]
    assert last.target["rooms"] == ["Kitchen", "Den", "Hall"]
    assert last.key == second
