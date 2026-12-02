"""Daily Room Limit tests."""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest

from custom_components.matic_robot import daily_room_limit, native_history
from custom_components.matic_robot.client.models import (
    CleaningModeResult,
    CleaningSession,
    CleaningSessionRecord,
)
from custom_components.matic_robot.plan_model import (
    SharedRoomScheduleLockedError,
    room_cadence_identity,
)
from tests.daily_limit_support import ROOM_ID, SERIAL, _floor, _state
from tests.plans.fakes import memory_manager


def test_local_day_rollover_and_dst_count_actual_completion_instants():
    identity = "a" * 64
    robot = {"daily_room_limits": {ROOM_ID: {"identity": identity, "limit": 2}}}
    # 01:30 occurs twice when Pacific daylight time falls back.
    first = datetime(2026, 11, 1, 8, 30, tzinfo=UTC)
    second = datetime(2026, 11, 1, 9, 30, tzinfo=UTC)
    daily_room_limit.record_completion(
        robot, ROOM_ID, identity, first.isoformat(), now=first
    )
    daily_room_limit.record_completion(
        robot, ROOM_ID, identity, second.isoformat(), now=second
    )
    assert _state(robot, identity, second) == {
        "limit": 2,
        "completed_today": 2,
        "reached": True,
    }
    assert _state(robot, identity, datetime(2026, 11, 2, 8, 1, tzinfo=UTC)) == {
        "limit": 2,
        "completed_today": 0,
        "reached": False,
    }
    assert _state(robot, identity, second, "UTC")["completed_today"] == 2


def test_legacy_or_ambiguous_completion_and_overflow_fail_closed():
    identity = "b" * 64
    now = datetime(2026, 7, 1, 18, tzinfo=UTC)
    robot = {
        "daily_room_limits": {ROOM_ID: {"identity": identity, "limit": 2}},
        "rooms": {ROOM_ID: {"last_completed": now.isoformat()}},
    }
    assert _state(robot, identity, now)["reason"] == "completion_history_unverified"
    assert not _state(robot, identity, now + timedelta(days=1))["reached"]
    daily_room_limit.record_completion(robot, ROOM_ID, None, now.isoformat(), now=now)
    assert _state(robot, identity, now)["reached"]
    assert _state(robot, "c" * 64, now)["reason"] == "room_identity_unconfirmed"
    robot["daily_room_completions"][ROOM_ID]["overflow_until"] = (
        now + timedelta(hours=1)
    ).isoformat()
    assert _state(robot, identity, now)["reason"] == "completion_history_unverified"


def test_bounded_receipt_overflow_cannot_silently_reopen_allowance(monkeypatch):
    monkeypatch.setattr(daily_room_limit, "MAX_RECENT_COMPLETIONS", 2)
    identity = "d" * 64
    now = datetime(2026, 7, 1, 18, tzinfo=UTC)
    robot = {"daily_room_limits": {ROOM_ID: {"identity": identity, "limit": 3}}}
    for _ in range(3):
        daily_room_limit.record_completion(
            robot, ROOM_ID, identity, now.isoformat(), now=now
        )
    assert len(robot["daily_room_completions"][ROOM_ID]["receipts"]) == 2
    state = _state(robot, identity, now)
    assert state["completed_today"] == 2
    assert state["reached"] is True
    assert state["reason"] == "completion_history_unverified"


def test_corrupt_receipts_remain_held_after_a_new_completion():
    identity = "d" * 64
    now = datetime(2026, 7, 1, 18, tzinfo=UTC)
    robot = {
        "daily_room_limits": {ROOM_ID: {"identity": identity, "limit": 3}},
        "daily_room_completions": {ROOM_ID: {"receipts": None}},
    }
    assert _state(robot, identity, now)["reached"]
    daily_room_limit.record_completion(
        robot, ROOM_ID, identity, now.isoformat(), now=now
    )
    assert _state(robot, identity, now)["reason"] == "completion_history_unverified"
    robot["daily_room_completions"][ROOM_ID] = {
        "receipts": [{"at": now.isoformat(), "identity": "malformed"}]
    }
    assert _state(robot, identity, now)["reason"] == "completion_history_unverified"


