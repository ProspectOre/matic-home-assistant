"""Build and change the weekly schedule events the robot keeps.

A cleaning schedule and a water refill schedule hold their days and time in the
same place. The layouts match encoder samples from the Matic app, and a robot
stored a refill event exactly as it was sent. None built here has been sent to
a robot yet.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from enum import Enum
from uuid import UUID, uuid4

from google.protobuf.message import DecodeError

from .cleaning_goals import decode_cleaning_goals
from .cleaning_schedule import ENABLED, SUGGESTED, WEEKDAYS, decode_weekly
from .commands import (
    CleaningMode,
    CoverageSetting,
    encode_coverage_goals,
    encode_mission_id,
)
from .telemetry_fields import telemetry_bytes, telemetry_fields, telemetry_varint
from .wire import WireField, decode_fields, first_bytes
from .wire_encoding import bytes_field, varint_field, wire_field, wrapped_uuid

# The app gives every refill this long at the sink.
_REFILL_WAIT_SECONDS = 30 * 60
_FIXED32_FIELD_2 = 0x15


@dataclass(frozen=True, slots=True)
class RefillSchedule:
    """One weekly trip to the sink for water."""

    weekdays: tuple[str, ...]
    minute_of_day: int | None
    timezone: str | None
    enabled: bool


@dataclass(frozen=True, slots=True)
class WeeklyTime:
    """The days and the local minute a schedule runs."""

    weekdays: frozenset[str]
    minute_of_day: int

    def __post_init__(self) -> None:
        if not self.weekdays or not self.weekdays <= set(WEEKDAYS):
            raise ValueError("a schedule needs at least one weekday")
        if not 0 <= self.minute_of_day < 24 * 60:
            raise ValueError("a schedule needs a time of day")

    def encode_days(self) -> bytes:
        """Encode one field for each weekday, Monday as 1 to Sunday as 7."""
        return b"".join(
            varint_field(number, 1)
            for number, day in enumerate(WEEKDAYS, start=1)
            if day in self.weekdays
        )

    def encode(self, zone: bytes) -> bytes:
        """Encode the weekly time with this time zone message."""
        time = varint_field(1, self.minute_of_day) + bytes_field(4, zone)
        return bytes_field(1, self.encode_days()) + bytes_field(3, time)


def encode_zone(name: str, utc_offset_seconds: int) -> bytes:
    """Encode a time zone by name, with its offset as a plain signed number."""
    return bytes_field(2, name.encode()) + varint_field(
        3, utc_offset_seconds & ((1 << 64) - 1)
    )


class ScheduleKind(Enum):
    """The two kinds of schedule, each with its own collection and edit channel.

    ``save`` and ``remove`` are the request fields of the edit channel. Only
    cleaning schedules have ``toggle``: it flips the state and can't say which way.
    """

    CLEANING = ("schedule_events", "edit_schedule", 2, 3, 4)
    REFILL = ("sink_summons", "edit_sink_summon_schedule", 1, 2, None)

    def __init__(
        self, collection: str, channel: str, save: int, remove: int, toggle: int | None
    ) -> None:
        self.collection = collection
        self.channel = channel
        self.save = save
        self.remove = remove
        self.toggle = toggle

    def encode_key(self, mission_id: int, event_id: UUID) -> bytes:
        """Encode the key that names a schedule on this floor."""
        return self._key(encode_mission_id(mission_id), wrapped_uuid(str(event_id)))

    def _key(self, mission: bytes, event_id: bytes) -> bytes:
        event = bytes_field(1, event_id)
        if self is ScheduleKind.CLEANING:
            return bytes_field(1, mission) + bytes_field(3, event)
        return bytes_field(1, event) + bytes_field(2, mission)

    def owns(self, key: bytes) -> bool:
        """Whether ``key`` names a schedule of this kind."""
        cleaning = self is ScheduleKind.CLEANING
        try:
            mission = first_bytes(key, 1 if cleaning else 2)
            event_id = first_bytes(first_bytes(key, 3 if cleaning else 1), 1)
            words = [
                (field.number, field.wire_type)
                for field in decode_fields(first_bytes(event_id, 2))
            ]
        except DecodeError:
            return False
        return (
            len(mission) == 5
            and mission[0] == _FIXED32_FIELD_2
            # A UUID word that is zero is left out.
            and words in ([(1, 1), (2, 1)], [(1, 1)], [(2, 1)])
            and key == self._key(mission, event_id)
        )

    def encode_save(self, key: bytes, event: bytes) -> bytes:
        """Encode a request that adds the event or replaces the one stored."""
        return bytes_field(self.save, bytes_field(1, key) + bytes_field(2, event))


def schedule_kind(key: bytes) -> ScheduleKind:
    """Say which kind of schedule ``key`` names, or raise ``ValueError``."""
    for kind in ScheduleKind:
        if kind.owns(key):
            return kind
    raise ValueError("not a schedule key")


def encode_cleaning_event(
    *,
    name: str,
    weekly: WeeklyTime,
    zone: bytes,
    partition_id: str,
    region_ids: Sequence[str],
    cleaning_mode: CleaningMode,
    coverage_setting: CoverageSetting,
    goal_id_factory: Callable[[], UUID] = uuid4,
) -> bytes:
    """Encode a cleaning schedule that is on and cleans its rooms in any order."""
    goals = encode_coverage_goals(
        partition_id=partition_id,
        rooms=[(region, coverage_setting, cleaning_mode) for region in region_ids],
        ordered=False,
        command_id_factory=goal_id_factory,
    )
    return (
        bytes_field(1, weekly.encode(zone))
        + bytes_field(2, name.encode())
        + varint_field(3, 1)
        + bytes_field(7, goals)
        + bytes_field(8, b"")
    )


def encode_refill_event(weekly: WeeklyTime, zone: bytes) -> bytes:
    """Encode a refill schedule that is on."""
    return (
        bytes_field(1, weekly.encode(zone))
        + bytes_field(4, varint_field(1, _REFILL_WAIT_SECONDS))
        + varint_field(6, 1)
    )


def decode_refill_schedule(event: bytes) -> RefillSchedule | None:
    """Decode a refill schedule, or None for one with anything unknown in it."""
    try:
        fields = telemetry_fields(event)
        weekdays, minute_of_day, timezone = decode_weekly(event)
        telemetry_varint(telemetry_bytes(event, 4), 1)
        enabled = telemetry_varint(event, 6)
    except DecodeError:
        return None
    if [field.number for field in fields] != [1, 4, 6] or enabled not in (0, 1):
        return None
    return RefillSchedule(weekdays, minute_of_day, timezone, bool(enabled))


def decode_refill_timing(event: bytes) -> RefillSchedule | None:
    """Read timing without granting permission to edit an unfamiliar event."""

    def single(fields: tuple[WireField, ...], number: int, wire_type: int) -> WireField:
        matches = [field for field in fields if field.number == number]
        if len(matches) != 1 or matches[0].wire_type != wire_type:
            raise DecodeError("missing or ambiguous refill timing")
        return matches[0]

    try:
        fields = telemetry_fields(event)
        weekly = single(fields, 1, 2).value
        enabled = single(fields, 6, 0).value
        assert isinstance(weekly, bytes)
        assert isinstance(enabled, int)
        if enabled not in (0, 1):
            return None
        if not enabled:
            return RefillSchedule((), None, None, False)
        weekly_fields = telemetry_fields(weekly)
        days = single(weekly_fields, 1, 2).value
        assert isinstance(days, bytes)
        day_fields = telemetry_fields(days)
        for number in range(1, 8):
            markers = [field for field in day_fields if field.number == number]
            if len(markers) > 1 or any(
                field.wire_type != 0 or field.value not in (0, 1) for field in markers
            ):
                return None
        if not any(
            field.number in range(1, 8) and field.value == 1 for field in day_fields
        ):
            return RefillSchedule((), None, None, True)
        clock = single(weekly_fields, 3, 2).value
        assert isinstance(clock, bytes)
        minute = single(telemetry_fields(clock), 1, 0).value
        assert isinstance(minute, int)
        if not 0 <= minute < 1440:
            return None
        weekdays, minute_of_day, timezone = decode_weekly(event)
    except DecodeError:
        return None
    return RefillSchedule(weekdays, minute_of_day, timezone, bool(enabled))


def with_weekly_time(event: bytes, weekly: WeeklyTime) -> bytes:
    """Move an event to other days or another time and leave the rest as it is."""
    stored = telemetry_bytes(event, 1)
    time = _replaced(telemetry_bytes(stored, 3), {1: weekly.minute_of_day})
    return _replaced(event, {1: _replaced(stored, {1: weekly.encode_days(), 3: time})})


def with_name(event: bytes, name: str) -> bytes:
    """Rename an event that has a name and leave the rest as it is."""
    return _replaced(event, {2: name.encode()})


def with_cleaning(
    event: bytes,
    *,
    partition_id: str,
    region_ids: Sequence[str],
    cleaning_mode: CleaningMode,
    coverage_setting: CoverageSetting,
) -> bytes:
    """Give a cleaning event other rooms of its floor, or clean them another way."""
    goals = decode_cleaning_goals(event)
    if goals is None or UUID(goals.partition_id) != UUID(partition_id):
        raise DecodeError("the schedule's rooms are not known")
    return _replaced(
        event, {7: goals.changed(region_ids, cleaning_mode, coverage_setting)}
    )


def with_suggestion_used(event: bytes) -> bytes:
    """Turn a suggested cleaning event on and leave the rest as it is.

    It becomes the event of a schedule that was added switched on.
    """
    fields = _app_fields(event)
    if [field.number for field in fields].count(SUGGESTED) != 1:
        raise DecodeError("the schedule is not a suggestion")
    kept = [field for field in fields if field.number not in (3, SUGGESTED)]
    used = [*kept, WireField(3, 0, 1), WireField(ENABLED, 2, b"")]
    return b"".join(wire_field(f) for f in sorted(used, key=lambda f: f.number))


def with_refill_enabled(event: bytes, enabled: bool) -> bytes:
    """Turn a refill event on or off and leave the rest as it is."""
    return _replaced(event, {6: int(enabled)})


def _app_fields(message: bytes) -> tuple[WireField, ...]:
    """Read a message whose fields give back exactly its bytes."""
    fields = decode_fields(message)
    if b"".join(wire_field(field) for field in fields) != message:
        raise DecodeError("the message is not written as the app writes it")
    return fields


def _replaced(message: bytes, values: Mapping[int, bytes | int]) -> bytes:
    """Replace fields the message holds once; keep every other byte."""
    fields = _app_fields(message)
    for number in values:
        if [field.number for field in fields].count(number) != 1:
            raise DecodeError(f"protobuf field {number} is not there once")
    return b"".join(
        wire_field(
            WireField(field.number, field.wire_type, values[field.number])
            if field.number in values
            else field
        )
        for field in fields
    )
