"""Cadence accounting tests."""

from __future__ import annotations

from datetime import UTC, datetime

import pytest

from custom_components.matic_robot.native_history import remember_native_reconciliation
from custom_components.matic_robot.plan_model import (
    CadenceBindingError,
    CleaningRoom,
    plan_floor_token,
    room_cadence_identity,
)
from tests.cadence_test_support import _floor
from tests.plans.fakes import memory_manager


def test_room_identity_rejects_a_room_absent_from_the_verified_floor() -> None:
    with pytest.raises(ValueError, match="not present"):
        room_cadence_identity(_floor(), "retired-room")


def test_native_reconciliation_replaces_malformed_dedup_ledger() -> None:
    robot = {"native_completion_dedup": {"unexpected": "mapping"}}
    pending = {
        "plan_id": "home",
        "room_id": "room-a",
        "run_id": "run-one",
        "dispatched_at": "2026-09-25T12:00:00+00:00",
    }

    remember_native_reconciliation(robot, pending)

    assert len(robot["native_completion_dedup"]) == 1
    assert len(robot["native_completion_dedup"][0]) == 64
    assert all(
        char in "0123456789abcdef" for char in robot["native_completion_dedup"][0]
    )


async def test_active_shared_cadence_requires_verified_binding_without_mutation(
    hass,
) -> None:
    manager = memory_manager(hass)
    before = manager.catalog.plans("serial")

    with pytest.raises(CadenceBindingError, match="verified floor and room binding"):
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
                        "cadence": {"scope": "shared", "mop_every_n": 3},
                    }
                ],
            },
        )

    assert manager.catalog.plans("serial") == before
    assert manager.repository.robot("serial")["shared_room_cadence"] == {}


async def test_active_shared_cadence_rejects_malformed_binding_tokens(hass) -> None:
    manager = memory_manager(hass)

    with pytest.raises(CadenceBindingError):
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
                        "cadence": {"scope": "shared", "mop_every_n": 3},
                    }
                ],
            },
            floor_token="synthetic-floor-token",
            room_identities={"room-a": "f" * 64},
        )

    assert manager.repository.robot("serial")["shared_room_cadence"] == {}


async def test_bound_shared_definition_can_be_saved_while_floor_is_temporarily_stale(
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
        floor_token=plan_floor_token(floor),
        room_identities={"room-a": identity},
    )
    schedule = manager.repository.robot("serial")["shared_room_cadence"]["room-a"]
    schedule["progress"] = {"mop": 2, "coverage": 1}

    await manager.catalog.async_save_plan("serial", "home", plan)

    assert schedule["identity"] == identity
    assert schedule["floor_token"] == plan_floor_token(floor)
    assert schedule["progress"] == {"mop": 2, "coverage": 1}


async def test_disabling_bound_shared_schedule_reuses_inherited_identity_when_stale(
    hass,
) -> None:
    manager = memory_manager(hass)
    floor = _floor()
    identity = room_cadence_identity(floor, "room-a")
    active = {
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
        active,
        floor_token=plan_floor_token(floor),
        room_identities={"room-a": identity},
    )
    schedule = manager.repository.robot("serial")["shared_room_cadence"]["room-a"]
    schedule["progress"] = {"mop": 2, "coverage": 1}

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
                    "cadence": {"scope": "shared"},
                }
            ],
        },
    )

    assert schedule["identity"] == identity
    assert schedule["floor_token"] == plan_floor_token(floor)
    assert schedule["progress"] == {"mop": 2, "coverage": 1}
    assert (
        manager.catalog.plan("serial", "home")["rooms"][0]["cadence"]["mop_every_n"]
        is None
    )


async def test_shared_floor_rebind_resets_progress_with_stable_room_identity(
    hass,
) -> None:
    manager = memory_manager(hass)
    floor_token_a = "a" * 64
    floor_token_b = "b" * 64
    identity = "c" * 64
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
        floor_token=floor_token_a,
        room_identities={"room-a": identity},
    )
    schedule = manager.repository.robot("serial")["shared_room_cadence"]["room-a"]
    schedule["progress"] = {"mop": 2, "coverage": 1}

    await manager.catalog.async_save_plan(
        "serial",
        "home",
        plan,
        floor_token=floor_token_b,
        room_identities={"room-a": identity},
    )

    assert schedule["identity"] == identity
    assert schedule["floor_token"] == floor_token_b
    assert schedule["progress"] == {"mop": 0, "coverage": 0}


