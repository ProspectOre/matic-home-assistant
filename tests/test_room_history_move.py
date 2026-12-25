"""What a re-created room's saved history becomes under the room's new ID."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import pytest

from custom_components.matic_robot.daily_room_limit import daily_state
from custom_components.matic_robot.room_history_move import (
    move_room_history,
    stored_room_moves,
)

OLD, NEW = "a" * 64, "b" * 64


def _at(day: int) -> str:
    return f"2026-12-{day:02}T19:00:00+00:00"


def _robot(
    rooms: dict[str, Any], plan_rooms: dict[str, Any] | None = None
) -> dict[str, Any]:
    return {
        "rooms": rooms,
        "rotations": {"home": {"rooms": plan_rooms or {}}},
        "last_run": None,
    }


def _move(robot: dict[str, Any], moves: dict[str, str]) -> None:
    move_room_history(robot, moves, dict.fromkeys(moves.values(), NEW))


def _tombstone(session: str) -> dict[str, Any]:
    return {
        "session_hash": session,
        "started_at": None,
        "ended_at": _at(1),
        "floor_id": 1,
        "modes": ["mop"],
    }


def _timed(day: int, *seconds: int) -> dict[str, Any]:
    """A plan's record of a room it finished, vacuumed on Standard."""
    return {
        "room_id": "old",
        "name": "Den",
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
        "last_completed": _at(day),
        "last_result": "completed",
        "completed_runs": len(seconds),
        "duration_profiles": {
            "vacuum:standard": {
                "duration_history_seconds": list(seconds),
                "duration_samples": len(seconds),
                "last_completed": _at(day),
            }
        },
    }


def test_an_unfinished_clean_of_the_new_room_keeps_the_last_finished_one() -> None:
    robot = _robot(
        {
            "old": {
                "name": "Den",
                "last_opportunity": _at(20),
                "last_completed": _at(20),
                "last_duration_seconds": 600,
                "completed_runs": 4,
            },
            "new": {"name": "Den", "last_opportunity": _at(23)},
            "other": {"name": "Hall", "last_completed": _at(22)},
        }
    )

    _move(robot, {"old": "new"})

    assert robot["rooms"] == {
        "old": {"name": "Den"},
        "new": {
            "name": "Den",
            "last_opportunity": _at(23),
            "last_completed": _at(20),
            "last_duration_seconds": 600,
            "completed_runs": 4,
        },
        "other": {"name": "Hall", "last_completed": _at(22)},
    }
    assert stored_room_moves(robot, {"old": "new"}) == {}


def test_both_rooms_cleans_count_and_the_newer_result_stands() -> None:
    robot = _robot(
        {
            "old": {"last_completed": _at(20), "completed_runs": 4},
            "new": {"last_completed": _at(23), "completed_runs": 1},
        },
        {"old": _timed(20, 500, 600), "new": _timed(23, 700) | {"room_id": "new"}},
    )

    _move(robot, {"old": "new"})

    assert robot["rooms"] == {"new": {"last_completed": _at(23), "completed_runs": 5}}
    (record,) = robot["rotations"]["home"]["rooms"].values()
    assert record["room_id"] == "new"
    assert record["last_completed"] == _at(23)
    assert record["completed_runs"] == 3
    assert record["duration_history_seconds"] == [500, 600, 700]
    assert record["duration_samples"] == 3


def test_an_undone_edit_brings_the_newer_history_back() -> None:
    """The room returns under its first ID, whose own history is the older."""
    robot = _robot(
        {
            "second": {"last_completed": _at(23), "last_duration_seconds": 700},
            "first": {"last_completed": _at(20), "last_duration_seconds": 600},
        },
        {"second": _timed(23, 700), "first": _timed(20, 600)},
    )

    _move(robot, {"second": "first"})

    assert robot["rooms"]["first"] == {
        "last_completed": _at(23),
        "last_duration_seconds": 700,
    }
    record = robot["rotations"]["home"]["rooms"]["first"]
    assert record["duration_history_seconds"] == [600, 700]


def test_a_room_recreated_twice_joins_all_its_ids() -> None:
    robot = _robot(
        {}, {"first": _timed(10, 500), "second": _timed(15, 600), "x": _timed(9, 1)}
    )

    _move(robot, {"first": "third", "second": "third"})

    records = robot["rotations"]["home"]["rooms"]
    assert records.keys() == {"third", "x"}
    assert records["third"]["duration_history_seconds"] == [500, 600]
    assert records["third"]["last_completed"] == _at(15)


def test_what_the_robot_reported_stays_one_session() -> None:
    old = {
        "completed_runs": 4,
        "robot_last_completed": _at(20),
        "robot_last_session_hash": "a",
        "robot_last_partition_hash": "p",
        "robot_native_mode_tombstones": [_tombstone("a")],
    }
    new = {
        "robot_last_completed": _at(23),
        "robot_last_session_hash": "b",
        "robot_native_mode_tombstones": [_tombstone("b")],
    }
    robot = _robot({"old": old, "new": new})

    _move(robot, {"old": "new"})

    assert robot["rooms"]["new"] == new | {
        "completed_runs": 4,
        "robot_native_mode_tombstones": [_tombstone("a"), _tombstone("b")],
    }


