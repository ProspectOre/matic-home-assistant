"""Tests for what started a clean and what took a run over, in run history."""

from __future__ import annotations

from uuid import UUID

import pytest

from custom_components.matic_robot.client import native_session_hash
from custom_components.matic_robot.client.models import (
    CleaningSession,
    CleaningSessionRecord,
)
from custom_components.matic_robot.plan_records import LastRun
from custom_components.matic_robot.run_history import (
    append_run_history,
    history_entries,
    managed_entry,
    native_entry,
    native_run_id,
)
from tests.client.test_coverage_receipts import history_key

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


@pytest.mark.parametrize(
    ("results", "ending"),
    [
        (["unreachable"], "not_cleaned"),
        (["interrupted", "skipped"], "not_cleaned"),
        (["unreachable", "completed"], "finished"),
        (["unreachable", "partial"], "finished"),
        (["skipped"], "finished"),
        ([], "finished"),
    ],
)
def test_a_plan_that_cleaned_nothing_never_reads_as_finished(results, ending) -> None:
    items = [{"name": "A", "result": result} for result in results]
    run = {"run_id": "r", "outcome": "completed", "rooms": items[:1]}
    entry = managed_entry({**run, "areas": items[1:]}, manual=False)
    outcome = "finished" if ending == "finished" else "not_finished"
    assert (entry["ending"], entry["outcome"]) == (ending, outcome)


def test_native_entry_says_a_clean_did_nothing() -> None:
    def shown(**changes) -> tuple[str, str]:
        session = _session(rooms=(), **changes)
        entry = native_entry(CleaningSessionRecord(b"key", session))
        return entry["outcome"], entry["ending"]

    given_up = {"completed": False, "completion_kind": "not_started"}
    # The robot records giving up as it records a Stop.
    assert shown(stop_reason="finished", **given_up) == ("not_finished", "not_cleaned")
    assert shown(stop_reason="stopped", **given_up) == ("not_finished", "not_cleaned")
    assert shown(stop_reason="finished") == ("unknown", "finished")
    part = {"completed": False, "completion_kind": "incomplete"}
    assert shown(stop_reason="stopped", **part) == ("not_finished", "stopped")


def test_native_entry_names_what_the_robot_recorded_as_starting_it() -> None:
    record = CleaningSessionRecord(b"key", _session(initiator="schedule"))
    assert native_entry(record)["started_by"] == "schedule"
    # An older record without a start reason names nothing.
    assert "started_by" not in native_entry(CleaningSessionRecord(b"key", _session()))


def test_a_clean_home_assistant_sent_is_never_listed_as_the_apps() -> None:
    claims = {native_session_hash(OWN): {"at": "2026-10-29T16:05:00+00:00"}}
    robot = {**_robot(), "managed_native_sessions": claims}
    # The robot records both as the app's; only the ID tells them apart.
    other = _task(APP, "2026-10-29T18:00:00+00:00", None, "app")
    entries = history_entries(robot, [_OWN, other], manual=lambda plan_id: False)
    assert [entry["started_by"] for entry in entries] == ["app", "home_assistant"]


OWN, APP, SCHEDULE, EARLIER = (history_key(UUID(int=n)) for n in (1, 2, 3, 4))


def _task(key: bytes, started_at: str, ended_at: str | None, initiator: str | None):
    return CleaningSessionRecord(
        key,
        _session(started_at=started_at, ended_at=ended_at, initiator=initiator),
    )


def _taken_over(session_hash: object = native_session_hash(OWN)) -> dict:
    """A robot store whose one run ended as taken over during its own mission."""
    robot = _robot()
    append_run_history(
        robot,
        _last(
            reason_code="native_task_taken_over",
            recovery_checkpoint={"session_hash": session_hash},
        ),
    )
    return robot


def _run_1(robot: dict, native: list[CleaningSessionRecord]) -> dict:
    entries = history_entries(robot, native, manual=lambda plan_id: False)
    return next(entry for entry in entries if entry["id"] == "run-1")


# The run's own mission ended a moment after the run on the robot's clock.
_OWN = _task(OWN, "2026-10-29T16:05:00+00:00", "2026-10-29T16:40:02+00:00", "app")


def test_a_taken_over_run_names_what_started_the_task_that_replaced_it() -> None:
    robot = _taken_over()
    assert robot["run_history"][0]["session_hash"] == native_session_hash(OWN)
    schedule = _task(SCHEDULE, "2026-10-29T16:39:00+00:00", None, "schedule")
    for native in ([_OWN, schedule], [schedule, _OWN]):
        task, run = history_entries(robot, native, manual=lambda plan_id: False)
        assert (task["source"], task["started_by"]) == ("robot", "schedule")
        assert (run["id"], run["taken_over_by"]) == ("run-1", "schedule")
        # The run's own mission is part of the run, not a clean of its own.
        assert run["thumbnail"] == native_run_id(OWN)

    # Of two tasks that began during the run, the later one took it over.
    app = _task(APP, "2026-10-29T16:30:00+00:00", "2026-10-29T17:00:00+00:00", "app")
    for native in ([app, schedule], [schedule, app]):
        assert _run_1(robot, native)["taken_over_by"] == "schedule"