async def test_new_shared_join_requires_a_verified_binding(hass) -> None:
    manager = memory_manager(hass)
    floor = _floor()
    identity = room_cadence_identity(floor, "room-a")
    shared_plan = {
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
        shared_plan,
        floor_token=plan_floor_token(floor),
        room_identities={"room-a": identity},
    )
    schedule_before = manager.repository.robot("serial")["shared_room_cadence"][
        "room-a"
    ].copy()

    with pytest.raises(CadenceBindingError):
        await manager.catalog.async_save_plan("serial", "joining-plan", shared_plan)

    assert "joining-plan" not in manager.catalog.plans("serial")
    assert (
        manager.repository.robot("serial")["shared_room_cadence"]["room-a"]
        == schedule_before
    )


async def test_disabled_shared_policy_does_not_create_unbound_schedule(hass) -> None:
    manager = memory_manager(hass)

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
                    "cadence": {"scope": "shared"},
                }
            ],
        },
    )

    assert manager.repository.robot("serial")["shared_room_cadence"] == {}


async def test_verified_managed_completion_advances_private_cadence_once(hass) -> None:
    manager = memory_manager(hass)
    identity = room_cadence_identity(_floor(), "room-a")
    room = CleaningRoom("room-a", "Kitchen", "vacuum", "standard")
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
                    "cadence": {"scope": "plan", "mop_every_n": 3},
                }
            ],
        },
        room_identities={room.room_id: identity},
        floor_token=plan_floor_token(_floor()),
    )
    _rooms, snapshots = manager.cadence.resolve_cadence(
        "serial", "home", [room], room_identities={room.room_id: identity}
    )
    snapshot = {**snapshots[room.room_id], "identity": identity}
    await manager.ledger.async_begin_run(
        "serial", "home", "run-1", 1, trigger="user", service="test"
    )
    await manager.ledger.async_mark_started("serial", "home", room, run_id="run-1")
    await manager.recovery.async_set_recovery_checkpoint(
        "serial",
        "run-1",
        {"cadence_by_room": {room.room_id: snapshot}, "completed_room_ids": []},
    )

    await manager.ledger.async_mark_completed("serial", "home", room)
    await manager.ledger.async_mark_completed("serial", "home", room)

    assert manager.cadence.cadence_progress("serial", "home", room.room_id) == {
        "mop": 1,
        "coverage": 0,
    }
    assert manager.repository.store.async_save.await_count >= 1


async def test_checkpoint_save_failure_does_not_leak_frozen_policy(hass):
    manager = memory_manager(hass)
    checkpoint = {
        "cadence_by_room": {
            "room-a": {
                "scope": "shared",
                "schedule_active": True,
                "mop_every_n": None,
                "coverage_every_n": None,
                "periodic_coverage_setting": None,
                "effective_cleaning_mode": "vacuum",
                "effective_coverage_setting": "standard",
                "mop_due": False,
                "coverage_due": False,
            }
        }
    }
    await manager.ledger.async_begin_run(
        "serial", "home", "run-checkpoint", 1, trigger="user", service="test"
    )
    manager.repository.store.async_save.side_effect = OSError("disk unavailable")

    with pytest.raises(OSError, match="disk unavailable"):
        await manager.recovery.async_set_recovery_checkpoint(
            "serial",
            "run-checkpoint",
            checkpoint,
        )

    assert "recovery_checkpoint" not in manager.repository.robot("serial")["last_run"]
    manager.repository.store.async_save.side_effect = None
    await manager.recovery.async_set_recovery_checkpoint(
        "serial",
        "run-checkpoint",
        checkpoint,
    )
    assert (
        "room-a"
        in manager.repository.robot("serial")["last_run"]["recovery_checkpoint"][
            "cadence_by_room"
        ]
    )


