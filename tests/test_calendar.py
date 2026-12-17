"""Native schedule calendar."""

from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from unittest.mock import patch
from zoneinfo import ZoneInfo

from homeassistant.util import dt as dt_util

from custom_components.matic_robot import calendar as calendar_platform
from custom_components.matic_robot.calendar import MaticScheduleCalendar
from custom_components.matic_robot.client.models import (
    CleaningSchedule,
    FloorPlan,
    RobotTelemetry,
)
from custom_components.matic_robot.native_schedules import (
    SCHEDULED_RUN_DURATION,
    schedule_occurrences,
    schedule_zone,
)
from tests.test_entities import _entry, _floor_plan

LOS_ANGELES = ZoneInfo("America/Los_Angeles")


def _schedule(**changes: object) -> CleaningSchedule:
    schedule = CleaningSchedule(
        name="Morning",
        weekdays=("monday", "thursday"),
        minute_of_day=510,
        timezone="America/Los_Angeles",
        ordered=True,
        enabled=True,
        room_ids=("protocol-2", "protocol-1"),
        cleaning_mode="vacuum_and_mop",
    )
    return replace(schedule, **changes)  # type: ignore[arg-type]


def _with(
    *schedules: CleaningSchedule, timezone: str | None = "Etc/UTC"
) -> tuple[RobotTelemetry, FloorPlan]:
    """Return the telemetry and floor plan a schedule expansion reads."""
    return (
        RobotTelemetry(schedules=schedules, timezone=timezone),
        _floor_plan(),
    )


def test_weekly_schedule_expands_in_its_own_zone_across_dst() -> None:
    # US daylight saving time ends on Sunday 2026-11-01.
    events = schedule_occurrences(
        *_with(_schedule()),
        datetime(2026, 10, 26, tzinfo=UTC),
        datetime(2026, 11, 6, tzinfo=UTC),
    )

    assert [event.start for event in events] == [
        datetime(2026, 10, 26, 8, 30, tzinfo=LOS_ANGELES),
        datetime(2026, 10, 29, 8, 30, tzinfo=LOS_ANGELES),
        datetime(2026, 11, 2, 8, 30, tzinfo=LOS_ANGELES),
        datetime(2026, 11, 5, 8, 30, tzinfo=LOS_ANGELES),
    ]
    assert events[0].start.utcoffset() == timedelta(hours=-7)
    assert events[2].start.utcoffset() == timedelta(hours=-8)
    assert all(event.end - event.start == SCHEDULED_RUN_DURATION for event in events)
    assert events[0].summary == "Morning"
    assert events[0].description == (
        "Vacuum and mop\nRooms in this order: Study, Kitchen"
    )


def test_window_includes_a_run_already_under_way_and_excludes_the_edges() -> None:
    begins = datetime(2026, 10, 26, 8, 30, tzinfo=LOS_ANGELES)
    state = _with(_schedule(weekdays=("monday",)))

    assert [
        event.start
        for event in schedule_occurrences(
            *state, begins + timedelta(minutes=30), begins + timedelta(hours=2)
        )
    ] == [begins]
    assert (
        schedule_occurrences(
            *state, begins + SCHEDULED_RUN_DURATION, begins + timedelta(hours=2)
        )
        == []
    )
    assert schedule_occurrences(*state, begins - timedelta(hours=1), begins) == []


def test_disabled_and_timeless_schedules_are_skipped() -> None:
    state = _with(
        _schedule(name="Off", enabled=False),
        _schedule(name="No time", minute_of_day=None),
        _schedule(name=None, enabled=None, weekdays=("monday",)),
    )

    events = schedule_occurrences(
        *state,
        datetime(2026, 10, 26, tzinfo=LOS_ANGELES),
        datetime(2026, 10, 27, tzinfo=LOS_ANGELES),
    )

    assert [event.summary for event in events] == ["Scheduled cleaning"]


def test_events_from_several_schedules_are_sorted_by_start() -> None:
    state = _with(
        _schedule(name="Evening", minute_of_day=1200, weekdays=("monday",)),
        _schedule(name="Morning", weekdays=("monday",)),
    )

    events = schedule_occurrences(
        *state,
        datetime(2026, 10, 26, tzinfo=LOS_ANGELES),
        datetime(2026, 10, 27, tzinfo=LOS_ANGELES),
    )

    assert [event.summary for event in events] == ["Morning", "Evening"]


def test_description_names_the_mode_and_only_known_rooms() -> None:
    window = (
        datetime(2026, 10, 26, tzinfo=LOS_ANGELES),
        datetime(2026, 10, 27, tzinfo=LOS_ANGELES),
    )

    def description(state: tuple[RobotTelemetry, FloorPlan | None]) -> str | None:
        return schedule_occurrences(*state, *window)[0].description

    monday = _schedule(weekdays=("monday",), cleaning_mode=None)
    unordered = replace(monday, ordered=False, room_ids=("protocol-1", "missing"))

    assert description(_with(unordered)) == "Rooms in any order: Kitchen"
    assert description(_with(replace(monday, cleaning_mode="mop"))) == (
        "Mop\nRooms in this order: Study, Kitchen"
    )
    assert (
        description(
            _with(replace(monday, room_ids=("missing",), cleaning_mode="vacuum"))
        )
        == "Vacuum"
    )
    assert description(_with(replace(monday, room_ids=("missing",)))) is None
    assert description((_with(monday)[0], None)) is None
    assert description(_with(replace(monday, cleaning_mode="unknown"))) == (
        "Rooms in this order: Study, Kitchen"
    )


