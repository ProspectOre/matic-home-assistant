"""Verified completions project to the same values release/0.6 stored and read.

`verified_completion_da40c75a.json` holds what release/0.6 at da40c75a computed
and saved for the run below: each step's projections (daily limits, cadence
progress, the plan preview, rotation order and history) and the final store.
Running the same steps here must give the same projections and save the same
data, and the saved data must load here to the same projections.
"""

from __future__ import annotations

import json
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

from custom_components.matic_robot.client.models import (
    CleaningSession,
    CleaningSessionRecord,
    FloorPlan,
    Room,
)
from custom_components.matic_robot.plan_model import (
    CleaningRoom,
    plan_floor_token,
    room_cadence_identity,
)
from custom_components.matic_robot.plans import CleaningPlanManager
from tests.plans.fakes import rotation_explanation

GOLDEN = Path(__file__).parent / "fixtures" / "verified_completion_da40c75a.json"
SERIAL = "serial"
START = datetime(2026, 7, 1, 16, tzinfo=UTC)
GROUND = FloorPlan(
    7,
    "partition",
    b"partition",
    (
        Room("kitchen", "Kitchen", "p-kitchen", b"kitchen", ()),
        Room("hall", "Hall", "p-hall", b"hall", ()),
        Room("den", "Den", "p-den", b"den", ()),
    ),
)
UPPER = FloorPlan(8, "upper", b"upper", (Room("loft", "Loft", "p-loft", b"loft", ()),))
KITCHEN = CleaningRoom("kitchen", "Kitchen", "vacuum", "standard")
HALL = CleaningRoom("hall", "Hall", "vacuum", "standard")
DEN = CleaningRoom("den", "Den", "mop", "standard")
LOFT = CleaningRoom("loft", "Loft", "vacuum", "quick")
ROOMS = (KITCHEN, HALL, DEN)
STORED = (
    "rooms",
    "rotations",
    "rotation_resets",
    "daily_room_completions",
    "shared_room_cadence",
    "plan_room_cadence",
    "plans",
    "native_completion_dedup",
)


def _identity(room: CleaningRoom) -> str:
    return room_cadence_identity(UPPER if room is LOFT else GROUND, room.room_id)


def _json(value: object) -> object:
    return json.loads(json.dumps(value))


def _differences(actual: object, expected: object, path: str = "") -> list[str]:
    if isinstance(actual, dict) and isinstance(expected, dict):
        return [
            difference
            for key in actual.keys() | expected.keys()
            for difference in _differences(
                actual.get(key, "<missing>"),
                expected.get(key, "<missing>"),
                f"{path}/{key}",
            )
        ]
    if isinstance(actual, list) and isinstance(expected, list):
        diffs = [
            difference
            for index, (left, right) in enumerate(zip(actual, expected, strict=False))
            for difference in _differences(left, right, f"{path}/{index}")
        ]
        if len(actual) != len(expected):
            diffs.append(f"{path}: list lengths {len(actual)} != {len(expected)}")
        return diffs
    return (
        []
        if actual == expected
        else [f"{path}: actual={actual!r}, expected={expected!r}"]
    )


def _expected_entry_smart_stop(
    value: object, *, include_new_runs: bool = True
) -> object:
    """Apply the explicit 0.6.0 per-room default to the frozen 0.6 fixture."""
    expected = deepcopy(value)

    def add_defaults(plan: object) -> None:
        if not isinstance(plan, dict):
            return
        for room in plan.get("rooms", []):
            if isinstance(room, dict):
                room.setdefault("smart_stop", False)
                room.setdefault("smart_stop_threshold", 50)

    def add_plan_defaults(plans: object) -> None:
        if isinstance(plans, dict):
            for plan in plans.values():
                add_defaults(plan)

    def add_run_policy(node: object, key: str | None = None) -> None:
        if isinstance(node, dict):
            if key == "run_history" and node.get("run_id") in {
                "run-1",
                "run-2",
                "run-3",
                "run-4",
            }:
                node.pop("finish_current_room", None)
                node.pop("finish_current_room_threshold", None)
            fresh_record = (
                key == "last_run"
                and node.get("run_id") in {"run-1", "run-2", "run-3", "run-4"}
            ) or (key == "last_interrupted_plan" and node.get("run_id") == "run-2")
            if include_new_runs and fresh_record:
                node.pop("finish_current_room", None)
                node.pop("finish_current_room_threshold", None)
                node["smart_stop_entries"] = {"rooms": {}, "areas": []}
            for child_key, child in node.items():
                add_run_policy(child, child_key)
        elif isinstance(node, list):
            for child in node:
                add_run_policy(child, key)

    if isinstance(expected, dict):
        add_plan_defaults(expected.get("plans"))
        stored = expected.get("stored")
        if isinstance(stored, dict):
            add_plan_defaults(stored.get("plans"))
        robots = expected.get("robots")
        if isinstance(robots, dict):
            for robot in robots.values():
                if isinstance(robot, dict):
                    add_plan_defaults(robot.get("plans"))
        add_run_policy(expected)
    return expected


