"""Cadence accounting tests."""

from __future__ import annotations

from datetime import timedelta

import pytest
from homeassistant.util import dt as dt_util

from custom_components.matic_robot.client.models import (
    CleaningModeResult,
    CleaningSession,
    CleaningSessionRecord,
)
from custom_components.matic_robot.native_history import (
    reconcile_pending_native_history,
)
from custom_components.matic_robot.plan_model import (
    CleaningRoom,
    plan_floor_token,
    room_cadence_identity,
)
from tests.cadence_test_support import _CADENCE_COMPLETION_CASES, _floor
from tests.plans.fakes import memory_manager


async def test_leaving_shared_schedule_clears_private_progress_before_starting_fresh(
    hass,
) -> None:
    manager = memory_manager(hass)
    floor = _floor()
    identity = room_cadence_identity(floor, "room-a")
    plan = {
        "name": "Home",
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
        "home",
        plan,
        room_identities={"room-a": identity},
        floor_token=plan_floor_token(floor),
    )
    manager.repository.robot("serial")["plan_room_cadence"]["home"]["room-a"] = {
        "progress": {"mop": 2, "coverage": 1}
    }

    await manager.catalog.async_save_plan(
        "serial",
        "home",
        {
            **plan,
            "rooms": [
                {
                    **plan["rooms"][0],
                    "cadence": {"scope": "plan", "mop_every_n": 4},
                }
            ],
        },
    )

    assert manager.cadence.cadence_progress("serial", "home", "room-a") == {
        "mop": 0,
        "coverage": 0,
    }


async def test_shared_schedule_floor_token_is_checked_even_when_room_matches(
    hass,
) -> None:
    manager = memory_manager(hass)
    room = CleaningRoom("room-a", "Kitchen", "vacuum", "standard")
    floor = _floor()
    await manager.catalog.async_save_plan(
        "serial",
        "home",
        {
            "name": "Home",
            "rooms": [
                {
                    "room_id": room.room_id,
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                    "cadence": {"scope": "shared", "mop_every_n": 2},
                }
            ],
        },
        room_identities={room.room_id: room_cadence_identity(floor, room.room_id)},
        floor_token=plan_floor_token(floor),
    )

    with pytest.raises(ValueError, match="different map"):
        manager.cadence.resolve_cadence(
            "serial",
            "home",
            [room],
            floor_token=plan_floor_token(_floor(mission_id=8)),
            room_identities={room.room_id: room_cadence_identity(floor, room.room_id)},
        )


@pytest.mark.parametrize("case", _CADENCE_COMPLETION_CASES)
async def test_late_native_reconciliation_credits_frozen_cadence_once(
    hass,
    case: tuple[dict, dict[str, int], dict[str, int]],
) -> None:
    cadence_policy, initial_progress, expected_progress = case
    policy = {"scope": "plan", **cadence_policy}
    manager = memory_manager(hass)
    floor = _floor()
    identity = room_cadence_identity(floor, "room-a")
    room = CleaningRoom("room-a", "Kitchen", "vacuum", "standard")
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
    )
    manager.repository.robot("serial")["plan_room_cadence"]["home"]["room-a"] = {
        "identity": identity,
        "progress": initial_progress.copy(),
    }
    _effective, snapshots = manager.cadence.resolve_cadence(
        "serial", "home", [room], room_identities={"room-a": identity}
    )
    snapshot = {
        **snapshots["room-a"],
        "identity": identity,
    }
    now = dt_util.utcnow()
    dispatched_at = now - timedelta(seconds=30)
    robot = manager.repository.robot("serial")
    robot["pending_native_reconciliation"] = {
        "plan_id": "home",
        "room_id": "room-a",
        "room": "Kitchen",
        "dispatched_at": dispatched_at.isoformat(),
        "expires_at": (now + timedelta(minutes=5)).isoformat(),
        "cleaning_mode": snapshot["effective_cleaning_mode"],
        "run_id": "late-run",
        "cadence_state": snapshot,
    }
    completed_mode = snapshot["effective_cleaning_mode"]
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

    assert reconcile_pending_native_history(robot, floor, [record]) is True
    assert (
        manager.cadence.cadence_progress("serial", "home", "room-a")
        == expected_progress
    )
    assert robot["rotations"]["home"]["rooms"]["room-a"]["completed_runs"] == 1
    assert "pending_native_reconciliation" not in robot


