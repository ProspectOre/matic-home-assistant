"""Move a re-created room's saved history to the room's new ID.

The clean history, the turn in Smart Order, the time estimates and the daily
limit are stored per room ID. The caller names only moves the room catalog
recorded. A schedule starts over with its new room, so its progress stays.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from .daily_room_limit import has_daily_records, move_daily_records
from .plan_model import stored_count
from .plan_timing import latest_timestamp, merge_duration_profiles
from .room_statistics_store import native_mode_tombstones

_TOMBSTONES = "robot_native_mode_tombstones"


def stored_room_moves(
    robot: Mapping[str, Any], moves: Mapping[str, str]
) -> dict[str, str]:
    """Return the moves whose old room still has records that can move now."""
    return {
        old: new
        for old, new in moves.items()
        if has_daily_records(robot, old)
        or (_settled(robot) and _has_history(robot, old))
    }


def _settled(robot: Mapping[str, Any]) -> bool:
    """Return whether no clean is left whose result is looked up by its old room."""
    return robot.get("pending_native_reconciliation") is None


def _has_history(robot: Mapping[str, Any], room_id: str) -> bool:
    return bool(robot["rooms"].get(room_id, {}).keys() - {"name"}) or any(
        room_id in rotation["rooms"] for rotation in robot["rotations"].values()
    )


def move_room_history(
    robot: dict[str, Any], moves: Mapping[str, str], identities: Mapping[str, str]
) -> None:
    """Give each new room the history saved under its old ID.

    ``identities`` binds a daily limit to the new room on its floor. The limit
    never waits for a pending result, since the plans that must keep it do not.
    """
    rooms = robot["rooms"]
    # Of several old IDs the latest goes first, so durations stay in order.
    for old, new in reversed([*moves.items()]):
        move_daily_records(robot, old, new, identities[new])
        if not _settled(robot):
            continue
        if row := rooms.pop(old, None):
            rooms[new] = _merged(row, rooms.get(new, {}))
            if "name" in row:
                # A plan that could not follow is matched by this name.
                rooms[old] = {"name": row["name"]}
        for rotation in robot["rotations"].values():
            records = rotation["rooms"]
            if (record := records.pop(old, None)) is not None:
                older, newer = _by_age(record, records.get(new, {}))
                records[new] = _merged(older, newer) | {"room_id": new}
                merge_duration_profiles(records[new], older, newer)
        # Smart Stop is confirmed at the dock, after the run has ended.
        target = (robot["last_run"] or {}).get("smart_stop_target")
        if isinstance(target, dict) and target.get("id") == old:
            target["id"] = new


def _by_age(
    first: dict[str, Any], second: dict[str, Any]
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Order two rows of one room by when each was last used."""

    def used(row: dict[str, Any]) -> float:
        return (
            latest_timestamp(
                row.get("last_opportunity"),
                row.get("last_started"),
                row.get("last_completed"),
                row.get("robot_last_completed"),
                row.get("robot_last_invalidated_at"),
            )
            or 0.0
        )

    return (second, first) if used(first) > used(second) else (first, second)


def _merged(first: dict[str, Any], second: dict[str, Any]) -> dict[str, Any]:
    """Join two rows of one room: the newer one's values, and both counts."""
    older, newer = _by_age(first, second)
    merged = older | newer
    if any(key.startswith("robot_last_") for key in newer):
        # These describe one robot session, so they are never mixed.
        for key in older.keys() - newer.keys():
            if key.startswith("robot_last_"):
                del merged[key]
    for key in older.keys() & newer.keys():
        if key.endswith("_runs"):
            merged[key] = stored_count(older, key) + stored_count(newer, key)
    if _TOMBSTONES in older and _TOMBSTONES in newer:
        merged[_TOMBSTONES] = native_mode_tombstones(
            [
                *native_mode_tombstones(older[_TOMBSTONES]),
                *native_mode_tombstones(newer[_TOMBSTONES]),
            ]
        )
    return merged