def _projections(manager: CleaningPlanManager) -> object:
    robot = manager.repository.robot(SERIAL)
    return _json(
        {
            "daily": {
                room.room_id: manager.cadence.daily_limit_state(
                    SERIAL, room.room_id, _identity(room)
                )
                for room in (*ROOMS, LOFT)
            },
            "progress": {
                room.room_id: manager.cadence.cadence_progress(
                    SERIAL, "home", room.room_id
                )
                for room in ROOMS
            },
            "preview": manager.planning.preview(
                SERIAL,
                {room.room_id: room.name for room in ROOMS},
                "home",
                floor_plan=GROUND,
                floor_token=plan_floor_token(GROUND),
                room_identities={room.room_id: _identity(room) for room in ROOMS},
            ),
            "rotation": rotation_explanation(manager, SERIAL, "home", ROOMS),
            "history": manager.history.snapshot(SERIAL),
            "stored": {key: robot.get(key) for key in STORED},
        }
    )


async def _begin(manager, plan_id, run_id, rooms, floor) -> dict:
    """Start a run whose checkpoint holds each room's cadence snapshot."""
    identities = {room.room_id: _identity(room) for room in rooms}
    _, snapshots = manager.cadence.resolve_cadence(
        SERIAL, plan_id, list(rooms), room_identities=identities
    )
    cadence = {
        room_id: {**snapshot, "identity": identities[room_id]}
        for room_id, snapshot in snapshots.items()
    }
    await manager.ledger.async_begin_run(
        SERIAL, plan_id, run_id, len(rooms), trigger="user", service="test"
    )
    await manager.recovery.async_set_recovery_checkpoint(
        SERIAL,
        run_id,
        {
            "completed_room_ids": [],
            "cadence_by_room": cadence,
            "floor_token": plan_floor_token(floor),
        },
    )
    return cadence


def _marker(room: CleaningRoom, run_id: str, dispatched: datetime) -> dict:
    return {
        "plan_id": "home",
        "room_id": room.room_id,
        "room": room.name,
        "dispatched_at": dispatched.isoformat(),
        "cleaning_mode": room.cleaning_mode,
        "run_id": run_id,
    }


async def _setup(manager: CleaningPlanManager) -> None:
    for room, limit in ((KITCHEN, 1), (HALL, 2)):
        await manager.cadence.async_set_daily_limit(
            SERIAL,
            room.room_id,
            room_identity=_identity(room),
            limit=limit,
            require_current=lambda: True,
        )
    cadences = {
        "kitchen": {
            "scope": "shared",
            "mop_every_n": 2,
            "coverage_every_n": 3,
            "periodic_coverage_setting": "heavy_duty",
        },
        "hall": {"scope": "plan", "mop_every_n": 3},
    }
    await manager.catalog.async_save_plan(
        SERIAL,
        "home",
        {
            "name": "Home",
            "rooms": [
                {
                    "room_id": room.room_id,
                    "cleaning_mode": room.cleaning_mode,
                    "coverage_setting": room.coverage_setting,
                    **(
                        {"cadence": cadences[room.room_id]}
                        if room.room_id in cadences
                        else {}
                    ),
                }
                for room in ROOMS
            ],
        },
        room_identities={room.room_id: _identity(room) for room in ROOMS},
        floor_token=plan_floor_token(GROUND),
    )
    await manager.catalog.async_save_plan(
        SERIAL,
        "upstairs",
        {
            "name": "Upstairs",
            "rooms": [
                {
                    "room_id": "loft",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "quick",
                }
            ],
        },
    )