async def test_failed_completion_persistence_rolls_back_and_can_retry(hass) -> None:
    manager = memory_manager(hass)
    identity = room_cadence_identity(_floor(), "room-a")
    room = CleaningRoom("room-a", "Kitchen", "vacuum", "standard")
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
                    "cadence": {
                        "scope": "plan",
                        "coverage_every_n": 3,
                        "periodic_coverage_setting": "quick",
                    },
                }
            ],
        },
        room_identities={room.room_id: identity},
    )
    _rooms, snapshots = manager.cadence.resolve_cadence(
        "serial", "home", [room], room_identities={room.room_id: identity}
    )
    snapshot = {**snapshots[room.room_id], "identity": identity}
    await manager.ledger.async_begin_run(
        "serial", "home", "run-fail-save", 1, trigger="user", service="test"
    )
    await manager.recovery.async_set_recovery_checkpoint(
        "serial",
        "run-fail-save",
        {"cadence_by_room": {room.room_id: snapshot}, "completed_room_ids": []},
    )

    manager.repository.store.async_save.side_effect = OSError("disk unavailable")
    with pytest.raises(OSError, match="disk unavailable"):
        await manager.ledger.async_mark_completed("serial", "home", room)

    robot = manager.repository.robot("serial")
    assert robot["last_run"]["recovery_checkpoint"]["completed_room_ids"] == []
    assert manager.cadence.cadence_progress("serial", "home", room.room_id) == {
        "mop": 0,
        "coverage": 0,
    }
    assert robot["rooms"].get(room.room_id, {}).get("completed_runs", 0) == 0

    manager.repository.store.async_save.side_effect = None
    await manager.ledger.async_mark_completed("serial", "home", room)
    assert manager.cadence.cadence_progress("serial", "home", room.room_id) == {
        "mop": 0,
        "coverage": 1,
    }


async def test_failed_cadence_edit_persistence_restores_shared_policy_and_progress(
    hass,
) -> None:
    manager = memory_manager(hass)
    identity = room_cadence_identity(_floor(), "room-a")
    original_policy = {"scope": "shared", "mop_every_n": 3}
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
                    "cadence": original_policy,
                }
            ],
        },
        room_identities={"room-a": identity},
        floor_token=plan_floor_token(_floor()),
    )
    schedule = manager.repository.robot("serial")["shared_room_cadence"]["room-a"]
    schedule["progress"] = {"mop": 2, "coverage": 0}
    old_plan = manager.catalog.plan("serial", "home")

    manager.repository.store.async_save.side_effect = OSError("disk unavailable")
    with pytest.raises(OSError, match="disk unavailable"):
        await manager.catalog.async_save_plan(
            "serial",
            "home",
            {
                **old_plan,
                "rooms": [
                    {
                        "room_id": "room-a",
                        "cleaning_mode": "vacuum",
                        "coverage_setting": "standard",
                        "cadence": {"scope": "shared", "mop_every_n": 5},
                    }
                ],
            },
            room_identities={"room-a": identity},
            floor_token=plan_floor_token(_floor()),
        )

    assert manager.catalog.plan("serial", "home")["rooms"][0]["cadence"] == {
        "scope": "shared",
        "mop_every_n": 3,
        "coverage_every_n": None,
        "periodic_coverage_setting": None,
        "do_mop_next": False,
        "do_coverage_next": False,
    }
    assert manager.repository.robot("serial")["shared_room_cadence"]["room-a"][
        "progress"
    ] == {
        "mop": 2,
        "coverage": 0,
    }


async def test_failed_explicit_reset_restores_progress_and_do_next_policy(hass):
    manager = memory_manager(hass)
    room = CleaningRoom("room-a", "Kitchen", "vacuum", "standard")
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
                    "cadence": {
                        "scope": "plan",
                        "coverage_every_n": 4,
                        "periodic_coverage_setting": "quick",
                        "do_coverage_next": True,
                    },
                }
            ],
        },
    )
    manager.repository.robot("serial")["plan_room_cadence"]["home"][room.room_id] = {
        "progress": {"mop": 0, "coverage": 3},
    }
    manager.repository.store.async_save.side_effect = OSError("disk unavailable")

    with pytest.raises(OSError, match="disk unavailable"):
        await manager.cadence.async_reset_cadence("serial", "home")

    assert manager.cadence.cadence_progress("serial", "home", room.room_id) == {
        "mop": 0,
        "coverage": 3,
    }
    assert (
        manager.catalog.plan("serial", "home")["rooms"][0]["cadence"][
            "do_coverage_next"
        ]
        is True
    )