@pytest.mark.parametrize(
    ("policies", "records", "reason"),
    [
        ([], {}, "invalid_policy"),
        ({ROOM_ID: None}, {}, "invalid_policy"),
        ({ROOM_ID: {"identity": "d" * 64, "limit": 0}}, {}, "invalid_policy"),
        (
            {ROOM_ID: {"identity": "d" * 64, "limit": 2}},
            [],
            "completion_history_unverified",
        ),
        (
            {ROOM_ID: {"identity": "d" * 64, "limit": 2}},
            {ROOM_ID: []},
            "completion_history_unverified",
        ),
        (
            {ROOM_ID: {"identity": "d" * 64, "limit": 2}},
            {ROOM_ID: {"overflow_until": "invalid"}},
            "completion_history_unverified",
        ),
        (
            {ROOM_ID: {"identity": "d" * 64, "limit": 2}},
            {ROOM_ID: {"receipts": [{"at": "invalid"}]}},
            "completion_history_unverified",
        ),
    ],
)
def test_corrupt_policy_or_history_fails_closed(policies, records, reason):
    now = datetime(2026, 7, 1, 18, tzinfo=UTC)
    robot = {"daily_room_limits": policies, "daily_room_completions": records}
    assert _state(robot, "d" * 64, now)["reason"] == reason


@pytest.mark.parametrize(
    "timestamp",
    ["0001-01-01T00:00:00+23:59", "9999-12-31T23:59:59-23:59"],
)
@pytest.mark.parametrize(
    "field", ["receipt", "overflow_until", "unknown_time_until", "hold"]
)
def test_utc_overflow_in_stored_history_fails_closed(timestamp, field):
    identity = "d" * 64
    now = datetime(2026, 7, 1, 18, tzinfo=UTC)
    if field == "receipt":
        row = {"receipts": [{"at": timestamp, "identity": identity}]}
    elif field == "hold":
        row = {"unknown_time_holds": [{"until": timestamp, "session_hash": "a" * 64}]}
    else:
        row = {field: timestamp}
    robot = {
        "daily_room_limits": {ROOM_ID: {"identity": identity, "limit": 2}},
        "daily_room_completions": {ROOM_ID: row},
    }

    state = _state(robot, identity, now)

    assert state["reason"] == "completion_history_unverified"
    assert state["reached"] is True
    assert state["completed_today"] == 0


@pytest.mark.parametrize(
    "timestamp, zone",
    [
        ("0001-01-01T00:00:00+00:00", "America/Los_Angeles"),
        ("9999-12-31T23:59:59+00:00", "Asia/Tokyo"),
    ],
)
@pytest.mark.parametrize("field", ["receipt", "last_completed"])
def test_local_day_overflow_in_stored_history_fails_closed(timestamp, zone, field):
    identity = "d" * 64
    now = datetime(2026, 7, 1, 18, tzinfo=UTC)
    robot = {"daily_room_limits": {ROOM_ID: {"identity": identity, "limit": 2}}}
    if field == "receipt":
        robot["daily_room_completions"] = {
            ROOM_ID: {"receipts": [{"at": timestamp, "identity": identity}]}
        }
    else:
        robot["rooms"] = {ROOM_ID: {"last_completed": timestamp}}

    state = _state(robot, identity, now, zone)

    assert state["reason"] == "completion_history_unverified"
    assert state["reached"] is True
    assert state["completed_today"] == 0


def test_missing_timezone_and_ambiguous_receipt_fail_closed():
    identity = "d" * 64
    now = datetime(2026, 7, 1, 18, tzinfo=UTC)
    robot = {
        "daily_room_limits": {ROOM_ID: {"identity": identity, "limit": 2}},
        "daily_room_completions": {
            ROOM_ID: {
                "receipts": [
                    {
                        "at": now.isoformat(),
                        "identity": identity,
                        "unverified": "invalid",
                    }
                ]
            }
        },
    }
    assert (
        daily_room_limit.daily_state(robot, ROOM_ID, identity, now=now, timezone=None)[
            "reason"
        ]
        == "timezone_unavailable"
    )
    assert _state(robot, identity, now)["reason"] == "completion_history_unverified"


