"""Only independent, complete external sessions can resolve native holds."""

from dataclasses import replace
from datetime import UTC, datetime
from zoneinfo import ZoneInfo

import pytest
from homeassistant.util import dt as dt_util

from custom_components.matic_robot import daily_room_limit
from custom_components.matic_robot.client.coverage_receipts import native_session_hash
from custom_components.matic_robot.native_history import import_daily_native_uncertainty
from custom_components.matic_robot.room_history_move import move_room_history
from custom_components.matic_robot.room_identity import room_cadence_identity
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


def test_another_floor_does_not_take_back_a_clean(app_day):
    robot, record, state = app_day
    assert state(record)["completed_today"] == 1
    here = scenario()[0]
    upstairs = replace(here, mission_id=here.mission_id + 1)
    stopped = replace(record, session=replace(record.session, stop_reason="stopped"))

    assert not import_daily_native_uncertainty(robot, upstairs, (record,))
    # Nothing is read for this floor, so the count is the stored one.
    assert state()["completed_today"] == 1

    # The robot now says that the clean was stopped, which holds on any floor.
    assert import_daily_native_uncertainty(robot, upstairs, (stopped,))
    assert state()["reason"] == "completion_history_unverified"
    # The other floor can't prove it either.
    assert not import_daily_native_uncertainty(robot, upstairs, (record,))
    assert state()["reason"] == "completion_history_unverified"
    assert state(record)["completed_today"] == 1


def test_conflicting_records_take_back_a_clean_from_another_floor(app_day):
    robot, record, state = app_day
    assert state(record)["completed_today"] == 1
    here = scenario()[0]
    upstairs = replace(here, mission_id=here.mission_id + 1)
    changed = replace(record, session=replace(record.session, stop_reason="stopped"))
    assert import_daily_native_uncertainty(robot, upstairs, (record, changed))
    assert state()["reason"] == "completion_history_unverified"


def test_repeated_and_invalid_room_modes_cannot_earn_credit(app_day):
    _, record, state = app_day
    mode = record.session.mode_results[0]
    for modes in [
        (mode, mode),
        (replace(mode, duration_seconds=0),),
        (mode, replace(mode, cleaning_mode="mop", status="partial")),
    ]:
        assert state(record)["completed_today"] == 1
        revised = replace(record, session=replace(record.session, mode_results=modes))
        assert state(revised)["reason"] == "completion_history_unverified"


def test_a_room_missing_from_the_map_neither_earns_nor_loses_credit(app_day):
    _, record, state = app_day
    mode = record.session.mode_results[0]
    modes = (mode, replace(mode, room_id="unknown"))
    unknown = replace(record, session=replace(record.session, mode_results=modes))
    assert state(unknown)["completed_today"] == 0
    assert state(record)["completed_today"] == 1
    assert state(unknown)["completed_today"] == 1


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


def test_an_app_clean_keeps_every_room_counted_when_one_is_recreated(monkeypatch):
    """The robot's record goes on naming the room by the ID that is gone."""
    now = datetime(2026, 12, 14, 10, tzinfo=UTC)
    monkeypatch.setattr(dt_util, "utcnow", lambda: now)
    floor, record, _, _ = scenario()
    (kitchen,) = floor.rooms
    den = replace(
        kitchen, id="den", name="Den", id_wire=b"den", protocol_id="den-proto"
    )
    new_den = replace(den, id="den-2", id_wire=b"den-2", protocol_id="den-2-proto")
    before = replace(floor, rooms=(kitchen, den))
    after = replace(floor, rooms=(kitchen, new_den))
    (cleaned,) = record.session.mode_results
    both = replace(
        record,
        session=replace(
            record.session,
            mode_results=(cleaned, replace(cleaned, room="Den", room_id="den-proto")),
        ),
    )
    robot = {
        "rooms": {},
        "rotations": {},
        "last_run": None,
        "daily_room_limits": {
            room.id: {"identity": room_cadence_identity(before, room.id), "limit": 2}
            for room in before.rooms
        },
    }

    def counted(plan, *records):
        import_daily_native_uncertainty(robot, plan, records)
        return [
            daily_room_limit.daily_state(
                robot,
                room.id,
                room_cadence_identity(plan, room.id),
                now=now,
                timezone=UTC,
            )
            for room in plan.rooms
        ]

    once = {"limit": 2, "completed_today": 1, "reached": False}
    assert counted(before, both) == [once, once]

    move_room_history(
        robot, {"den": "den-2"}, {"den-2": room_cadence_identity(after, "den-2")}
    )

    assert counted(after, both) == [once, once]
    # A clean that turns out unfinished still loses its credit.
    stopped = replace(both, session=replace(both.session, stop_reason="stopped"))
    for limit in counted(after, stopped):
        assert limit["reason"] == "completion_history_unverified"