def test_a_smart_stop_still_docking_finds_its_room() -> None:
    robot = _robot({}, {"old": _timed(20, 600)})
    for target, expected in (("old", "new"), ("other", "other")):
        robot["last_run"] = {"smart_stop_target": {"kind": "room", "id": target}}
        _move(robot, {"old": "new"})
        assert robot["last_run"]["smart_stop_target"]["id"] == expected


def _receipt(hour: int, identity: str | None = OLD) -> dict[str, Any]:
    return {"at": f"2026-12-20T{hour:02}:00:00+00:00", "identity": identity}


def _allowance(robot: dict[str, Any]) -> dict[str, Any]:
    now = datetime(2026, 12, 20, 20, tzinfo=UTC)
    return dict(daily_state(robot, "new", NEW, now=now, timezone=UTC))


def test_a_daily_limit_follows_with_the_cleans_counted_today() -> None:
    robot = _robot({}) | {
        "daily_room_limits": {"old": {"identity": OLD, "limit": 2}},
        "daily_room_completions": {
            "old": {"receipts": [_receipt(9)]},
            "new": {"receipts": [_receipt(12, NEW)]},
        },
    }
    assert stored_room_moves(robot, {"old": "new"}) == {"old": "new"}

    _move(robot, {"old": "new"})

    assert _allowance(robot) == {"limit": 2, "completed_today": 2, "reached": True}
    assert stored_room_moves(robot, {"old": "new"}) == {}

    # The room returns under its first ID: its limit and cleans go back too.
    move_room_history(robot, {"new": "old"}, {"old": OLD})
    assert robot["daily_room_limits"] == {"old": {"identity": OLD, "limit": 2}}
    assert robot["daily_room_completions"] == {
        "old": {"receipts": [_receipt(9), _receipt(12)]}
    }


def test_a_clean_recorded_under_both_ids_counts_once() -> None:
    shared, own = {"session_hash": "c" * 64}, {"session_hash": "d" * 64}
    unverified = _receipt(9, NEW) | shared | {"unverified": True}
    ends = ("2026-12-19T00:00:00+00:00", "2026-12-20T00:00:00+00:00")
    robot = _robot({}) | {
        "daily_room_limits": {"old": {"identity": OLD, "limit": 3}},
        "daily_room_completions": {
            "old": {
                "receipts": [_receipt(9) | shared, _receipt(12) | own],
                "unknown_time_holds": [shared | {"until": ends[1]}],
            },
            "new": {
                "receipts": [unverified],
                "unknown_time_holds": [shared | {"until": ends[0]}],
            },
        },
    }

    _move(robot, {"old": "new"})

    assert _allowance(robot) == {"limit": 3, "completed_today": 2, "reached": False}
    row = robot["daily_room_completions"]["new"]
    assert row["unknown_time_holds"] == [shared | {"until": ends[1]}]


def test_a_pending_result_holds_back_the_history_but_not_the_limit() -> None:
    row = {"name": "Den", "last_completed": _at(20)}
    robot = _robot({"old": row}) | {
        "daily_room_limits": {"old": {"identity": OLD, "limit": 2}},
        "pending_native_reconciliation": {"room_id": "old"},
    }

    _move(robot, stored_room_moves(robot, {"old": "new"}))

    assert robot["daily_room_limits"] == {"new": {"identity": NEW, "limit": 2}}
    assert robot["rooms"] == {"old": row}
    assert stored_room_moves(robot, {"old": "new"}) == {}
    robot["pending_native_reconciliation"] = None
    assert stored_room_moves(robot, {"old": "new"}) == {"old": "new"}


def test_a_limit_set_for_the_new_room_stands() -> None:
    robot = _robot({}) | {
        "daily_room_limits": {
            "old": {"identity": OLD, "limit": 1},
            "new": {"identity": NEW, "limit": 3},
        },
        "daily_room_completions": {"old": {"receipts": [_receipt(9)]}},
    }

    _move(robot, {"old": "new"})

    assert _allowance(robot) == {"limit": 3, "completed_today": 1, "reached": False}


HELD = "2026-12-22T00:00:00+00:00"


@pytest.mark.parametrize(
    ("old", "new"),
    [
        ("damaged", {}),
        ({}, "damaged"),
        ("damaged", None),
        ({"receipts": "damaged"}, {"receipts": []}),
        ({"receipts": []}, {"receipts": "damaged"}),
        ({"receipts": [_receipt(9, None)]}, {}),
        ({"unknown_time_until": HELD}, {"unknown_time_until": _at(1)}),
        ({"unknown_time_until": _at(1)}, {"unknown_time_until": "damaged"}),
    ],
)
def test_evidence_that_cannot_be_counted_still_closes_the_day(
    old: object, new: object
) -> None:
    robot = _robot({}) | {
        "daily_room_limits": {"old": {"identity": OLD, "limit": 2}},
        "daily_room_completions": {"old": old} | ({} if new is None else {"new": new}),
    }

    _move(robot, {"old": "new"})

    assert _allowance(robot)["reason"] == "completion_history_unverified"


def test_a_damaged_limit_stays_closed() -> None:
    robot = _robot({}) | {"daily_room_limits": {"old": "damaged"}}

    _move(robot, {"old": "new"})

    assert _allowance(robot)["reason"] == "invalid_policy"