def test_zone_falls_back_to_the_robot_then_home_assistant() -> None:
    assert schedule_zone(_schedule(), "Etc/UTC") == LOS_ANGELES
    assert schedule_zone(_schedule(timezone=None), "Europe/Berlin") == ZoneInfo(
        "Europe/Berlin"
    )
    assert schedule_zone(_schedule(timezone="Not/A_Zone"), "../etc") == (
        dt_util.get_default_time_zone()
    )
    assert schedule_zone(_schedule(timezone=None), None) == (
        dt_util.get_default_time_zone()
    )


async def test_setup_adds_one_read_only_calendar(hass) -> None:
    added: list[object] = []

    await calendar_platform.async_setup_entry(hass, _entry(), added.extend)

    assert len(added) == 1
    entity = added[0]
    assert isinstance(entity, MaticScheduleCalendar)
    assert entity.unique_id == "synthetic-serial_native_schedules"
    assert not entity.supported_features
    assert {"message", "start_time", "end_time"} <= entity._unrecorded_attributes


async def test_entity_reports_the_next_run_and_window_events(hass) -> None:
    entry = _entry()
    entry.runtime_data.session.telemetry.set(
        _with(_schedule(weekdays=("thursday",)))[0]
    )
    entity = MaticScheduleCalendar(entry)
    now = datetime(2026, 10, 27, 12, tzinfo=LOS_ANGELES)

    with patch.object(dt_util, "now", return_value=now):
        upcoming = entity.event

    assert upcoming is not None
    assert upcoming.start == datetime(2026, 10, 29, 8, 30, tzinfo=LOS_ANGELES)
    events = await entity.async_get_events(hass, now, now + timedelta(days=14))
    assert len(events) == 2

    entry.runtime_data.session.telemetry.set(_with()[0])
    with patch.object(dt_util, "now", return_value=now):
        assert entity.event is None
        assert entity.extra_state_attributes == {
            "matic_entry_id": "entry",
            "matic_detail": "schedules",
            "matic_next_run": None,
        }


def test_next_run_skips_the_run_under_way() -> None:
    entry = _entry()
    entry.runtime_data.session.telemetry.set(
        _with(
            _schedule(name="Early", weekdays=("thursday",), room_ids=()),
            _schedule(name="Late", weekdays=("thursday",), minute_of_day=555),
        )[0]
    )
    entity = MaticScheduleCalendar(entry)
    # 08:45, during Early's nominal hour and before Late at 09:15.
    now = datetime(2026, 10, 29, 8, 45, tzinfo=LOS_ANGELES)

    with patch.object(dt_util, "now", return_value=now):
        current = entity.event
        attributes = entity.extra_state_attributes

    assert current is not None and current.summary == "Early"
    next_run = attributes["matic_next_run"]
    assert isinstance(next_run, dict)
    assert next_run["name"] == "Late"
    assert datetime.fromisoformat(next_run["start"]) == datetime(
        2026, 10, 29, 9, 15, tzinfo=LOS_ANGELES
    )
    assert next_run["description"] == (
        "Vacuum and mop\nRooms in this order: Study, Kitchen"
    )


def test_runs_in_dst_transition_hours_last_one_elapsed_hour() -> None:
    utc = ZoneInfo("UTC")
    fall_back = schedule_occurrences(
        *_with(_schedule(minute_of_day=90, weekdays=("sunday",))),
        datetime(2026, 11, 1, tzinfo=LOS_ANGELES),
        datetime(2026, 11, 2, tzinfo=LOS_ANGELES),
    )
    spring_forward = schedule_occurrences(
        *_with(_schedule(minute_of_day=150, weekdays=("sunday",))),
        datetime(2026, 3, 8, tzinfo=LOS_ANGELES),
        datetime(2026, 3, 9, tzinfo=LOS_ANGELES),
    )

    assert [
        (event.start.astimezone(utc), event.end.astimezone(utc))
        for event in fall_back + spring_forward
    ] == [
        (
            datetime(2026, 11, 1, 8, 30, tzinfo=utc),
            datetime(2026, 11, 1, 9, 30, tzinfo=utc),
        ),
        (
            datetime(2026, 3, 8, 10, 30, tzinfo=utc),
            datetime(2026, 3, 8, 11, 30, tzinfo=utc),
        ),
    ]
    assert spring_forward[0].start.hour == 3


def test_a_run_in_the_repeated_hour_overlaps_a_window_starting_inside_it() -> None:
    state = _with(_schedule(minute_of_day=90, weekdays=("sunday",)))
    # 01:45 PDT, before the clocks fall back; the 01:30 PDT run ends at
    # 01:30 PST, 45 minutes later.
    window_start = datetime(2026, 11, 1, 1, 45, tzinfo=LOS_ANGELES)

    events = schedule_occurrences(
        *state, window_start, datetime(2026, 11, 1, 3, tzinfo=LOS_ANGELES)
    )

    assert len(events) == 1
    assert events[0].start.astimezone(ZoneInfo("UTC")) == datetime(
        2026, 11, 1, 8, 30, tzinfo=ZoneInfo("UTC")
    )