@pytest.mark.parametrize(
    "completed_at",
    [
        datetime(2026, 7, 1, 13, tzinfo=UTC),
        datetime(2026, 7, 2, 12, tzinfo=UTC),
    ],
    ids=("future-same-day", "future-next-day"),
)
def test_future_completion_timestamp_is_held_instead_of_counted(completed_at):
    identity = "e" * 64
    now = datetime(2026, 7, 1, 12, tzinfo=UTC)
    robot = {"daily_room_limits": {ROOM_ID: {"identity": identity, "limit": 1}}}

    assert daily_room_limit.record_completion(
        robot, ROOM_ID, identity, completed_at.isoformat(), now=now
    )

    row = robot["daily_room_completions"][ROOM_ID]
    assert "receipts" not in row
    assert row["unknown_time_until"] == (now + timedelta(hours=72)).isoformat()
    state = _state(robot, identity, now)
    assert state["completed_today"] == 0
    assert state["reached"] is True
    assert state["reason"] == "completion_history_unverified"


@pytest.mark.parametrize(
    "receipt_at",
    [
        datetime(2026, 7, 1, 13, tzinfo=UTC),
        datetime(2026, 7, 2, 12, tzinfo=UTC),
    ],
    ids=("future-same-day", "future-next-day"),
)
def test_future_receipt_from_older_storage_fails_closed_without_counting(receipt_at):
    identity = "f" * 64
    now = datetime(2026, 7, 1, 12, tzinfo=UTC)
    robot = {
        "daily_room_limits": {ROOM_ID: {"identity": identity, "limit": 1}},
        "daily_room_completions": {
            ROOM_ID: {
                "receipts": [{"at": receipt_at.isoformat(), "identity": identity}]
            }
        },
    }

    state = _state(robot, identity, now)

    assert state["completed_today"] == 0
    assert state["reached"] is True
    assert state["reason"] == "completion_history_unverified"


@pytest.mark.parametrize(
    "completed_at",
    [
        datetime(2026, 7, 1, 13, tzinfo=UTC),
        datetime(2026, 7, 2, 12, tzinfo=UTC),
    ],
    ids=("future-same-day", "future-next-day"),
)
def test_native_future_completion_is_held_not_credited(monkeypatch, completed_at):
    floor = _floor()
    identity = room_cadence_identity(floor, ROOM_ID)
    now = datetime(2026, 7, 1, 12, tzinfo=UTC)
    monkeypatch.setattr(native_history.dt_util, "utcnow", lambda: now)
    robot = {
        "daily_room_limits": {ROOM_ID: {"identity": identity, "limit": 1}},
        "daily_room_completions": {},
        "rooms": {},
    }
    session = CleaningSession(
        (now - timedelta(minutes=2)).isoformat(),
        completed_at.isoformat(),
        120,
        ("Kitchen",),
        (),
        None,
        mode_results=(CleaningModeResult("Kitchen", "vacuum", "completed", 90),),
    )

    assert native_history.import_daily_native_uncertainty(
        robot, floor, [CleaningSessionRecord(b"future-native", session)]
    )

    row = robot["daily_room_completions"][ROOM_ID]
    assert "receipts" not in row
    state = _state(robot, identity, now)
    assert state["completed_today"] == 0
    assert state["reached"] is True
    assert state["reason"] == "completion_history_unverified"
    next_day_state = _state(robot, identity, now + timedelta(days=1))
    assert next_day_state["completed_today"] == 0
    assert next_day_state["reached"] is True
    assert next_day_state["reason"] == "completion_history_unverified"


def test_late_native_proof_resolves_matching_ambiguous_receipt_once():
    identity = "d" * 64
    session = "a" * 64
    now = datetime(2026, 7, 1, 18, tzinfo=UTC)
    robot = {"daily_room_limits": {ROOM_ID: {"identity": identity, "limit": 2}}}
    daily_room_limit.record_completion(
        robot,
        ROOM_ID,
        None,
        now.isoformat(),
        now=now,
        session_hash=session,
        unverified=True,
    )
    assert _state(robot, identity, now)["reason"] == "completion_history_unverified"
    daily_room_limit.record_completion(
        robot,
        ROOM_ID,
        identity,
        now.isoformat(),
        now=now,
        run_id="run",
        session_hash=session,
    )
    assert _state(robot, identity, now)["completed_today"] == 1
    assert not _state(robot, identity, now)["reached"]
    assert len(robot["daily_room_completions"][ROOM_ID]["receipts"]) == 1