async def _run(manager: CleaningPlanManager, freezer) -> list[object]:
    """Fresh install, a managed run, late native credit, a reset, a second floor."""
    steps = [_projections(manager)]
    # Day 1: every room verified during the run; the hall times itself.
    await _begin(manager, "home", "run-1", ROOMS, GROUND)
    for room in ROOMS:
        await manager.ledger.async_mark_started(SERIAL, "home", room, run_id="run-1")
        await manager.ledger.async_mark_resumed(SERIAL, "home", room)
        freezer.tick(timedelta(minutes=12))
        await manager.ledger.async_mark_completed(
            SERIAL,
            "home",
            room,
            run_id="run-1",
            duration_seconds=None if room is HALL else 600,
            completed_at=None if room is HALL else datetime.now(UTC).isoformat(),
            completion_session_hash="1" * 64,
        )
    await manager.ledger.async_finish_run(
        SERIAL, "run-1", "completed", "all_rooms_verified", 3
    )
    steps.append(_projections(manager))
    # Day 2: the kitchen's credit arrives after the run gave it up, and the
    # hall's comes from the next native history read.
    freezer.tick(timedelta(days=1))
    cadence = await _begin(manager, "home", "run-2", (KITCHEN, HALL), GROUND)
    due = CleaningRoom(
        "kitchen",
        "Kitchen",
        cadence["kitchen"]["effective_cleaning_mode"],
        cadence["kitchen"]["effective_coverage_setting"],
    )
    dispatched = datetime.now(UTC)
    await manager.ledger.async_mark_started(SERIAL, "home", due, run_id="run-2")
    await manager.ledger.async_mark_interrupted(
        SERIAL,
        "home",
        due,
        "delayed stop settlement",
        native_reconciliation=_marker(due, "run-2", dispatched),
    )
    freezer.tick(timedelta(minutes=9))
    assert await manager.ledger.async_mark_native_completed(
        SERIAL,
        "home",
        due,
        dispatched_at=dispatched,
        completed_at=datetime.now(UTC).isoformat(),
        duration_seconds=540,
        room_identity=_identity(KITCHEN),
    )
    dispatched = datetime.now(UTC)
    await manager.ledger.async_mark_started(SERIAL, "home", HALL, run_id="run-2")
    await manager.ledger.async_mark_failed(
        SERIAL,
        "home",
        HALL,
        "unverified",
        native_reconciliation=_marker(HALL, "run-2", dispatched),
    )
    freezer.tick(timedelta(minutes=8))
    now = datetime.now(UTC)
    record = CleaningSessionRecord(
        b"hall-session",
        CleaningSession(
            (now - timedelta(minutes=7)).isoformat(),
            (now - timedelta(seconds=30)).isoformat(),
            390,
            ("Hall",),
            (("Hall", 390),),
            True,
            ("Hall",),
        ),
    )
    await manager.ledger.async_import_native_history(SERIAL, GROUND, [record])
    await manager.ledger.async_finish_run(
        SERIAL, "run-2", "completed", "all_rooms_verified", 2
    )
    steps.append(_projections(manager))
    # Day 3: reset the kitchen's mop cadence and the plan's history, then clean
    # the kitchen and the loft on the second floor.
    freezer.tick(timedelta(days=1))
    await manager.cadence.async_reset_cadence(
        SERIAL, "home", ["kitchen"], modes=["mop"]
    )
    await manager.ledger.async_reset_history(SERIAL, "home")
    await _begin(manager, "home", "run-3", (KITCHEN,), GROUND)
    freezer.tick(timedelta(minutes=10))
    await manager.ledger.async_mark_completed(
        SERIAL, "home", KITCHEN, run_id="run-3", duration_seconds=480
    )
    await manager.ledger.async_finish_run(
        SERIAL, "run-3", "completed", "all_rooms_verified", 1
    )
    await _begin(manager, "upstairs", "run-4", (LOFT,), UPPER)
    freezer.tick(timedelta(minutes=10))
    await manager.ledger.async_mark_completed(
        SERIAL, "upstairs", LOFT, run_id="run-4", duration_seconds=300
    )
    await manager.ledger.async_finish_run(
        SERIAL, "run-4", "completed", "all_rooms_verified", 1
    )
    steps.append(_projections(manager))
    return steps


