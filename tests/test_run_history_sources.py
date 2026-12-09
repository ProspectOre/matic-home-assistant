"""Tests for what started a clean and what took a run over, in run history."""

from __future__ import annotations

from custom_components.matic_robot.client.models import (
    CleaningSession,
    CleaningSessionRecord,
)
from custom_components.matic_robot.plan_records import LastRun
from custom_components.matic_robot.run_history import (
    append_run_history,
    history_entries,
    native_entry,
)

STARTED = "2026-10-29T16:00:00+00:00"
ENDED = "2026-10-29T16:40:00+00:00"


def _robot() -> dict:
    return {"run_history": [], "last_run": None}


def _last(**changes) -> LastRun:
    return LastRun.parse(
        {
            "run_id": "run-1",
            "plan_id": "plan",
            "plan_name": "Daily",
            "started_at": STARTED,
            "ended_at": ENDED,
            "outcome": "unverified",
            "reason_code": "partial_native_result",
            **changes,
        }
    )


def _session(**changes) -> CleaningSession:
    values = {
        "started_at": STARTED,
        "ended_at": ENDED,
        "duration_seconds": 2400,
        "rooms": ("Kitchen",),
        "room_durations": (),
        "completed": None,
    }
    return CleaningSession(**{**values, **changes})


def test_native_entry_names_what_the_robot_recorded_as_starting_it() -> None:
    record = CleaningSessionRecord(b"key", _session(initiator="schedule"))
    assert native_entry(record)["started_by"] == "schedule"
    # An older record without a start reason names nothing.
    assert "started_by" not in native_entry(CleaningSessionRecord(b"key", _session()))


def _task(key: bytes, started_at: str, ended_at: str | None, initiator: str | None):
    return CleaningSessionRecord(
        key,
        _session(started_at=started_at, ended_at=ended_at, initiator=initiator),
    )


def test_a_taken_over_run_names_what_started_the_task_that_replaced_it() -> None:
    robot = _robot()
    append_run_history(robot, _last(reason_code="native_task_taken_over"))
    # The run's own mission ended a moment after the run on the robot's
    # clock; the schedule's clean started later and is the one that took over.
    own = _task(b"a", "2026-10-29T16:05:00+00:00", "2026-10-29T16:40:02+00:00", "app")
    schedule = _task(b"b", "2026-10-29T16:39:00+00:00", None, "schedule")
    for native in ([own, schedule], [schedule, own]):
        entries = history_entries(robot, native, manual=lambda plan_id: False)
        run = next(entry for entry in entries if entry["id"] == "run-1")
        assert run["ending"] == "taken_over"
        assert run["taken_over_by"] == "schedule"
        assert [entry.get("started_by") for entry in entries] == [
            "schedule",
            "app",
            None,
        ]

    # When the robot named no source for the task that took over, the run's
    # own mission is not named in its place.
    unnamed = _task(b"c", "2026-10-29T16:39:00+00:00", None, None)
    for native in ([own, unnamed], [unnamed, own]):
        entries = history_entries(robot, native, manual=lambda plan_id: False)
        run = next(entry for entry in entries if entry["id"] == "run-1")
        assert "taken_over_by" not in run

    # A task that began before the run names nothing either.
    earlier = _task(
        b"d", "2026-10-29T15:50:00+00:00", "2026-10-29T17:00:00+00:00", "button"
    )
    entries = history_entries(robot, [unnamed, earlier], manual=lambda plan_id: False)
    run = next(entry for entry in entries if entry["id"] == "run-1")
    assert "taken_over_by" not in run
    assert len(entries) == 3

    # A run that ended another way names nothing, whatever the robot ran next.
    robot = _robot()
    append_run_history(robot, _last())
    entries = history_entries(robot, [schedule], manual=lambda plan_id: False)
    assert all("taken_over_by" not in entry for entry in entries)