async def test_removed_room_and_unbound_legacy_progress_start_fresh(hass):
    manager = memory_manager(hass)
    identity = room_cadence_identity(_floor(), "room-a")
    definition = {
        "name": "Home",
        "rooms": [
            {
                "room_id": "room-a",
                "cleaning_mode": "vacuum",
                "coverage_setting": "standard",
                "cadence": {"scope": "plan", "mop_every_n": 3},
            }
        ],
    }
    manager.repository.robot("serial")["plan_room_cadence"]["home"] = {
        "room-a": {"progress": {"mop": 2, "coverage": 0}}
    }
    await manager.catalog.async_save_plan(
        "serial", "home", definition, room_identities={"room-a": identity}
    )
    assert manager.cadence.cadence_progress("serial", "home", "room-a")["mop"] == 0

    manager.repository.robot("serial")["plan_room_cadence"]["home"]["room-a"] = {
        "identity": identity,
        "progress": {"mop": 2, "coverage": 0},
    }
    await manager.catalog.async_save_plan(
        "serial", "home", {"name": "Home", "rooms": []}
    )
    await manager.catalog.async_save_plan(
        "serial", "home", definition, room_identities={"room-a": identity}
    )
    assert manager.cadence.cadence_progress("serial", "home", "room-a")["mop"] == 0


async def test_plan_deletion_is_blocked_during_run_and_atomic_on_failure(hass):
    manager = memory_manager(hass)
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
                }
            ],
        },
    )
    robot = manager.repository.robot("serial")
    robot["plan_room_cadence"]["home"] = {
        "room-a": {"progress": {"mop": 1, "coverage": 0}}
    }
    robot["active_plan"] = {"plan_id": "home", "room_id": "room-a"}
    with pytest.raises(ValueError, match="while it is running"):
        await manager.catalog.async_delete_plan("serial", "home")
    assert "home" in robot["plans"]

    robot["active_plan"] = None
    pending = {
        "plan_id": "home",
        "room_id": "room-a",
        "room": "Kitchen",
        "dispatched_at": datetime.now(UTC).isoformat(),
        "expires_at": "2030-01-01T00:00:00+00:00",
    }
    robot["pending_native_reconciliation"] = pending
    with pytest.raises(ValueError, match="completion is being verified"):
        await manager.catalog.async_delete_plan("serial", "home")
    robot.pop("pending_native_reconciliation")
    manager.repository.store.async_save.side_effect = OSError("disk unavailable")
    with pytest.raises(OSError, match="disk unavailable"):
        await manager.catalog.async_delete_plan("serial", "home")
    assert "home" in manager.repository.robot("serial")["plans"]
    assert manager.cadence.cadence_progress("serial", "home", "room-a")["mop"] == 1


async def test_shared_due_cadence_is_available_to_tracked_manual_room_run(hass) -> None:
    manager = memory_manager(hass)
    identity = room_cadence_identity(_floor(), "room-a")
    room = CleaningRoom("room-a", "Kitchen", "vacuum", "standard")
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
        room_identities={room.room_id: identity},
        floor_token=plan_floor_token(_floor()),
    )
    manager.repository.robot("serial")["shared_room_cadence"][room.room_id][
        "progress"
    ] = {
        "mop": 1,
        "coverage": 0,
    }

    effective, snapshots = manager.cadence.resolve_cadence(
        "serial",
        "quick_clean",
        [room],
        use_shared_schedule=True,
        room_identities={room.room_id: identity},
    )

    assert effective == [
        CleaningRoom("room-a", "Kitchen", "vacuum_and_mop", "standard")
    ]
    assert snapshots[room.room_id]["scope"] == "shared"
    assert snapshots[room.room_id]["mop_due"] is True