def _manager(hass, stored: object = None) -> CleaningPlanManager:
    manager = CleaningPlanManager(hass)
    manager.repository.store = SimpleNamespace(
        async_load=AsyncMock(return_value=stored), async_save=AsyncMock()
    )
    return manager


async def test_verified_completions_project_and_save_as_release_0_6(hass, freezer):
    freezer.move_to(START)
    golden = json.loads(GOLDEN.read_text())
    manager = _manager(hass)
    await _setup(manager)
    expected_steps = [_expected_entry_smart_stop(step) for step in golden["steps"]]
    expected_saved = _expected_entry_smart_stop(golden["saved"])
    actual_steps = await _run(manager, freezer)
    assert actual_steps == expected_steps, "\n".join(
        _differences(actual_steps, expected_steps)[:30]
    )
    # The same store release/0.6 saved, so either version reads it alike.
    actual_saved = _json(manager.repository.data)
    assert actual_saved == expected_saved, "\n".join(
        _differences(actual_saved, expected_saved)[:30]
    )


async def test_release_0_6_store_loads_to_the_same_projections(hass, freezer):
    golden = json.loads(GOLDEN.read_text())
    freezer.move_to(golden["saved_at"])
    manager = _manager(hass, deepcopy(golden["saved"]))
    await manager.async_load()
    actual = _projections(manager)
    expected = _expected_entry_smart_stop(golden["steps"][-1], include_new_runs=False)
    assert actual == expected, "\n".join(_differences(actual, expected)[:30])


async def test_unknown_room_finish_holds_daily_allowance_without_dating_a_clean(
    hass, freezer
):
    from custom_components.matic_robot.daily_room_limit import daily_state

    freezer.move_to(START)
    manager = _manager(hass)
    await _setup(manager)
    await _begin(manager, "home", "run-midnight", (KITCHEN,), GROUND)
    await manager.ledger.async_mark_started(
        SERIAL, "home", KITCHEN, run_id="run-midnight"
    )
    assert await manager.ledger.async_mark_completed(
        SERIAL,
        "home",
        KITCHEN,
        run_id="run-midnight",
        duration_seconds=300,
        completion_time_unknown=True,
        completion_session_hash="a" * 64,
    )
    robot = manager.repository.robot(SERIAL)
    row = robot["daily_room_completions"][KITCHEN.room_id]
    assert row["unknown_time_holds"][0]["session_hash"] == "a" * 64
    assert not row.get("receipts")
    state = daily_state(
        robot, KITCHEN.room_id, _identity(KITCHEN), now=START, timezone=UTC
    )
    assert state["completed_today"] == 0
    assert state["reached"] is True
    assert state["reason"] == "completion_history_unverified"


def test_completion_duration_uses_only_matching_active_room() -> None:
    from custom_components.matic_robot.plan_records import ActivePlan
    from custom_components.matic_robot.verified_completion import completion_duration

    active = ActivePlan.parse(
        {
            "plan_id": "home",
            "room_id": "kitchen",
            "active_segment_started": START.isoformat(),
        }
    )
    assert active is not None
    now = START + timedelta(seconds=42)
    assert completion_duration(300, active, "home", "kitchen", now) == 300
    assert completion_duration(None, active, "home", "kitchen", now) == 42
    assert completion_duration(0, active, "home", "kitchen", START) is None
    assert completion_duration(None, active, "other", "kitchen", now) is None
    assert completion_duration(None, active, "home", "other", now) is None
    assert completion_duration(None, None, "home", "kitchen", now) is None
