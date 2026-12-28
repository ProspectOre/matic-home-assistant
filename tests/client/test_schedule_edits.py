"""Cleaning schedule edits: their bytes, and when none is sent."""

from __future__ import annotations

import hashlib
from itertools import count
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
from google.protobuf.message import DecodeError

from custom_components.matic_robot.client import (
    CleaningMode,
    CoverageSetting,
    MaticError,
    MaticHermesClient,
    ScheduleChangedError,
    WeeklyTime,
    commands,
    encode_cleaning_event,
    encode_refill_event,
    encode_zone,
    schedule_messages,
)
from custom_components.matic_robot.client.cleaning_goals import (
    decode_cleaning_goals,
)
from custom_components.matic_robot.client.models import HermesCollectionEntry
from custom_components.matic_robot.client.schedule_messages import (
    RefillSchedule,
    ScheduleKind,
    decode_refill_schedule,
    schedule_kind,
    with_cleaning,
    with_name,
    with_refill_enabled,
    with_suggestion_used,
    with_weekly_time,
)
from custom_components.matic_robot.client.wire_encoding import fixed64_field
from tests.wire_builders import _bfield, _vfield

# Mission 42, event 00000000-0000-0000-0000-000000000007.
KEY = bytes.fromhex("0a05152a0000001a0d0a0b1209110700000000000000")
REFILL_KEY = bytes.fromhex("0a0d0a0b12091107000000000000001205152a000000")
MONDAY_AT_8 = WeeklyTime(frozenset({"monday"}), 480)
PACIFIC = encode_zone("America/Los_Angeles", -28800)


