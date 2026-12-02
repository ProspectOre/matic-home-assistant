"""Cadence accounting tests."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from homeassistant.util import dt as dt_util

from custom_components.matic_robot.cadence_accounting import (
    apply_verified_cadence as _apply_verified_cadence,
)
from custom_components.matic_robot.client.models import (
    CleaningModeResult,
    CleaningSession,
    CleaningSessionRecord,
)
from custom_components.matic_robot.native_history import (
    reconcile_pending_native_history,
    record_native_completion,
    remember_native_reconciliation,
)
from custom_components.matic_robot.plan_model import (
    CleaningRoom,
    plan_floor_token,
    room_cadence_identity,
)
from tests.cadence_test_support import _CADENCE_COMPLETION_CASES, _floor
from tests.plans.fakes import memory_manager


@pytest.mark.parametrize("case", _CADENCE_COMPLETION_CASES)
async def test_late_native_completion_advances_shared_schedule_exactly_once(
    hass,
    case: tuple[dict, dict[str, int], dict[str, int]],
) -> None:
    cadence_policy, initial_progress, expected_progress = case
    policy = {"scope": "shared", **cadence_policy}
    manager = memory_manager(hass)
    identity = room_cadence_identity(_floor(), "room-a")
    normal = CleaningRoom("room-a", "Kitchen", "vacuum", "standard")
    await manager.catalog.async_save_plan(
        "serial",
        "home",
        {
            "name": "Home",
            "rooms": [
                {
                    "room_id": normal.room_id,
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                    "cadence": policy,
                }
            ],
        },
        room_identities={normal.room_id: identity},
        floor_token=plan_floor_token(_floor()),
    )
    robot = manager.repository.robot("serial")
    schedule = robot["shared_room_cadence"][normal.room_id]
    schedule["progress"] = initial_progress.copy()
    _rooms, snapshots = manager.cadence.resolve_cadence(
        "serial",
        "home",
        [normal],
        room_identities={normal.room_id: identity},
    )
    snapshot = {
        **snapshots[normal.room_id],
        "identity": identity,
    }
    due_room = CleaningRoom(
        normal.room_id,
        normal.name,
        snapshot["effective_cleaning_mode"],
        snapshot["effective_coverage_setting"],
    )
    await manager.ledger.async_begin_run(
        "serial", "home", "run-late", 1, trigger="user", service="test"
    )
    await manager.recovery.async_set_recovery_checkpoint(
        "serial",
        "run-late",
        {"cadence_by_room": {normal.room_id: snapshot}, "completed_room_ids": []},
    )
    dispatched_at = datetime.now(UTC)
    await manager.ledger.async_mark_interrupted(
        "serial",
        "home",
        due_room,
        "delayed stop settlement",
        native_reconciliation={
            "plan_id": "home",
            "room_id": normal.room_id,
            "room": normal.name,
            "dispatched_at": dispatched_at.isoformat(),
            "cleaning_mode": due_room.cleaning_mode,
            "run_id": "run-late",
        },
    )

    assert await manager.ledger.native.async_mark_completed(
        "serial",
        "home",
        due_room,
        dispatched_at=dispatched_at,
        completed_at=dt_util.utcnow().isoformat(),
        duration_seconds=30,
        room_identity=identity,
    )
    assert schedule["progress"] == expected_progress
    assert not await manager.ledger.native.async_mark_completed(
        "serial", "home", due_room, dispatched_at=dispatched_at
    )
    assert schedule["progress"] == expected_progress
    assert robot["rotations"]["home"]["rooms"][normal.room_id]["completed_runs"] == 1
    assert len(robot["native_completion_dedup"]) == 1


@pytest.mark.parametrize("case", _CADENCE_COMPLETION_CASES)
async def test_startup_reconciliation_does_not_duplicate_committed_cadence(
    hass,
    case: tuple[dict, dict[str, int], dict[str, int]],
):
    cadence_policy, initial_progress, expected_progress = case
    policy = {"scope": "shared", **cadence_policy}
    manager = memory_manager(hass)
    floor = _floor()
    identity = room_cadence_identity(floor, "room-a")
    normal = CleaningRoom("room-a", "Kitchen", "vacuum", "standard")
    await manager.catalog.async_save_plan(
        "serial",
        "home",
        {
            "name": "Home",
            "rooms": [
                {
                    "room_id": "room-a",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                    "cadence": policy,
                }
            ],
        },
        room_identities={"room-a": identity},
        floor_token=plan_floor_token(floor),
    )
    robot = manager.repository.robot("serial")
    schedule = robot["shared_room_cadence"]["room-a"]
    schedule["progress"] = initial_progress.copy()
    _effective, snapshots = manager.cadence.resolve_cadence(
        "serial",
        "home",
        [normal],
        room_identities={"room-a": identity},
    )
    snapshot = {
        **snapshots["room-a"],
        "identity": identity,
    }
    completed_room = CleaningRoom(
        "room-a",
        "Kitchen",
        snapshot["effective_cleaning_mode"],
        snapshot["effective_coverage_setting"],
    )
    assert _apply_verified_cadence(
        robot,
        "home",
        completed_room,
        snapshot,
        current_identity=identity,
        validate_current_identity=True,
    )
    assert schedule["progress"] == expected_progress
    now = dt_util.utcnow()
    dispatched_at = now - timedelta(seconds=30)
    record_native_completion(
        robot,
        "home",
        completed_room,
        completed_at=(now - timedelta(seconds=1)).isoformat(),
        duration_seconds=29,
        room_settings=completed_room,
    )
    completed_mode = completed_room.cleaning_mode
    pending = {
        "plan_id": "home",
        "room_id": "room-a",
        "room": "Kitchen",
        "dispatched_at": dispatched_at.isoformat(),
        "expires_at": (now + timedelta(minutes=5)).isoformat(),
        "cleaning_mode": completed_mode,
        "run_id": "restart-run",
        "cadence_state": snapshot,
    }
    robot["pending_native_reconciliation"] = pending
    remember_native_reconciliation(robot, pending)
    record = CleaningSessionRecord(
        b"native-session",
        CleaningSession(
            (now - timedelta(seconds=31)).isoformat(),
            (now - timedelta(seconds=1)).isoformat(),
            29,
            ("Kitchen",),
            (("Kitchen", 29),),
            None,
            ("Kitchen",),
            vacuum_completed_rooms=(("Kitchen",) if completed_mode == "vacuum" else ()),
            combined_completed_rooms=(
                ("Kitchen",) if completed_mode == "vacuum_and_mop" else ()
            ),
            mode_results=(
                CleaningModeResult("Kitchen", completed_mode, "completed", 29),
            ),
        ),
    )

    reconciled = []
    assert (
        reconcile_pending_native_history(
            robot, floor, [record], on_reconciled=reconciled.append
        )
        is True
    )
    completed = robot["rotations"]["home"]["rooms"]["room-a"]
    assert completed["completed_runs"] == 1
    assert schedule["progress"] == expected_progress
    assert len(reconciled) == 1
    assert "pending_native_reconciliation" not in robot


async def test_older_room_completion_does_not_dedupe_a_new_dispatch(hass):
    manager = memory_manager(hass)
    floor = _floor()
    room = CleaningRoom("room-a", "Kitchen", "vacuum", "standard")
    now = dt_util.utcnow()
    robot = manager.repository.robot("serial")
    record_native_completion(
        robot,
        "home",
        room,
        completed_at=(now - timedelta(minutes=2)).isoformat(),
        duration_seconds=60,
        room_settings=room,
    )
    robot["pending_native_reconciliation"] = {
        "plan_id": "home",
        "room_id": room.room_id,
        "room": room.name,
        "dispatched_at": (now - timedelta(seconds=30)).isoformat(),
        "expires_at": (now + timedelta(minutes=5)).isoformat(),
        "cleaning_mode": "vacuum",
        "run_id": "second-run",
    }
    record = CleaningSessionRecord(
        b"second-native-session",
        CleaningSession(
            (now - timedelta(seconds=31)).isoformat(),
            (now - timedelta(seconds=1)).isoformat(),
            30,
            (room.name,),
            ((room.name, 30),),
            True,
            (room.name,),
        ),
    )

    assert reconcile_pending_native_history(robot, floor, [record]) is True
    assert robot["rotations"]["home"]["rooms"][room.room_id]["completed_runs"] == 2
    assert "pending_native_reconciliation" not in robot


async def test_joining_shared_schedule_adopts_its_policy_and_progress(hass):
    manager = memory_manager(hass)
    identity = room_cadence_identity(_floor(), "room-a")
    first = {
        "name": "Kitchen plan",
        "rooms": [
            {
                "room_id": "room-a",
                "cleaning_mode": "vacuum",
                "coverage_setting": "standard",
                "cadence": {"scope": "shared", "mop_every_n": 3},
            }
        ],
    }
    await manager.catalog.async_save_plan(
        "serial",
        "first",
        first,
        room_identities={"room-a": identity},
        floor_token=plan_floor_token(_floor()),
    )
    schedule = manager.repository.robot("serial")["shared_room_cadence"]["room-a"]
    schedule["progress"] = {"mop": 2, "coverage": 1}
    revision = schedule["revision"]

    await manager.catalog.async_save_plan(
        "serial",
        "second",
        {
            "name": "Guest plan",
            "rooms": [
                {
                    "room_id": "room-a",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                    "cadence": {"scope": "shared", "mop_every_n": 7},
                }
            ],
        },
        room_identities={"room-a": identity},
        floor_token=plan_floor_token(_floor()),
    )

    assert (
        manager.catalog.plan("serial", "second")["rooms"][0]["cadence"]["mop_every_n"]
        == 3
    )
    assert schedule["policy"]["mop_every_n"] == 3
    assert schedule["progress"] == {"mop": 2, "coverage": 1}
    assert schedule["revision"] == revision


@pytest.mark.parametrize(
    ("join_existing", "expected_progress", "expected_shared_policy"),
    [
        pytest.param(
            False,
            {"mop": 0, "coverage": 0},
            {"mop_every_n": 2, "coverage_every_n": None},
            id="fresh-shared-schedule",
        ),
        pytest.param(
            True,
            {"mop": 2, "coverage": 1},
            {"mop_every_n": 4, "coverage_every_n": 3},
            id="adopts-existing-shared-schedule",
        ),
    ],
)
async def test_private_to_shared_uses_shared_state_not_private_progress(
    hass,
    join_existing: bool,
    expected_progress: dict[str, int],
    expected_shared_policy: dict[str, int | None],
) -> None:
    manager = memory_manager(hass)
    floor = _floor()
    identity = room_cadence_identity(floor, "room-a")
    private_plan = {
        "name": "Kitchen plan",
        "rooms": [
            {
                "room_id": "room-a",
                "cleaning_mode": "vacuum",
                "coverage_setting": "standard",
                "cadence": {"scope": "plan", "mop_every_n": 2},
            }
        ],
    }
    await manager.catalog.async_save_plan(
        "serial", "home", private_plan, room_identities={"room-a": identity}
    )
    manager.repository.robot("serial")["plan_room_cadence"]["home"]["room-a"] = {
        "identity": identity,
        "progress": {"mop": 1, "coverage": 0},
    }
    assert manager.cadence.cadence_progress("serial", "home", "room-a")["mop"] == 1
    if join_existing:
        await manager.catalog.async_save_plan(
            "serial",
            "existing-shared",
            {
                "name": "Existing shared schedule",
                "rooms": [
                    {
                        "room_id": "room-a",
                        "cleaning_mode": "vacuum",
                        "coverage_setting": "standard",
                        "cadence": {
                            "scope": "shared",
                            "mop_every_n": 4,
                            "coverage_every_n": 3,
                            "periodic_coverage_setting": "quick",
                        },
                    }
                ],
            },
            room_identities={"room-a": identity},
            floor_token=plan_floor_token(floor),
        )
        manager.repository.robot("serial")["shared_room_cadence"]["room-a"][
            "progress"
        ] = {
            "mop": 2,
            "coverage": 1,
        }
    else:
        assert "room-a" not in manager.repository.robot("serial")["shared_room_cadence"]

    shared_plan = {
        **private_plan,
        "rooms": [
            {
                **private_plan["rooms"][0],
                "cadence": {"scope": "shared", "mop_every_n": 2},
            }
        ],
    }
    await manager.catalog.async_save_plan(
        "serial",
        "home",
        shared_plan,
        room_identities={"room-a": identity},
        floor_token=plan_floor_token(floor),
    )

    schedule = manager.repository.robot("serial")["shared_room_cadence"]["room-a"]
    assert schedule["identity"] == identity
    assert schedule["floor_token"] == plan_floor_token(floor)
    assert schedule["progress"] == expected_progress
    assert (
        manager.cadence.cadence_progress("serial", "home", "room-a")
        == expected_progress
    )
    assert (
        manager.catalog.plan("serial", "home")["rooms"][0]["cadence"]["mop_every_n"]
        == expected_shared_policy["mop_every_n"]
    )
    assert (
        manager.catalog.plan("serial", "home")["rooms"][0]["cadence"][
            "coverage_every_n"
        ]
        == expected_shared_policy["coverage_every_n"]
    )


@pytest.mark.parametrize("scope", ["plan", "shared"])
async def test_cadence_interval_edit_preserves_progress_and_next_clean_state(
    hass, scope: str
) -> None:
    manager = memory_manager(hass)
    floor = _floor()
    identity = room_cadence_identity(floor, "room-a")
    initial_cadence = {
        "scope": scope,
        "mop_every_n": 4,
        "coverage_every_n": 5,
        "periodic_coverage_setting": "quick",
        "do_mop_next": False,
        "do_coverage_next": True,
    }
    plan = {
        "name": "Kitchen plan",
        "rooms": [
            {
                "room_id": "room-a",
                "cleaning_mode": "vacuum",
                "coverage_setting": "standard",
                "cadence": initial_cadence,
            }
        ],
    }
    await manager.catalog.async_save_plan(
        "serial",
        "home",
        plan,
        room_identities={"room-a": identity},
        floor_token=plan_floor_token(floor),
    )
    if scope == "shared":
        manager.repository.robot("serial")["shared_room_cadence"]["room-a"][
            "progress"
        ] = {
            "mop": 2,
            "coverage": 3,
        }
    else:
        manager.repository.robot("serial")["plan_room_cadence"]["home"]["room-a"] = {
            "identity": identity,
            "progress": {"mop": 2, "coverage": 3},
        }
    changed = {
        **plan,
        "rooms": [
            {
                **plan["rooms"][0],
                "cadence": {
                    **initial_cadence,
                    "mop_every_n": 3,
                    "coverage_every_n": 4,
                },
            }
        ],
    }

    await manager.catalog.async_save_plan(
        "serial",
        "home",
        changed,
        room_identities={"room-a": identity},
        floor_token=plan_floor_token(floor),
    )

    room = CleaningRoom("room-a", "Kitchen", "vacuum", "standard")
    _effective, snapshots = manager.cadence.resolve_cadence(
        "serial",
        "home",
        [room],
        room_identities={"room-a": identity},
        floor_token=plan_floor_token(floor),
    )
    assert manager.cadence.cadence_progress("serial", "home", "room-a") == {
        "mop": 2,
        "coverage": 3,
    }
    assert snapshots["room-a"]["mop_every_n"] == 3
    assert snapshots["room-a"]["coverage_every_n"] == 4
    assert snapshots["room-a"]["mop_due"] is True
    assert snapshots["room-a"]["coverage_due"] is True
    assert snapshots["room-a"]["do_mop_next"] is False
    assert snapshots["room-a"]["do_coverage_next"] is True


@pytest.mark.parametrize("scope", ["plan", "shared"])
async def test_disable_and_reenable_cadence_pauses_and_resumes_progress(
    hass, scope: str
) -> None:
    manager = memory_manager(hass)
    floor = _floor()
    identity = room_cadence_identity(floor, "room-a")
    active_cadence = {
        "scope": scope,
        "mop_every_n": 2,
        "coverage_every_n": 2,
        "periodic_coverage_setting": "quick",
        "do_mop_next": False,
        "do_coverage_next": True,
    }
    plan = {
        "name": "Kitchen plan",
        "rooms": [
            {
                "room_id": "room-a",
                "cleaning_mode": "vacuum",
                "coverage_setting": "standard",
                "cadence": active_cadence,
            }
        ],
    }
    await manager.catalog.async_save_plan(
        "serial",
        "home",
        plan,
        room_identities={"room-a": identity},
        floor_token=plan_floor_token(floor),
    )
    if scope == "shared":
        manager.repository.robot("serial")["shared_room_cadence"]["room-a"][
            "progress"
        ] = {
            "mop": 1,
            "coverage": 1,
        }
    else:
        manager.repository.robot("serial")["plan_room_cadence"]["home"]["room-a"] = {
            "identity": identity,
            "progress": {"mop": 1, "coverage": 1},
        }
    room = CleaningRoom("room-a", "Kitchen", "vacuum", "standard")
    _effective, before = manager.cadence.resolve_cadence(
        "serial",
        "home",
        [room],
        room_identities={"room-a": identity},
        floor_token=plan_floor_token(floor),
    )
    assert before["room-a"]["mop_due"] is True
    assert before["room-a"]["coverage_due"] is True

    disabled = {
        **plan,
        "rooms": [
            {
                **plan["rooms"][0],
                "cadence": {
                    **active_cadence,
                    "mop_every_n": None,
                    "coverage_every_n": None,
                    "periodic_coverage_setting": None,
                    "do_mop_next": False,
                    "do_coverage_next": False,
                },
            }
        ],
    }
    await manager.catalog.async_save_plan(
        "serial",
        "home",
        disabled,
        room_identities={"room-a": identity},
        floor_token=plan_floor_token(floor),
    )
    _effective, paused = manager.cadence.resolve_cadence(
        "serial",
        "home",
        [room],
        room_identities={"room-a": identity},
        floor_token=plan_floor_token(floor),
    )
    assert manager.cadence.cadence_progress("serial", "home", "room-a") == {
        "mop": 1,
        "coverage": 1,
    }
    assert paused["room-a"]["schedule_active"] is False
    assert paused["room-a"]["mop_due"] is False
    assert paused["room-a"]["coverage_due"] is False

    await manager.catalog.async_save_plan(
        "serial",
        "home",
        plan,
        room_identities={"room-a": identity},
        floor_token=plan_floor_token(floor),
    )
    _effective, resumed = manager.cadence.resolve_cadence(
        "serial",
        "home",
        [room],
        room_identities={"room-a": identity},
        floor_token=plan_floor_token(floor),
    )
    assert manager.cadence.cadence_progress("serial", "home", "room-a") == {
        "mop": 1,
        "coverage": 1,
    }
    assert resumed["room-a"]["mop_due"] is True
    assert resumed["room-a"]["coverage_due"] is True
    assert resumed["room-a"]["do_mop_next"] is False
    assert resumed["room-a"]["do_coverage_next"] is True
