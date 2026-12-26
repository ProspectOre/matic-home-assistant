"""Expand the robot's native weekly schedules into dated runs."""

from __future__ import annotations

from collections.abc import Iterable, Iterator
from datetime import UTC, date, datetime, time, timedelta, tzinfo
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from homeassistant.components.calendar import CalendarEvent
from homeassistant.util import dt as dt_util

from .client import (
    CleaningSchedule,
    EndpointUnsupportedError,
    FloorPlan,
    MaticHermesClient,
    RefillSchedule,
    RobotTelemetry,
    ScheduleKind,
    StoredSchedule,
)

# The robot stores only a start time. A run's real length depends on the
# rooms and the floor, so each occurrence gets a nominal one-hour block.
SCHEDULED_RUN_DURATION = timedelta(hours=1)
_MODE_LABELS = {
    "vacuum": "Vacuum",
    "mop": "Mop",
    "vacuum_and_mop": "Vacuum and mop",
}
WEEKDAY_NUMBERS = {
    "monday": 0,
    "tuesday": 1,
    "wednesday": 2,
    "thursday": 3,
    "friday": 4,
    "saturday": 5,
    "sunday": 6,
}


def schedule_zone(
    schedule: CleaningSchedule | RefillSchedule, robot_zone: str | None
) -> tzinfo:
    """Return the zone the schedule's wall-clock time is written in."""
    for name in (schedule.timezone, robot_zone):
        if not name:
            continue
        try:
            return ZoneInfo(name)
        except ZoneInfoNotFoundError, ValueError:
            continue
    return dt_util.get_default_time_zone()


def schedule_occurrences(
    telemetry: RobotTelemetry,
    floor_plan: FloorPlan | None,
    start: datetime,
    end: datetime,
) -> list[CalendarEvent]:
    """Expand enabled native schedules into runs overlapping start to end."""
    room_names = (
        {room.protocol_id: room.name for room in floor_plan.rooms}
        if floor_plan is not None
        else {}
    )
    events = [
        event
        for schedule in telemetry.schedules
        if schedule.enabled is not False
        and (minute_of_day := schedule.minute_of_day) is not None
        for event in _occurrences(
            schedule,
            minute_of_day,
            schedule_zone(schedule, telemetry.timezone),
            room_names,
            start,
            end,
        )
    ]
    return sorted(events, key=lambda event: event.start_datetime_local.astimezone(UTC))


async def async_refill_schedules(
    client: MaticHermesClient,
) -> tuple[StoredSchedule, ...]:
    """Read the robot's refill schedules; an older robot has none."""
    try:
        return await client.schedules.async_read(ScheduleKind.REFILL)
    except EndpointUnsupportedError:
        return ()


def refill_near(
    refills: Iterable[StoredSchedule],
    robot_zone: str | None,
    now: datetime,
    margin: timedelta,
    *,
    require_known: bool = False,
) -> bool:
    """Return whether a refill is near, optionally holding for unknown timing."""
    first = now - margin
    for stored in refills:
        refill = (
            stored.schedule
            if isinstance(stored.schedule, RefillSchedule)
            else stored.refill_timing
        )
        if refill is None:
            if require_known:
                return True
            continue
        if refill.enabled is False or not refill.weekdays:
            continue
        if refill.minute_of_day is None:
            if require_known:
                return True
            continue
        zone = schedule_zone(refill, robot_zone)
        starts = weekly_starts(
            refill.weekdays,
            refill.minute_of_day,
            zone,
            first.astimezone(zone).date(),
            now + margin + timedelta(microseconds=1),
        )
        if any(begins >= first for begins in starts):
            return True
    return False


def _occurrences(
    schedule: CleaningSchedule,
    minute_of_day: int,
    zone: tzinfo,
    room_names: dict[str, str],
    start: datetime,
    end: datetime,
) -> Iterator[CalendarEvent]:
    summary = schedule.name or "Scheduled cleaning"
    description = _description(schedule, room_names)
    # Aware datetimes sharing a zone compare and subtract by wall clock, which
    # is wrong in the repeated fall-back hour, so all arithmetic runs in UTC.
    start = start.astimezone(UTC)
    first_day = (start - SCHEDULED_RUN_DURATION).astimezone(zone).date()
    for begins in weekly_starts(schedule.weekdays, minute_of_day, zone, first_day, end):
        ends = begins + SCHEDULED_RUN_DURATION
        if ends > start:
            yield CalendarEvent(
                start=begins.astimezone(zone),
                end=ends.astimezone(zone),
                summary=summary,
                description=description,
            )


def weekly_starts(
    weekdays: Iterable[str],
    minute_of_day: int,
    zone: tzinfo,
    first_day: date,
    end: datetime,
) -> Iterator[datetime]:
    """Yield, in UTC, the weekly starts from ``first_day`` on that precede ``end``.

    A start in the spring-forward gap moves past it, and one in the repeated
    fall-back hour happens once, the first time.
    """
    numbers = {WEEKDAY_NUMBERS[name] for name in weekdays}
    at = time(*divmod(minute_of_day, 60))
    end = end.astimezone(UTC)
    day = first_day
    while (begins := datetime.combine(day, at, zone).astimezone(UTC)) < end:
        if day.weekday() in numbers:
            yield begins
        day += timedelta(days=1)


def _description(schedule: CleaningSchedule, room_names: dict[str, str]) -> str | None:
    lines: list[str] = []
    if schedule.cleaning_mode in _MODE_LABELS:
        lines.append(_MODE_LABELS[schedule.cleaning_mode])
    rooms = [
        room_names[room_id] for room_id in schedule.room_ids if room_id in room_names
    ]
    if rooms:
        order = "in this order" if schedule.ordered else "in any order"
        lines.append(f"Rooms {order}: {', '.join(rooms)}")
    return "\n".join(lines) or None
