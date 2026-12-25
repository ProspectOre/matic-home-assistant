"""What a re-created room's saved history becomes under the room's new ID."""

from __future__ import annotations

from typing import Any

from custom_components.matic_robot.room_history_move import (
    move_room_history,
    stored_room_moves,
)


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

    move_room_history(robot, {"old": "new"})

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

    move_room_history(robot, {"old": "new"})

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

    move_room_history(robot, {"second": "first"})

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

    move_room_history(robot, {"first": "third", "second": "third"})

    records = robot["rotations"]["home"]["rooms"]
    assert records.keys() == {"third", "x"}
    assert records["third"]["duration_history_seconds"] == [500, 600]
    assert records["third"]["last_completed"] == _at(15)


def test_what_the_robot_reported_stays_one_session() -> None:
    old = {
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

    move_room_history(robot, {"old": "new"})

    assert robot["rooms"]["new"] == new | {
        "robot_native_mode_tombstones": [_tombstone("a"), _tombstone("b")]
    }


def test_a_smart_stop_still_docking_finds_its_room() -> None:
    robot = _robot({}, {"old": _timed(20, 600)})
    for target, expected in (("old", "new"), ("other", "other")):
        robot["last_run"] = {"smart_stop_target": {"kind": "room", "id": target}}
        move_room_history(robot, {"old": "new"})
        assert robot["last_run"]["smart_stop_target"]["id"] == expected