def test_the_runs_own_mission_is_never_named_as_the_takeover() -> None:
    robot = _taken_over()
    # No replacement is recorded yet, or a Stop started no new task.
    assert "taken_over_by" not in _run_1(robot, [_OWN])

    # The robot named no source for the task that took over.
    unnamed = _task(SCHEDULE, "2026-10-29T16:39:00+00:00", None, None)
    for native in ([_OWN, unnamed], [unnamed, _OWN]):
        assert "taken_over_by" not in _run_1(robot, native)
    # A later unnamed task also clears an earlier named one.
    app = _task(APP, "2026-10-29T16:30:00+00:00", "2026-10-29T17:00:00+00:00", "app")
    assert "taken_over_by" not in _run_1(robot, [app, unnamed])

    # A task that began before the run did not take it over.
    earlier = _task(
        EARLIER, "2026-10-29T15:50:00+00:00", "2026-10-29T17:00:00+00:00", "button"
    )
    assert "taken_over_by" not in _run_1(robot, [earlier])


def test_a_takeover_is_named_only_when_both_missions_are_identified() -> None:
    schedule = _task(SCHEDULE, "2026-10-29T16:39:00+00:00", None, "schedule")
    # A run saved without its own mission, or with a damaged one, names nothing.
    for session_hash in (None, "not a hash"):
        robot = _taken_over(session_hash)
        assert "session_hash" not in robot["run_history"][0]
        assert "taken_over_by" not in _run_1(robot, [schedule])

    # A record whose key is not a session identity names nothing.
    unkeyed = _task(b"key", "2026-10-29T16:39:00+00:00", None, "schedule")
    assert "taken_over_by" not in _run_1(_taken_over(), [unkeyed])

    # A run that ended another way keeps no mission and names nothing.
    robot = _robot()
    append_run_history(
        robot,
        _last(recovery_checkpoint={"session_hash": native_session_hash(OWN)}),
    )
    assert "session_hash" not in robot["run_history"][0]
    assert "taken_over_by" not in _run_1(robot, [schedule])


def test_known_app_clean_inside_managed_run_is_separate() -> None:
    robot = _taken_over()
    robot["run_history"][0]["ending"] = "finished"
    # The command UUID identifies this app clean even inside a plan window.
    app = _task(APP, "2026-10-29T16:10:00+00:00", "2026-10-29T16:20:00+00:00", "app")
    entries = history_entries(robot, [app], manual=lambda _: False)
    assert {entry["id"] for entry in entries} == {"run-1", native_run_id(APP)}
    assert (
        next(entry for entry in entries if entry["source"] == "home_assistant")[
            "thumbnail"
        ]
        is None
    )


def test_claimed_legs_share_their_run_without_claiming_other_runs() -> None:
    robot = _taken_over()
    robot["run_history"][0]["ending"] = "finished"
    robot["managed_native_sessions"] = {
        native_session_hash(OWN): {"run_id": "run-1"},
        native_session_hash(APP): {"run_id": "run-1"},
        native_session_hash(SCHEDULE): {"run_id": "other-run"},
    }
    records = [
        _task(key, "2026-10-29T16:10:00+00:00", "2026-10-29T16:20:00+00:00", "app")
        for key in (OWN, APP, SCHEDULE)
    ]
    entries = history_entries(robot, records, manual=lambda _: False)
    assert {entry["id"] for entry in entries} == {"run-1", native_run_id(SCHEDULE)}
    assert next(entry for entry in entries if entry["id"] == "run-1")[
        "thumbnail"
    ] == native_run_id(OWN)


def test_direct_home_assistant_clean_is_separate_from_overlapping_plan() -> None:
    robot = _taken_over()
    robot["run_history"][0]["ending"] = "finished"
    # A direct Home Assistant command has a claim without a managed run ID.
    robot["managed_native_sessions"] = {native_session_hash(APP): {"run_id": None}}
    direct = _task(APP, "2026-10-29T16:10:00+00:00", "2026-10-29T16:20:00+00:00", "app")
    entries = history_entries(robot, [direct], manual=lambda _: False)
    assert {entry["id"] for entry in entries} == {"run-1", native_run_id(APP)}
    assert (
        next(entry for entry in entries if entry["id"] == "run-1")["thumbnail"] is None
    )


def test_legacy_plan_without_identity_keeps_overlap_fallback() -> None:
    robot = _taken_over(None)
    robot["run_history"][0]["ending"] = "finished"
    native = _task(APP, "2026-10-29T16:10:00+00:00", "2026-10-29T16:20:00+00:00", "app")
    for claims in ({}, {native_session_hash(APP): {"at": STARTED}}):
        robot["managed_native_sessions"] = claims
        entries = history_entries(robot, [native], manual=lambda _: False)
        assert [entry["id"] for entry in entries] == ["run-1"]
        assert entries[0]["thumbnail"] == native_run_id(APP)


def test_finished_plan_uses_its_claims_without_a_takeover_checkpoint() -> None:
    robot = _robot()
    append_run_history(
        robot, _last(outcome="completed", reason_code="all_rooms_verified")
    )
    assert "session_hash" not in robot["run_history"][0]
    robot["managed_native_sessions"] = {native_session_hash(OWN): {"run_id": "run-1"}}
    app = _task(APP, "2026-10-29T16:10:00+00:00", "2026-10-29T16:20:00+00:00", "app")
    entries = history_entries(robot, [app, _OWN], manual=lambda _: False)
    assert {entry["id"] for entry in entries} == {"run-1", native_run_id(APP)}
    plan = next(entry for entry in entries if entry["id"] == "run-1")
    assert plan["thumbnail"] == native_run_id(OWN)
    assert "taken_over_by" not in plan