def test_unresolved_time_hold_is_refreshed_with_bounded_writes():
    now = datetime(2026, 7, 1, 18, tzinfo=UTC)
    robot = {}
    assert daily_room_limit.record_unknown_completion_time(robot, ROOM_ID, now=now)
    assert not daily_room_limit.record_unknown_completion_time(
        robot, ROOM_ID, now=now + timedelta(minutes=30)
    )
    assert daily_room_limit.record_unknown_completion_time(
        robot, ROOM_ID, now=now + timedelta(hours=1)
    )
    row = robot["daily_room_completions"][ROOM_ID]
    assert row["unknown_time_until"] == (now + timedelta(hours=73)).isoformat()


@pytest.mark.parametrize("initial_time", [None, "future"])
def test_late_native_timestamp_revision_clears_its_session_hold(
    monkeypatch, initial_time
):
    floor = _floor()
    identity = room_cadence_identity(floor, ROOM_ID)
    now = datetime(2026, 7, 2, 18, tzinfo=UTC)
    monkeypatch.setattr(native_history.dt_util, "utcnow", lambda: now)
    key = b"revised-session-time"
    first_end = None if initial_time is None else (now + timedelta(days=1)).isoformat()
    first = CleaningSession(
        (now - timedelta(hours=2)).isoformat(),
        first_end,
        90,
        ("Kitchen",),
        (),
        None,
        mode_results=(CleaningModeResult("Kitchen", "vacuum", "completed", 90),),
    )
    robot: dict = {}
    assert native_history.import_daily_native_uncertainty(
        robot, floor, [CleaningSessionRecord(key, first)]
    )
    row = robot["daily_room_completions"][ROOM_ID]
    session_hash = native_history._daily_session_hash(key)
    assert row["unknown_time_holds"] == [
        {
            "session_hash": session_hash,
            "until": (now + timedelta(hours=72)).isoformat(),
        }
    ]

    revised = replace(first, ended_at=(now - timedelta(days=1)).isoformat())
    assert native_history.import_daily_native_uncertainty(
        robot, floor, [CleaningSessionRecord(key, revised)]
    )
    row = robot["daily_room_completions"][ROOM_ID]
    assert "unknown_time_holds" not in row
    assert row["receipts"] == [
        {
            "at": revised.ended_at,
            "identity": identity,
            "session_hash": session_hash,
            "unverified": True,
        }
    ]
    assert not daily_room_limit.daily_state(
        {
            "daily_room_limits": {ROOM_ID: {"identity": identity, "limit": 1}},
            "daily_room_completions": {ROOM_ID: row},
        },
        ROOM_ID,
        identity,
        now=now,
        timezone=UTC,
    )["reached"]


def test_native_timestamp_revision_keeps_other_session_hold_and_legacy_hold():
    identity = "e" * 64
    now = datetime(2026, 7, 2, 18, tzinfo=UTC)
    first_hash = "a" * 64
    second_hash = "b" * 64
    robot = {
        "daily_room_limits": {ROOM_ID: {"identity": identity, "limit": 1}},
    }
    assert daily_room_limit.record_unknown_completion_time(
        robot, ROOM_ID, now=now, session_hash=first_hash
    )
    assert daily_room_limit.record_unknown_completion_time(
        robot, ROOM_ID, now=now, session_hash=second_hash
    )
    assert not daily_room_limit.record_unknown_completion_time(
        robot, ROOM_ID, now=now + timedelta(minutes=20), session_hash=second_hash
    )
    assert daily_room_limit.record_completion(
        robot,
        ROOM_ID,
        identity,
        (now - timedelta(days=4)).isoformat(),
        now=now,
        session_hash=first_hash,
        unverified=True,
    )
    assert "receipts" not in robot["daily_room_completions"][ROOM_ID]
    assert not daily_room_limit.record_completion(
        robot,
        ROOM_ID,
        identity,
        (now - timedelta(days=4)).isoformat(),
        now=now,
        session_hash=first_hash,
        unverified=True,
    )
    assert robot["daily_room_completions"][ROOM_ID]["unknown_time_holds"] == [
        {
            "session_hash": second_hash,
            "until": (now + timedelta(hours=72)).isoformat(),
        }
    ]
    assert _state(robot, identity, now)["reached"]

    # Old aggregate holds have no session identity and remain fail-closed.
    daily_room_limit.record_unknown_completion_time(robot, ROOM_ID, now=now)
    assert daily_room_limit.record_completion(
        robot,
        ROOM_ID,
        identity,
        (now - timedelta(days=1)).isoformat(),
        now=now,
        session_hash=second_hash,
        unverified=True,
    )
    row = robot["daily_room_completions"][ROOM_ID]
    assert "unknown_time_holds" not in row
    assert _state(robot, identity, now)["reached"]
    assert not _state(robot, identity, now + timedelta(hours=73))["reached"]


