"""Closing a plan room without completion credit.

A room the owner skipped, or one the robot finished its mission short of,
closes here. Nothing here counts the room as cleaned: it stays due. Work the
robot did start keeps the room's turn in the rotation and counts toward its
schedule as the modes it started; a room it never started gets its turn back.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import replace
from datetime import datetime
from typing import Any, Literal

from .cadence_accounting import apply_verified_cadence, managed_completion_id
from .native_completion import RobotEnded
from .plan_model import CleaningRoom, stored_count
from .plan_records import LastRun


def settle_room_record(
    record: dict[str, Any],
    global_room: dict[str, Any],
    result: str,
    *,
    run_id: str,
    settled_at: str,
) -> bool:
    """Close a room without credit; only work the robot did keeps its turn.

    Return False when this run already settled the room, so recovery that
    replays the settlement counts nothing twice.
    """
    if (
        run_id
        and record.get("settled_run_id") == run_id
        and record.get("last_result") == result
    ):
        return False
    record["settled_run_id"] = run_id
    record["last_result"] = result
    record[f"last_{result}"] = settled_at
    record[f"{result}_runs"] = stored_count(record, f"{result}_runs") + 1
    if result != "partly_cleaned":
        _restore_opportunity(record, global_room, run_id=run_id)
    return True


def count_partial_work(
    robot: dict[str, Any],
    run: LastRun | None,
    plan_id: str,
    room: CleaningRoom,
    settled: Literal["skipped"] | RobotEnded,
    *,
    run_id: str | None,
    settled_at: datetime,
) -> None:
    """Count a partly cleaned room toward its schedule as the modes it started.

    A started mop counts as the due mop, even if the vacuum never ran. A
    vacuum level is never proven by partial work, so a due level stays due.
    The credit has its own ledger id, so a later completion of the room in the
    same run counts as a second clean on a shared schedule too.
    """
    attempted = None if isinstance(settled, str) else settled.attempted_mode
    if (
        attempted is None
        or run is None
        or not run.running
        or run.run_id != run_id
        or run.plan_id != plan_id
        or run.checkpoint is None
        or run.checkpoint.cadence_by_room is None
    ):
        return
    mode = room.cleaning_mode if attempted in {"mop", "vacuum_and_mop"} else attempted
    apply_verified_cadence(
        robot,
        run.plan_id,
        replace(room, cleaning_mode=mode),
        run.checkpoint.cadence_by_room.get(room.room_id),
        completion_id=managed_completion_id(run.run_id, room.room_id, partial=True),
        completed_at=settled_at.timestamp(),
    )


def _restore_opportunity(
    record: dict[str, Any], global_room: dict[str, Any], *, run_id: str
) -> None:
    """Give back the rotation turn this run took from a room it did not clean."""
    for target in (record, global_room):
        baseline = target.pop("opportunity_before_run", None)
        if not isinstance(baseline, Mapping) or baseline.get("run_id") != run_id:
            continue
        previous = baseline.get("value")
        if isinstance(previous, str):
            target["last_opportunity"] = previous
        else:
            target.pop("last_opportunity", None)


def close_unfinished_room_records(
    robot: dict[str, Any],
    *,
    plan_id: str | None = None,
    run_id: str | None = None,
    ended_at: str | None = None,
    recovered_at: str | None = None,
    skipped: frozenset[str] = frozenset(),
) -> list[dict[str, str]]:
    """Close attempts lacking terminal evidence without inventing completion.

    A room the owner skipped during ``run_id`` closes as skipped instead, and
    its entry carries ``"result": "skipped"``.
    """
    closed = []
    for record_plan_id, rotation in robot["rotations"].items():
        if plan_id is not None and record_plan_id != plan_id:
            continue
        for room_id, record in rotation["rooms"].items():
            previous = record.get("last_result")
            if (
                not isinstance(previous, str)
                or previous not in {"running", "suspended", "verifying"}
                or (run_id is not None and record.get("run_id") != run_id)
            ):
                continue
            if room_id in skipped and run_id is not None and ended_at is not None:
                global_room = robot["rooms"].get(room_id)
                settle_room_record(
                    record,
                    global_room if isinstance(global_room, dict) else {},
                    "skipped",
                    run_id=run_id,
                    settled_at=ended_at,
                )
            else:
                record["last_result"] = "ended_unverified"
                record["unverified_runs"] = stored_count(record, "unverified_runs") + 1
            if ended_at is not None and room_id not in skipped:
                record["last_ended_unverified"] = ended_at
            if recovered_at is not None:
                record["recovered_at"] = recovered_at
                record["last_result_before_recovery"] = previous
            closed.append(
                {
                    "plan_id": record_plan_id,
                    "room_id": room_id,
                    "room": str(record.get("name", room_id)),
                    **{
                        key: record[key]
                        for key in ("cleaning_mode", "coverage_setting")
                        if isinstance(record.get(key), str)
                    },
                    "result": record["last_result"],
                }
            )
    return closed