def _hash(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()


@pytest.fixture
def sample_ids(monkeypatch: pytest.MonkeyPatch) -> None:
    """Encode IDs as the samples hold them.

    Theirs have a first half of zero, which the app leaves out. Real IDs are
    random, so the integration's encoder has no case for it.
    """

    def wrapped(value: str) -> bytes:
        high, low = divmod(UUID(value).int, 1 << 64)
        first = fixed64_field(1, high) if high else b""
        return _bfield(2, first + fixed64_field(2, low))

    monkeypatch.setattr(commands, "_wrapped_uuid", wrapped)
    monkeypatch.setattr(schedule_messages, "wrapped_uuid", wrapped)


def test_keys_match_the_encoder_samples(sample_ids: None) -> None:
    assert ScheduleKind.CLEANING.encode_key(42, UUID(int=7)) == KEY
    assert ScheduleKind.REFILL.encode_key(42, UUID(int=7)) == REFILL_KEY
    assert schedule_kind(KEY) is ScheduleKind.CLEANING
    assert schedule_kind(REFILL_KEY) is ScheduleKind.REFILL


@pytest.mark.parametrize(
    ("mode", "setting", "size", "digest"),
    [
        (
            CleaningMode.VACUUM,
            CoverageSetting.QUICK,
            669,
            "e2e40da679d77e49f6b76ef656c7aa1abb7411b42888b139812d94ede4bb5f28",
        ),
        (
            CleaningMode.BOTH,
            CoverageSetting.STANDARD,
            973,
            "aa0ca31b1e4235cbafebc010702858820a6322be08bf70a14dc442229bbeb891",
        ),
    ],
)
def test_a_new_cleaning_schedule_matches_the_encoder_sample(
    sample_ids: None,
    mode: CleaningMode,
    setting: CoverageSetting,
    size: int,
    digest: str,
) -> None:
    goals = (UUID(f"00000000-0000-4000-8000-{number:012x}") for number in count(1))
    event = encode_cleaning_event(
        name="Test",
        weekly=MONDAY_AT_8,
        zone=_bfield(2, b"UTC"),
        partition_id=str(UUID(int=8)),
        region_ids=[str(UUID(int=9))],
        cleaning_mode=mode,
        coverage_setting=setting,
        goal_id_factory=lambda: next(goals),
    )
    sent = ScheduleKind.CLEANING.encode_save(KEY, event)
    assert (len(sent), _hash(sent)) == (size, digest)


def test_a_new_refill_schedule_matches_the_encoder_sample() -> None:
    event = encode_refill_event(MONDAY_AT_8, PACIFIC)
    assert ScheduleKind.REFILL.encode_save(REFILL_KEY, event).hex() == (
        "0a4e0a160a0d0a0b12091107000000000000001205152a00000012340a2b0a0208011a2508"
        "e00322201213416d65726963612f4c6f735f416e67656c657318809ffeffffffffffff01"
        "220308880e3001"
    )


def test_a_refill_schedule_reads_back_as_a_robot_stored_it() -> None:
    """A test schedule made in the app; the robot gave only sizes and hashes."""
    weekly = WeeklyTime(frozenset({"sunday", "monday"}), 15 * 60 + 25)
    event = encode_refill_event(weekly, encode_zone("America/Los_Angeles", -25200))
    assert (len(event), _hash(event)) == (
        54,
        "1761a3af5af69263a26b655303ce554bc2437485b66cb89c905c96fd3adc3be7",
    )
    off = with_refill_enabled(event, False)
    assert _hash(off) == (
        "3aa17280132c36642f6667635a4b80badab254846eb7e0cf36bd460cf78e1381"
    )
    sunday = with_weekly_time(off, WeeklyTime(frozenset({"sunday"}), 925))
    assert (len(sunday), _hash(sunday)) == (
        52,
        "ee2f894d0b11ed70ec677e9c2efda614a08241ddead579561230d1792012b91e",
    )
    assert decode_refill_schedule(sunday) == RefillSchedule(
        ("sunday",), 925, "America/Los_Angeles", False
    )


@pytest.mark.parametrize(
    "event",
    [
        b"\xff",
        encode_refill_event(MONDAY_AT_8, PACIFIC) + _vfield(7, 1),
        encode_refill_event(MONDAY_AT_8, PACIFIC)[:-1] + b"\x02",
    ],
)
def test_a_refill_with_anything_unknown_is_not_read(event: bytes) -> None:
    assert decode_refill_schedule(event) is None


def test_moving_a_schedule_keeps_every_other_byte() -> None:
    event = encode_refill_event(MONDAY_AT_8, PACIFIC)
    extra = _bfield(11, b"later version") + b"\x65\x00\x00\x00\x01"
    moved = with_weekly_time(event + extra, WeeklyTime(frozenset({"friday"}), 0))
    assert moved == (
        encode_refill_event(WeeklyTime(frozenset({"friday"}), 0), PACIFIC) + extra
    )
    with pytest.raises(DecodeError, match="not there once"):
        with_refill_enabled(event + _vfield(6, 1), False)
    # The same number written with a spare byte.
    with pytest.raises(DecodeError, match="as the app writes it"):
        with_refill_enabled(event[:-1] + b"\x81\x00", False)


PLAN, KITCHEN, HALL, DEN = (str(UUID(int=(n << 64) + n)) for n in range(1, 5))


def _cleaning_event(
    rooms: list[str],
    mode: CleaningMode = CleaningMode.BOTH,
    setting: CoverageSetting = CoverageSetting.QUICK,
) -> bytes:
    return encode_cleaning_event(
        name="Test",
        weekly=MONDAY_AT_8,
        zone=PACIFIC,
        partition_id=PLAN,
        region_ids=rooms,
        cleaning_mode=mode,
        coverage_setting=setting,
    )


@pytest.mark.parametrize("mode", CleaningMode)
@pytest.mark.parametrize("setting", CoverageSetting)
def test_rooms_and_settings_read_back(
    mode: CleaningMode, setting: CoverageSetting
) -> None:
    goals = decode_cleaning_goals(_cleaning_event([KITCHEN, HALL], mode, setting))
    assert goals is not None
    assert (goals.partition_id, goals.region_ids) == (PLAN, (KITCHEN, HALL))
    if mode is CleaningMode.MOP:
        setting = CoverageSetting.STANDARD
    assert (goals.cleaning_mode, goals.coverage_setting) == (mode, setting)
    assert goals.ordered is False


def test_changing_rooms_keeps_the_goals_of_those_that_stay() -> None:
    event = _cleaning_event([KITCHEN, HALL])
    before = decode_cleaning_goals(event)
    assert before is not None

    def change(rooms: list[str], mode: CleaningMode, setting: CoverageSetting) -> bytes:
        return with_cleaning(
            event,
            partition_id=PLAN,
            region_ids=rooms,
            cleaning_mode=mode,
            coverage_setting=setting,
        )

    same = (CleaningMode.BOTH, CoverageSetting.QUICK)
    # The order the person ticked them in doesn't reorder what is stored.
    assert change([HALL, KITCHEN], *same) == event
    after = decode_cleaning_goals(change([DEN, HALL], *same))
    assert after is not None
    assert after.region_ids == (HALL, DEN)
    assert after.stored[HALL] == before.stored[HALL]
    vacuum = decode_cleaning_goals(
        change([HALL], CleaningMode.VACUUM, CoverageSetting.HEAVY_DUTY)
    )
    assert vacuum is not None
    assert (vacuum.cleaning_mode, vacuum.coverage_setting) == (
        CleaningMode.VACUUM,
        CoverageSetting.HEAVY_DUTY,
    )
    assert with_name(event, "Later") == event.replace(b"\x04Test", b"\x05Later")


@pytest.mark.parametrize("mode", CleaningMode)
def test_a_setting_the_robot_stores_as_3_is_read_and_sent_as_it_was(
    mode: CleaningMode,
) -> None:
    """Heavy duty vacuuming, and Standard mopping with double-pass on."""
    sent = _cleaning_event([KITCHEN, HALL], mode, CoverageSetting.HEAVY_DUTY)
    stored = sent.replace(b"\x1a\x08\x08\x00", b"\x1a\x08\x08\x03")
    stored = stored.replace(b"\x1a\x08\x08\x01", b"\x1a\x08\x08\x03")
    assert stored != sent
    goals, before = decode_cleaning_goals(stored), decode_cleaning_goals(sent)
    assert goals is not None and before is not None
    assert goals == before
    assert goals.stored == before.stored


def test_an_ordered_schedule_stays_ordered() -> None:
    first = commands.encode_coverage_goals(
        partition_id=PLAN,
        rooms=[(KITCHEN, CoverageSetting.STANDARD, CleaningMode.MOP)],
        ordered=True,
    )
    ordered = decode_cleaning_goals(_bfield(7, first))
    assert ordered is not None
    changed = ordered.changed([HALL, KITCHEN], CleaningMode.MOP, CoverageSetting.QUICK)
    assert changed.startswith(first)
    after = decode_cleaning_goals(_bfield(7, changed))
    assert after is not None
    assert (after.ordered, after.region_ids) == (True, (KITCHEN, HALL))


def _goals(event: bytes) -> bytes:
    goals = decode_cleaning_goals(event)
    assert goals is not None
    return b"".join(goals.stored.values())


@pytest.mark.parametrize(
    "goals",
    [
        b"",
        b"\xff",
        _vfield(2, 1),
        _bfield(2, b""),
        # Something new beside the goals, and rooms cleaned in different ways.
        _goals(_cleaning_event([KITCHEN])) + _bfield(3, b"new"),
        _goals(_cleaning_event([KITCHEN]))
        + _goals(_cleaning_event([HALL], CleaningMode.MOP)),
        # Rooms of two floor plans.
        _goals(_cleaning_event([KITCHEN]))
        + commands.encode_coverage_goals(
            partition_id=DEN,
            rooms=[(HALL, CoverageSetting.QUICK, CleaningMode.BOTH)],
            ordered=False,
        ),
    ],
    ids=["none", "garbled", "number", "empty", "extra field", "two ways", "two plans"],
)
def test_goals_that_do_not_encode_the_same_are_not_changed(goals: bytes) -> None:
    event = _bfield(7, goals)
    with pytest.raises(DecodeError, match="rooms are not known"):
        with_cleaning(
            event,
            partition_id=PLAN,
            region_ids=[KITCHEN],
            cleaning_mode=CleaningMode.MOP,
            coverage_setting=CoverageSetting.QUICK,
        )


@pytest.mark.parametrize(
    ("days", "minute"), [((), 1), (("someday",), 1), (("monday",), 1440)]
)
def test_a_schedule_needs_a_day_and_a_time(days: tuple[str, ...], minute: int) -> None:
    with pytest.raises(ValueError, match="a schedule needs"):
        WeeklyTime(frozenset(days), minute)


@pytest.mark.parametrize(
    "key",
    [
        b"",
        b"morning",
        KEY[:7],
        KEY[7:],
        KEY + _vfield(4, 1),
        # A mission ID that isn't a fixed32, and an event ID without words.
        _bfield(1, _vfield(2, 42)) + KEY[7:],
        KEY[:7] + _bfield(3, _bfield(1, _bfield(2, b""))),
    ],
)
def test_an_unknown_key_is_never_sent(key: bytes) -> None:
    with pytest.raises(ValueError, match="not a schedule key"):
        schedule_kind(key)


async def test_only_nameable_schedules_with_a_known_state_change() -> None:
    weekly = _bfield(1, _vfield(1, 1)) + _bfield(3, _vfield(1, 480))
    unknown = _bfield(1, weekly) + _bfield(8, b"") + _bfield(9, b"")
    client = MaticHermesClient("robot.invalid", 16320)
    client.async_get_tracked_collection_entries = AsyncMock(
        return_value=(
            HermesCollectionEntry(b"other", unknown),
            HermesCollectionEntry(b"garbled", b"\xff"),
            HermesCollectionEntry(KEY, unknown),
        )
    )
    # One the robot can't be asked for by name is still listed.
    unnamed, stored = await client.schedules.async_read(ScheduleKind.CLEANING)
    assert (unnamed.key, unnamed.editable) == (b"other", False)
    assert (stored.key, stored.enabled, stored.editable) == (KEY, None, False)

    client._connection._async_send_channel_payload = AsyncMock()
    with pytest.raises(ScheduleChangedError):
        await client.schedules.async_set_enabled(KEY, stored.revision, True)
    client._connection._async_send_channel_payload.assert_not_awaited()


async def test_an_event_written_another_way_is_left_alone() -> None:
    event = encode_refill_event(MONDAY_AT_8, PACIFIC)
    client = MaticHermesClient("robot.invalid", 16320)
    client._connection._async_send_channel_payload = AsyncMock()

    async def refused(stored_event: bytes, error: type[MaticError]) -> None:
        client.async_get_tracked_collection_entries = AsyncMock(
            return_value=(HermesCollectionEntry(REFILL_KEY, stored_event),)
        )
        (stored,) = await client.schedules.async_read(ScheduleKind.REFILL)
        with pytest.raises(error):
            await client.schedules.async_set_enabled(REFILL_KEY, stored.revision, False)

    await refused(event[:-1] + b"\x81\x00", MaticError)
    # One holding a field this version doesn't know.
    await refused(event + _vfield(7, 1), ScheduleChangedError)
    client._connection._async_send_channel_payload.assert_not_awaited()


async def test_a_suggestion_is_used_by_the_flip_or_a_changed_save() -> None:
    """The app flips one on. A change saves it as a schedule added switched on."""
    added = encode_cleaning_event(
        name="Morning",
        weekly=MONDAY_AT_8,
        zone=PACIFIC,
        partition_id=str(UUID(int=1)),
        region_ids=[str(UUID(int=7))],
        cleaning_mode=CleaningMode.VACUUM,
        coverage_setting=CoverageSetting.QUICK,
    )
    # The older flag (field 3) is left out while a schedule is off. Field 11 is
    # one this version doesn't read.
    state = _vfield(3, 1)
    head, tail = added.split(state, 1)
    suggested = head + tail.removesuffix(b"\x42\x00") + _bfield(10, b"") + b"\x58\x01"
    client = MaticHermesClient("robot.invalid", 16320)
    held = {KEY: suggested}
    sent = []

    async def entries(_name: str, **_kwargs: object) -> tuple[object, ...]:
        return tuple(HermesCollectionEntry(*item) for item in held.items())

    async def send(channel: str, payload: bytes, *, before_send) -> None:
        await before_send()
        sent.append((channel, payload))
        held[KEY] = added + b"\x58\x01"

    client.async_get_tracked_collection_entries = entries
    client._connection._async_send_channel_payload = AsyncMock(side_effect=send)
    (stored,) = await client.schedules.async_read(ScheduleKind.CLEANING)
    assert (stored.enabled, stored.suggested, stored.editable) == (False, True, True)

    # It is off already.
    await client.schedules.async_set_enabled(KEY, stored.revision, False)
    assert sent == []

    await client.schedules.async_set_enabled(KEY, stored.revision, True)
    assert sent.pop() == ("edit_schedule", _bfield(4, KEY))
    (used,) = await client.schedules.async_read(ScheduleKind.CLEANING)
    assert (used.enabled, used.suggested) == (True, False)

    held[KEY] = suggested
    await client.schedules.async_change(KEY, stored.revision, lambda event: event)
    save = ScheduleKind.CLEANING.encode_save(KEY, added + b"\x58\x01")
    assert sent == [("edit_schedule", save)]


def test_only_one_suggestion_marker_is_used() -> None:
    marker = _bfield(10, b"")
    for event in (_bfield(8, b""), marker + marker):
        with pytest.raises(DecodeError, match="not a suggestion"):
            with_suggestion_used(event)