def test_revised_native_receipt_tracks_time_until_verified_credit_arrives():
    identity = "9" * 64
    session_hash = "8" * 64
    now = datetime(2026, 7, 2, 18, tzinfo=UTC)
    robot = {"daily_room_limits": {ROOM_ID: {"identity": identity, "limit": 2}}}
    assert daily_room_limit.record_unknown_completion_time(
        robot, ROOM_ID, now=now, session_hash=session_hash
    )
    assert daily_room_limit.record_completion(
        robot,
        ROOM_ID,
        identity,
        (now - timedelta(days=1)).isoformat(),
        now=now,
        session_hash=session_hash,
        unverified=True,
    )
    assert daily_room_limit.record_completion(
        robot,
        ROOM_ID,
        identity,
        (now - timedelta(days=2)).isoformat(),
        now=now,
        session_hash=session_hash,
        unverified=True,
    )
    row = robot["daily_room_completions"][ROOM_ID]
    assert row["receipts"][0]["at"] == (now - timedelta(days=2)).isoformat()
    stale_revision = (now - timedelta(days=4)).isoformat()
    assert daily_room_limit.record_completion(
        robot,
        ROOM_ID,
        identity,
        stale_revision,
        now=now,
        session_hash=session_hash,
        unverified=True,
    )
    assert row["receipts"][0]["at"] == stale_revision

    verified_at = (now - timedelta(hours=1)).isoformat()
    assert daily_room_limit.record_completion(
        robot,
        ROOM_ID,
        identity,
        verified_at,
        now=now,
        session_hash=session_hash,
    )
    assert not daily_room_limit.record_completion(
        robot,
        ROOM_ID,
        identity,
        (now - timedelta(days=2)).isoformat(),
        now=now,
        session_hash=session_hash,
        unverified=True,
    )
    receipt = robot["daily_room_completions"][ROOM_ID]["receipts"][0]
    assert receipt["at"] == verified_at
    assert "unverified" not in receipt
    assert _state(robot, identity, now)["completed_today"] == 1


def test_malformed_or_unbound_session_holds_fail_closed_until_expiry():
    identity = "f" * 64
    now = datetime(2026, 7, 1, 18, tzinfo=UTC)
    robot = {
        "daily_room_limits": {ROOM_ID: {"identity": identity, "limit": 1}},
        "daily_room_completions": {
            ROOM_ID: {
                "unknown_time_holds": [
                    {
                        "session_hash": None,
                        "until": (now + timedelta(hours=1)).isoformat(),
                    }
                ]
            }
        },
    }
    assert _state(robot, identity, now)["reached"]
    assert not _state(robot, identity, now + timedelta(hours=2))["reached"]
    robot["daily_room_completions"][ROOM_ID]["unknown_time_holds"] = [
        {"session_hash": "bad", "until": "invalid"}
    ]
    assert _state(robot, identity, now + timedelta(days=4))["reached"]
    robot["daily_room_completions"][ROOM_ID]["unknown_time_holds"] = "malformed"
    assert _state(robot, identity, now)["reached"]
    assert daily_room_limit.record_unknown_completion_time(
        robot, ROOM_ID, now=now, session_hash="1" * 64
    )
    assert _state(robot, identity, now)["reached"]
    assert not _state(robot, identity, now + timedelta(hours=73))["reached"]


def test_session_hold_overflow_fails_closed(monkeypatch):
    monkeypatch.setattr(daily_room_limit, "MAX_RECENT_COMPLETIONS", 1)
    identity = "c" * 64
    now = datetime(2026, 7, 1, 18, tzinfo=UTC)
    robot = {"daily_room_limits": {ROOM_ID: {"identity": identity, "limit": 1}}}
    assert daily_room_limit.record_unknown_completion_time(
        robot, ROOM_ID, now=now, session_hash="1" * 64
    )
    assert daily_room_limit.record_unknown_completion_time(
        robot, ROOM_ID, now=now, session_hash="2" * 64
    )
    row = robot["daily_room_completions"][ROOM_ID]
    assert row["unknown_time_holds"] == []
    assert "overflow_until" in row
    assert _state(robot, identity, now)["reason"] == "completion_history_unverified"
    row["unknown_time_holds"] = "malformed"
    assert daily_room_limit.record_unknown_completion_time(
        robot, ROOM_ID, now=now, session_hash="3" * 64
    )
    assert row["unknown_time_holds"] == []
    assert _state(robot, identity, now)["reason"] == "completion_history_unverified"
    assert not _state(robot, identity, now + timedelta(hours=73))["reached"]


