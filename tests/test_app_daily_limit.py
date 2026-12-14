"""Only independent, complete external sessions can resolve native holds."""

from dataclasses import replace
from datetime import UTC, datetime
from zoneinfo import ZoneInfo

import pytest
from homeassistant.util import dt as dt_util

from custom_components.matic_robot import daily_room_limit
from custom_components.matic_robot.client.coverage_receipts import native_session_hash
from custom_components.matic_robot.native_history import import_daily_native_uncertainty
from tests.test_native_cadence import scenario


@pytest.fixture(params=["app", "schedule", "button"])
def app_day(monkeypatch, request):
    now = datetime(2026, 12, 14, 10, tzinfo=UTC)
    monkeypatch.setattr(dt_util, "utcnow", lambda: now)
    floor, record, schedule, _ = scenario()
    record = replace(record, session=replace(record.session, initiator=request.param))
    identity = schedule["identity"]
    robot = {"daily_room_limits": {"room-a": {"identity": identity, "limit": 2}}}

    def state(*records):
        import_daily_native_uncertainty(robot, floor, records)
        return daily_room_limit.daily_state(
            robot, "room-a", identity, now=now, timezone=ZoneInfo("America/Los_Angeles")
        )

    return robot, record, state


def test_revisions_and_retention_do_not_double_count(app_day):
    robot, record, state = app_day
    vacuum = record.session.mode_results[0]
    both = replace(
        record,
        session=replace(
            record.session, mode_results=(vacuum, replace(vacuum, cleaning_mode="mop"))
        ),
    )
    assert state(both, both)["completed_today"] == 1
    assert state()["completed_today"] == 1
    assert state(record)["completed_today"] == 1
    stopped = replace(record, session=replace(record.session, stop_reason="stopped"))
    assert state(stopped)["reason"] == "completion_history_unverified"
    assert state(record)["completed_today"] == 1
    assert state(record, stopped)["completed_today"] == 0
    assert state(stopped, record)["completed_today"] == 0
    assert state(record)["completed_today"] == 1
    assert len(robot["daily_room_completions"]["room-a"]["receipts"]) == 1


@pytest.mark.parametrize(
    "change",
    [
        {"initiator": None},
        {"initiator": "voice"},
        {"stop_reason": "stopped"},
        {"completed": False},
        {"completion_kind": "incomplete"},
        {"room_scope_incomplete": True},
        {"started_at": None},
        {"started_at": "2026-12-14T07:59:59+00:00"},
        {"mission_id": 8},
        {"partition_id": "other"},
    ],
)
def test_changed_evidence_never_leaves_a_false_verified_count(app_day, change):
    _, record, state = app_day
    assert state(record)["completed_today"] == 1
    revised = replace(record, session=replace(record.session, **change))
    assert state(revised)["reason"] == "completion_history_unverified"
    assert state(record)["completed_today"] == 1


def test_repeated_and_invalid_room_modes_cannot_earn_credit(app_day):
    _, record, state = app_day
    mode = record.session.mode_results[0]
    for modes in [
        (mode, mode),
        (replace(mode, duration_seconds=0),),
        (mode, replace(mode, cleaning_mode="mop", status="partial")),
        (mode, replace(mode, room_id="unknown")),
    ]:
        revised = replace(record, session=replace(record.session, mode_results=modes))
        assert state(revised)["reason"] == "completion_history_unverified"
    assert state(record)["completed_today"] == 1


def test_managed_receipt_wins_over_app_history_even_after_revisions(app_day):
    robot, record, state = app_day
    session_hash = native_session_hash(record.key)
    robot["managed_native_sessions"] = {session_hash: {}}
    assert state(record)["reason"] == "completion_history_unverified"
    daily_room_limit.record_completion(
        robot,
        "room-a",
        robot["daily_room_limits"]["room-a"]["identity"],
        record.session.ended_at,
        now=dt_util.utcnow(),
        run_id="managed",
        session_hash=session_hash,
    )
    assert state(record)["completed_today"] == 1
    robot["managed_native_sessions"].clear()
    assert state(record)["completed_today"] == 1
    stopped = replace(record, session=replace(record.session, stop_reason="stopped"))
    assert state(stopped)["completed_today"] == 1
    assert len(robot["daily_room_completions"]["room-a"]["receipts"]) == 1


def test_corrected_app_finish_moves_credit_to_the_right_day(app_day):
    _, record, state = app_day
    assert state(record)["completed_today"] == 1
    yesterday = replace(
        record,
        session=replace(
            record.session,
            started_at="2026-12-14T07:55:00+00:00",
            ended_at="2026-12-14T07:56:00+00:00",
        ),
    )
    assert state(yesterday) == {"limit": 2, "completed_today": 0, "reached": False}
    assert state(record)["completed_today"] == 1


def test_daily_details_match_count_and_hide_private_identifiers(app_day):
    robot, record, state = app_day
    identity = robot["daily_room_limits"]["room-a"]["identity"]
    now = dt_util.utcnow()
    daily_room_limit.record_completion(
        robot, "room-a", identity, now.isoformat(), now=now, run_id="private-run"
    )
    state(record, record)

    def read():
        details = []
        limit = daily_room_limit.daily_state(
            robot,
            "room-a",
            identity,
            now=now,
            timezone=ZoneInfo("America/Los_Angeles"),
            details=details,
        )
        return limit, details

    limit, details = read()
    assert limit["completed_today"] == len(details) == 2
    assert details == [
        {"minute": 120, "source": "home_assistant"},
        {"minute": 118, "source": record.session.initiator},
    ]
    state(replace(record, session=replace(record.session, stop_reason="stopped")))
    assert read()[1] == []