@pytest.mark.parametrize("scope", ("plan", "shared"))
@pytest.mark.parametrize(
    ("identity_case", "expected_mop_progress"),
    (
        ("missing", 1),
        ("malformed", 1),
        ("matching", 0),
        ("mismatch", 1),
    ),
)
async def test_manager_native_reconciliation_requires_checkpoint_identity(
    hass, scope, identity_case, expected_mop_progress
):
    """Manager reconciliation credits only a current, matching room identity."""
    manager = memory_manager(hass)
    floor = _floor()
    room = CleaningRoom("room-a", "Kitchen", "vacuum", "standard")
    current_identity = room_cadence_identity(floor, room.room_id)
    policy = {"scope": scope, "mop_every_n": 2}
    await manager.catalog.async_save_plan(
        "serial",
        "home",
        {
            "name": "Home",
            "rooms": [
                {
                    "room_id": room.room_id,
                    "cleaning_mode": room.cleaning_mode,
                    "coverage_setting": room.coverage_setting,
                    "cadence": policy,
                }
            ],
        },
        room_identities={room.room_id: current_identity},
        floor_token=plan_floor_token(floor),
    )
    robot = manager.repository.robot("serial")
    if scope == "shared":
        cadence_record = robot["shared_room_cadence"][room.room_id]
    else:
        cadence_record = (
            robot["plan_room_cadence"]
            .setdefault("home", {})
            .setdefault(room.room_id, {"identity": current_identity})
        )
    cadence_record["progress"] = {"mop": 1, "coverage": 0}
    _effective_rooms, snapshots = manager.cadence.resolve_cadence(
        "serial",
        "home",
        [room],
        floor_token=plan_floor_token(floor),
        room_identities={room.room_id: current_identity},
    )
    cadence_state = dict(snapshots[room.room_id])
    if identity_case == "matching":
        cadence_state["identity"] = current_identity
    elif identity_case == "mismatch":
        cadence_state["identity"] = "b" * 64
    elif identity_case == "malformed":
        cadence_state["identity"] = "not-a-room-identity"

    effective_room = CleaningRoom(
        room.room_id,
        room.name,
        cadence_state["effective_cleaning_mode"],
        cadence_state["effective_coverage_setting"],
    )
    run_id = f"identity-{scope}-{identity_case}"
    await manager.ledger.async_begin_run(
        "serial", "home", run_id, 1, trigger="user", service="test"
    )
    await manager.recovery.async_set_recovery_checkpoint(
        "serial",
        run_id,
        {
            "cadence_by_room": {room.room_id: cadence_state},
            "completed_room_ids": [],
        },
    )
    now = dt_util.utcnow()
    dispatched_at = now - timedelta(seconds=30)
    await manager.ledger.async_mark_interrupted(
        "serial",
        "home",
        effective_room,
        "delayed native completion",
        native_reconciliation={
            "plan_id": "home",
            "room_id": room.room_id,
            "room": room.name,
            "dispatched_at": dispatched_at.isoformat(),
            "expires_at": (now + timedelta(minutes=5)).isoformat(),
            "cleaning_mode": effective_room.cleaning_mode,
            "coverage_setting": effective_room.coverage_setting,
            "run_id": run_id,
        },
    )
    pending = robot.get("pending_native_reconciliation")
    assert isinstance(pending, dict)
    if identity_case == "missing":
        stored_state = pending.get("cadence_state")
        assert isinstance(stored_state, dict)
        assert "identity" not in stored_state
    elif identity_case == "malformed":
        assert "cadence_state" not in pending
    else:
        stored_state = pending.get("cadence_state")
        assert isinstance(stored_state, dict)
        expected_identity = (
            current_identity if identity_case == "matching" else "b" * 64
        )
        assert stored_state["identity"] == expected_identity
    record = CleaningSessionRecord(
        b"identity-reconciliation-session",
        CleaningSession(
            (now - timedelta(seconds=31)).isoformat(),
            (now - timedelta(seconds=1)).isoformat(),
            30,
            (room.name,),
            ((room.name, 30),),
            None,
            (room.name,),
            combined_completed_rooms=(room.name,),
            mode_results=(
                CleaningModeResult(
                    room.name, effective_room.cleaning_mode, "completed", 30
                ),
            ),
        ),
    )

    assert await manager.ledger.native.async_import_history("serial", floor, [record])
    assert manager.cadence.cadence_progress("serial", "home", room.room_id)["mop"] == (
        expected_mop_progress
    )
    assert len(robot["native_completion_dedup"]) == 1
    assert "pending_native_reconciliation" not in robot


async def test_late_completion_is_saved_when_current_room_identity_is_unavailable(
    hass, monkeypatch
) -> None:
    manager = memory_manager(hass)
    floor = _floor()
    identity = room_cadence_identity(floor, "room-a")
    room = CleaningRoom("room-a", "Kitchen", "vacuum", "standard")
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
                    "cadence": {"scope": "plan", "mop_every_n": 3},
                }
            ],
        },
        room_identities={"room-a": identity},
    )
    _effective, snapshots = manager.cadence.resolve_cadence(
        "serial", "home", [room], room_identities={"room-a": identity}
    )
    now = dt_util.utcnow()
    robot = manager.repository.robot("serial")
    robot["pending_native_reconciliation"] = {
        "plan_id": "home",
        "room_id": "room-a",
        "room": "Kitchen",
        "dispatched_at": (now - timedelta(seconds=30)).isoformat(),
        "expires_at": (now + timedelta(minutes=5)).isoformat(),
        "cleaning_mode": "vacuum",
        "run_id": "late-run-unbound",
        "cadence_state": {**snapshots["room-a"], "identity": identity},
    }
    record = CleaningSessionRecord(
        b"native-session-unbound",
        CleaningSession(
            (now - timedelta(seconds=31)).isoformat(),
            (now - timedelta(seconds=1)).isoformat(),
            29,
            ("Kitchen",),
            (("Kitchen", 29),),
            True,
            ("Kitchen",),
        ),
    )

    def unavailable_identity(*_args):
        raise ValueError("map identity unavailable")

    monkeypatch.setattr(
        "custom_components.matic_robot.native_history.room_cadence_identity",
        unavailable_identity,
    )

    assert reconcile_pending_native_history(robot, floor, [record]) is True

    assert robot["rotations"]["home"]["rooms"]["room-a"]["completed_runs"] == 1
    assert len(robot["native_completion_dedup"]) == 1
    assert manager.cadence.cadence_progress("serial", "home", "room-a") == {
        "mop": 0,
        "coverage": 0,
    }


def test_cadence_identity_ignores_room_rename_but_not_floor_identity() -> None:
    original = _floor()
    renamed = _floor(name="Kitchen renamed")
    second_floor = _floor(mission_id=8)
    assert room_cadence_identity(original, "room-a") == room_cadence_identity(
        renamed, "room-a"
    )
    assert room_cadence_identity(original, "room-a") != room_cadence_identity(
        second_floor, "room-a"
    )
    assert plan_floor_token(original) == plan_floor_token(renamed)