def test_corrupt_completion_writes_do_not_replace_stored_state(monkeypatch):
    now = datetime(2026, 7, 1, 18, tzinfo=UTC)
    for robot in (
        {"daily_room_completions": []},
        {"daily_room_completions": {ROOM_ID: []}},
    ):
        assert not daily_room_limit.record_unknown_completion_time(
            robot, ROOM_ID, now=now
        )
        assert not daily_room_limit.record_completion(
            robot, ROOM_ID, "d" * 64, now.isoformat(), now=now
        )
    malformed = {
        "daily_room_completions": {
            ROOM_ID: {"unknown_time_holds": [{"until": "invalid"}]}
        }
    }
    assert daily_room_limit.record_unknown_completion_time(
        malformed, ROOM_ID, now=now, session_hash="1" * 64
    )
    assert "overflow_until" in malformed["daily_room_completions"][ROOM_ID]
    assert malformed["daily_room_completions"][ROOM_ID]["unknown_time_holds"] == []
    robot = {}
    assert not daily_room_limit.record_completion(
        robot, ROOM_ID, None, "invalid", now=now
    )
    assert not daily_room_limit.record_completion(
        robot, ROOM_ID, None, (now - timedelta(days=4)).isoformat(), now=now
    )
    monkeypatch.setattr(daily_room_limit, "MAX_RECENT_COMPLETIONS", 1)
    robot = {
        "daily_room_completions": {
            ROOM_ID: {
                "receipts": [
                    {"at": now.isoformat(), "identity": None},
                    {"at": now.isoformat(), "identity": None},
                ]
            }
        }
    }
    daily_room_limit.record_completion(robot, ROOM_ID, None, now.isoformat(), now=now)
    assert len(robot["daily_room_completions"][ROOM_ID]["receipts"]) == 1
    assert "overflow_until" in robot["daily_room_completions"][ROOM_ID]
    daily_room_limit.record_completion(
        robot,
        ROOM_ID,
        None,
        (now + timedelta(days=4)).isoformat(),
        now=now + timedelta(days=4),
    )
    assert "overflow_until" not in robot["daily_room_completions"][ROOM_ID]


async def test_daily_policy_changes_require_identity_and_respect_reservations(hass):
    manager = memory_manager(hass)
    identity = room_cadence_identity(_floor(), ROOM_ID)
    setter = manager.cadence.async_set_daily_limit
    with pytest.raises(ValueError, match="identity"):
        await setter(
            SERIAL, ROOM_ID, room_identity="bad", limit=1, require_current=lambda: True
        )
    manager.cadence.prepared_runs[SERIAL] = SimpleNamespace(rooms={ROOM_ID})
    with pytest.raises(SharedRoomScheduleLockedError):
        await setter(
            SERIAL,
            ROOM_ID,
            room_identity=identity,
            limit=1,
            require_current=lambda: True,
        )
    del manager.cadence.prepared_runs[SERIAL]
    robot = manager.repository.robot(SERIAL)
    robot["daily_room_limits"] = []
    assert manager.cadence.has_any_daily_limit(SERIAL)
    with pytest.raises(ValueError, match="invalid"):
        await setter(
            SERIAL,
            ROOM_ID,
            room_identity=identity,
            limit=1,
            require_current=lambda: True,
        )
    robot["daily_room_limits"] = {}
    await setter(
        SERIAL, ROOM_ID, room_identity=identity, limit=1, require_current=lambda: True
    )
    assert manager.cadence.has_any_daily_limit(SERIAL)
    await setter(
        SERIAL,
        ROOM_ID,
        room_identity=identity,
        limit=None,
        require_current=lambda: True,
    )
    assert not manager.cadence.has_any_daily_limit(SERIAL)
