"""Cadence accounting tests."""

from __future__ import annotations

from copy import deepcopy
from datetime import timedelta

import pytest
from homeassistant.util import dt as dt_util

from custom_components.matic_robot.cadence_accounting import (
    apply_verified_cadence as _apply_verified_cadence,
)
from custom_components.matic_robot.cadence_accounting import validated_cadence_snapshots
from custom_components.matic_robot.plan_model import (
    CleaningRoom,
    plan_floor_token,
    room_cadence_identity,
)
from tests.cadence_test_support import _floor
from tests.plans.fakes import memory_manager


async def test_pending_reconciliation_only_blocks_its_room_schedule_edit(hass):
    manager = memory_manager(hass)
    room = CleaningRoom("room-a", "Kitchen", "vacuum", "standard")
    identity = room_cadence_identity(_floor(), room.room_id)
    plan = {
        "name": "Home",
        "rooms": [
            {
                "room_id": room.room_id,
                "cleaning_mode": "vacuum",
                "coverage_setting": "standard",
                "cadence": {"scope": "plan", "mop_every_n": 3},
            }
        ],
    }
    await manager.catalog.async_save_plan(
        "serial", "home", plan, room_identities={room.room_id: identity}
    )
    dispatched_at = dt_util.utcnow() - timedelta(seconds=5)
    await manager.ledger.async_mark_interrupted(
        "serial",
        "home",
        room,
        "The stop is still settling",
        native_reconciliation={
            "plan_id": "home",
            "room_id": room.room_id,
            "room": room.name,
            "dispatched_at": dispatched_at.isoformat(),
            "run_id": "pending-run",
        },
    )

    await manager.catalog.async_save_plan(
        "serial",
        "home",
        {**plan, "name": "Home renamed"},
        room_identities={room.room_id: identity},
    )
    with pytest.raises(ValueError, match="completion is being verified"):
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
            room_identities={room.room_id: identity},
        )


async def test_history_reset_preserves_cadence_and_explicit_reset_clears_it(
    hass,
) -> None:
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
        "progress": {"mop": 2, "coverage": 3}
    }

    await manager.ledger.async_reset_history("serial", "home")
    assert manager.cadence.cadence_progress("serial", "home", room.room_id) == {
        "mop": 2,
        "coverage": 3,
    }
    await manager.cadence.async_reset_cadence("serial", "home")
    assert manager.cadence.cadence_progress("serial", "home", room.room_id) == {
        "mop": 0,
        "coverage": 0,
    }
    assert (
        manager.catalog.plan("serial", "home")["rooms"][0]["cadence"][
            "do_coverage_next"
        ]
        is False
    )


async def test_rejected_active_scope_edit_does_not_erase_private_progress(hass) -> None:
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
                    "cadence": {"scope": "plan", "mop_every_n": 3},
                }
            ],
        },
    )
    manager.repository.robot("serial")["plan_room_cadence"]["home"][room.room_id] = {
        "progress": {"mop": 2, "coverage": 0}
    }
    manager.repository.robot("serial")["active_plan"] = {
        "plan_id": "home",
        "room_id": room.room_id,
    }
    current = manager.catalog.plan("serial", "home")
    current.pop("id")
    current["rooms"][0]["cadence"]["scope"] = "shared"

    with pytest.raises(ValueError, match="cannot change while"):
        await manager.catalog.async_save_plan("serial", "home", current, select=False)

    assert manager.cadence.cadence_progress("serial", "home", room.room_id) == {
        "mop": 2,
        "coverage": 0,
    }


async def test_cadence_resolution_fails_closed_on_stale_private_and_shared_identity(
    hass,
) -> None:
    manager = memory_manager(hass)
    room = CleaningRoom("room-a", "Kitchen", "vacuum", "standard")
    current_identity = room_cadence_identity(_floor(mission_id=8), "room-a")
    original_identity = room_cadence_identity(_floor(), "room-a")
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
        room_identities={room.room_id: original_identity},
    )

    with pytest.raises(ValueError, match="different map"):
        manager.cadence.resolve_cadence(
            "serial",
            "home",
            [room],
            room_identities={room.room_id: current_identity},
        )

    # Private progress is separately bound and must not be credited after a
    # room record has been rebound while retaining an old progress record.
    manager.repository.robot("serial")["plans"]["home"]["rooms"][0].pop(
        "cadence_identity"
    )
    manager.repository.robot("serial")["plan_room_cadence"]["home"][room.room_id] = {
        "identity": original_identity,
        "progress": {"mop": 2, "coverage": 0},
    }
    with pytest.raises(ValueError, match="progress belongs to a different map"):
        manager.cadence.resolve_cadence(
            "serial",
            "home",
            [room],
            room_identities={room.room_id: current_identity},
        )

    manager.repository.robot("serial")["plans"]["home"]["rooms"][0]["cadence"] = {
        "scope": "shared",
        "mop_every_n": 3,
    }
    manager.repository.robot("serial")["shared_room_cadence"][room.room_id] = {
        "identity": original_identity,
        "floor_token": plan_floor_token(_floor()),
        "policy": {"mop_every_n": 3},
        "progress": {"mop": 2, "coverage": 0},
    }
    with pytest.raises(ValueError, match="different map"):
        manager.cadence.resolve_cadence(
            "serial",
            "home",
            [room],
            room_identities={room.room_id: current_identity},
        )


async def test_shared_schedule_is_not_used_when_identity_or_floor_changes(hass) -> None:
    manager = memory_manager(hass)
    room = CleaningRoom("room-a", "Kitchen", "vacuum", "standard")
    identity = room_cadence_identity(_floor(), room.room_id)
    await manager.catalog.async_save_plan(
        "serial",
        "home",
        {"name": "Home", "rooms": [{"room_id": "room-a"}]},
    )
    manager.repository.robot("serial")["shared_room_cadence"][room.room_id] = {
        "identity": identity,
        "floor_token": plan_floor_token(_floor()),
        "policy": {"mop_every_n": 2},
        "progress": {"mop": 1, "coverage": 0},
    }

    with pytest.raises(ValueError, match="different map"):
        manager.cadence.resolve_cadence(
            "serial",
            "home",
            [room],
            floor_token=plan_floor_token(_floor(mission_id=8)),
            use_shared_schedule=True,
        )
    with pytest.raises(ValueError, match="different map"):
        manager.cadence.resolve_cadence(
            "serial",
            "home",
            [room],
            room_identities={
                room.room_id: room_cadence_identity(_floor(mission_id=8), room.room_id)
            },
            use_shared_schedule=True,
        )


async def test_due_shared_policy_without_record_reports_unavailable(hass) -> None:
    manager = memory_manager(hass)
    room = CleaningRoom("room-a", "Kitchen", "vacuum", "standard")
    floor = _floor()
    identity = room_cadence_identity(floor, room.room_id)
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
        room_identities={room.room_id: identity},
        floor_token=plan_floor_token(floor),
    )
    manager.repository.robot("serial")["shared_room_cadence"].pop(room.room_id)

    with pytest.raises(ValueError, match="shared room cadence is unavailable"):
        manager.cadence.resolve_cadence("serial", "home", [room])
    state = manager.cadence.cadence_editor_state("serial", "home", room)
    assert state["cadence_reasons"] == ["shared_schedule_unavailable"]
    assert state["cadence_progress"] is None


async def test_explicit_shared_schedule_editor_explains_missing_and_stale_scope(
    hass,
) -> None:
    manager = memory_manager(hass)
    room = CleaningRoom("room-a", "Kitchen", "vacuum", "standard")
    await manager.catalog.async_save_plan(
        "serial", "home", {"name": "Home", "rooms": [{"room_id": "room-a"}]}
    )
    missing = manager.cadence.cadence_editor_state(
        "serial", "home", room, use_shared_schedule=True
    )
    assert missing["cadence"] is None
    assert missing["cadence_progress"]["schedule_active"] is False

    identity = room_cadence_identity(_floor(), room.room_id)
    manager.repository.robot("serial")["shared_room_cadence"][room.room_id] = {
        "identity": identity,
        "floor_token": plan_floor_token(_floor()),
        "policy": {"mop_every_n": 2},
        "progress": {"mop": 1, "coverage": 0},
    }
    stale = manager.cadence.cadence_editor_state(
        "serial",
        "home",
        room,
        identity=room_cadence_identity(_floor(mission_id=8), room.room_id),
        use_shared_schedule=True,
    )
    assert stale["cadence_reasons"] == ["identity_changed"]
    assert stale["cadence_progress"] is None


async def test_shared_cadence_reset_clears_room_progress_and_one_shot_flags(
    hass,
) -> None:
    manager = memory_manager(hass)
    room = CleaningRoom("room-a", "Kitchen", "vacuum", "standard")
    floor = _floor()
    identity = room_cadence_identity(floor, room.room_id)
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
                    "cadence": {
                        "scope": "shared",
                        "mop_every_n": 3,
                        "do_mop_next": True,
                    },
                }
            ],
        },
        room_identities={room.room_id: identity},
        floor_token=plan_floor_token(floor),
    )
    schedule = manager.repository.robot("serial")["shared_room_cadence"][room.room_id]
    schedule["progress"] = {"mop": 2, "coverage": 1}
    schedule["policy"]["do_coverage_next"] = True

    await manager.cadence.async_reset_cadence("serial", "home", [room.room_id])

    assert manager.cadence.cadence_progress("serial", "home", room.room_id) == {
        "mop": 0,
        "coverage": 0,
    }
    assert schedule["policy"]["do_mop_next"] is False
    assert schedule["policy"]["do_coverage_next"] is False


@pytest.mark.parametrize("guard", ["active", "pending"])
async def test_cadence_reset_is_blocked_during_room_ownership(hass, guard) -> None:
    manager = memory_manager(hass)
    room = CleaningRoom("room-a", "Kitchen", "vacuum", "standard")
    await manager.catalog.async_save_plan(
        "serial",
        "home",
        {
            "name": "Home",
            "rooms": [{"room_id": "room-a", "cadence": {"scope": "plan"}}],
        },
    )
    if guard == "active":
        manager.repository.robot("serial")["active_plan"] = {
            "plan_id": "home",
            "room_id": room.room_id,
        }
        message = "while its plan is running"
    else:
        now = dt_util.utcnow()
        manager.repository.robot("serial")["pending_native_reconciliation"] = {
            "plan_id": "home",
            "room_id": room.room_id,
            "room": room.name,
            "dispatched_at": now.isoformat(),
            "expires_at": (now + timedelta(minutes=5)).isoformat(),
        }
        message = "completion is being verified"

    with pytest.raises(ValueError, match=message):
        await manager.cadence.async_reset_cadence("serial", "home", [room.room_id])


def test_verified_cadence_credit_rejects_stale_and_missing_owners(hass) -> None:
    manager = memory_manager(hass)
    room = CleaningRoom("room-a", "Kitchen", "vacuum_and_mop", "quick")
    robot = manager.repository.robot("serial")
    snapshot = {
        "scope": "shared",
        "schedule_active": True,
        "identity": "a" * 64,
        "mop_due": True,
        "coverage_due": False,
        "mop_every_n": 3,
        "coverage_every_n": None,
        "periodic_coverage_setting": None,
        "effective_cleaning_mode": "vacuum_and_mop",
        "effective_coverage_setting": "quick",
    }

    assert not _apply_verified_cadence(
        robot,
        "home",
        room,
        snapshot,
        current_identity="b" * 64,
        validate_current_identity=True,
    )
    assert not _apply_verified_cadence(robot, "home", room, snapshot)
    robot["shared_room_cadence"][room.room_id] = {
        "identity": "b" * 64,
        "policy": {"mop_every_n": 3},
        "progress": {"mop": 2, "coverage": 0},
    }
    assert not _apply_verified_cadence(robot, "home", room, snapshot)
    assert robot["shared_room_cadence"][room.room_id]["progress"]["mop"] == 2


def test_cadence_credit_keeps_unproven_coverage_due(hass):
    manager = memory_manager(hass)
    robot = manager.repository.robot("serial")
    room = CleaningRoom("room-a", "Kitchen", "vacuum_and_mop", "quick")
    identity = "a" * 64
    snapshot = {
        "scope": "plan",
        "schedule_active": True,
        "identity": identity,
        "mop_due": True,
        "coverage_due": True,
        "coverage_setting_verified": True,
        "mop_every_n": 3,
        "coverage_every_n": 4,
        "periodic_coverage_setting": "quick",
        "effective_cleaning_mode": "vacuum_and_mop",
        "effective_coverage_setting": "quick",
    }
    robot["plans"]["home"] = {
        "rooms": [
            {
                "room_id": room.room_id,
                "cadence": {
                    "scope": "plan",
                    "mop_every_n": 3,
                    "coverage_every_n": 4,
                    "do_mop_next": True,
                    "do_coverage_next": True,
                },
            }
        ]
    }
    robot["plan_room_cadence"]["home"] = {room.room_id: "corrupt"}
    assert not _apply_verified_cadence(robot, "home", room, snapshot)

    robot["plan_room_cadence"]["home"][room.room_id] = {
        "identity": "b" * 64,
        "progress": {"mop": 2, "coverage": 3},
    }
    assert not _apply_verified_cadence(robot, "home", room, snapshot)

    robot["plan_room_cadence"]["home"][room.room_id] = {
        "identity": identity,
        "progress": {"mop": 2, "coverage": 3},
    }
    assert _apply_verified_cadence(robot, "home", room, snapshot)
    record = robot["plan_room_cadence"]["home"][room.room_id]
    assert record["progress"] == {"mop": 0, "coverage": 3}
    policy = robot["plans"]["home"]["rooms"][0]["cadence"]
    assert policy["do_mop_next"] is False
    assert policy["do_coverage_next"] is True


def test_reservation_only_checkpoint_cannot_credit_cadence(hass):
    manager = memory_manager(hass)
    robot = manager.repository.robot("serial")
    identity = "a" * 64
    room = CleaningRoom("room-a", "Kitchen", "vacuum", "quick")
    normalized = validated_cadence_snapshots(
        {
            room.room_id: {
                "scope": "plan",
                "identity": identity,
                "shared_schedule_participating": True,
                "coverage_setting_verified": True,
            }
        }
    )
    assert normalized is not None
    assert normalized == {
        room.room_id: {
            "scope": "plan",
            "identity": identity,
            "shared_schedule_participating": True,
        }
    }
    robot["plans"]["home"] = {
        "rooms": [
            {
                "room_id": room.room_id,
                "cadence": {
                    "scope": "plan",
                    "coverage_every_n": 4,
                    "do_coverage_next": True,
                },
            }
        ]
    }
    robot["plan_room_cadence"]["home"] = {
        room.room_id: {"identity": identity, "progress": {"coverage": 3}}
    }
    before = deepcopy(robot["plan_room_cadence"]["home"][room.room_id])

    assert not _apply_verified_cadence(robot, "home", room, normalized[room.room_id])
    assert robot["plan_room_cadence"]["home"][room.room_id] == before
    assert robot["plans"]["home"]["rooms"][0]["cadence"]["do_coverage_next"]


def test_cadence_checkpoint_map_discards_unaddressable_values():
    assert validated_cadence_snapshots({1: {}, "room-a": None}) == {}


def test_unversioned_native_readback_does_not_credit_due_coverage(hass):
    manager = memory_manager(hass)
    robot = manager.repository.robot("serial")
    room = CleaningRoom("room-a", "Kitchen", "vacuum", "quick")
    identity = "a" * 64
    snapshot = {
        "scope": "plan",
        "schedule_active": True,
        "identity": identity,
        "mop_due": False,
        "coverage_due": True,
        "mop_every_n": None,
        "coverage_every_n": 4,
        "periodic_coverage_setting": "quick",
        "effective_cleaning_mode": "vacuum",
        "effective_coverage_setting": "quick",
        # Legacy checkpoints cannot turn value consistency into causal proof.
        "coverage_setting_verified": True,
    }
    robot["plans"]["home"] = {
        "rooms": [
            {
                "room_id": room.room_id,
                "cadence": {
                    "scope": "plan",
                    "coverage_every_n": 4,
                    "do_coverage_next": True,
                },
            }
        ]
    }
    robot["plan_room_cadence"]["home"] = {
        room.room_id: {"identity": identity, "progress": {"coverage": 3}}
    }

    assert _apply_verified_cadence(robot, "home", room, snapshot)

    assert robot["plan_room_cadence"]["home"][room.room_id]["progress"] == {
        "mop": 0,
        "coverage": 3,
    }
    assert robot["plans"]["home"]["rooms"][0]["cadence"]["do_coverage_next"]


def test_verified_cadence_credit_ignores_unsupported_scope(hass):
    manager = memory_manager(hass)
    room = CleaningRoom("room-a", "Kitchen", "vacuum", "standard")
    assert not _apply_verified_cadence(
        manager.repository.robot("serial"),
        "home",
        room,
        {"scope": "other", "schedule_active": True},
    )


async def test_private_schedule_edit_clears_progress_on_map_rebind(hass) -> None:
    manager = memory_manager(hass)
    original = room_cadence_identity(_floor(), "room-a")
    replacement = room_cadence_identity(_floor(mission_id=8), "room-a")
    initial = {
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
    await manager.catalog.async_save_plan(
        "serial", "home", initial, room_identities={"room-a": original}
    )
    manager.repository.robot("serial")["plan_room_cadence"]["home"]["room-a"] = {
        "identity": original,
        "progress": {"mop": 2, "coverage": 0},
    }

    await manager.catalog.async_save_plan(
        "serial", "home", initial, room_identities={"room-a": replacement}
    )

    assert manager.cadence.cadence_progress("serial", "home", "room-a") == {
        "mop": 0,
        "coverage": 0,
    }


async def test_shared_schedule_rebind_discards_progress_from_prior_floor(hass) -> None:
    manager = memory_manager(hass)
    original_floor = _floor()
    replacement_floor = _floor(mission_id=8)
    original_identity = room_cadence_identity(original_floor, "room-a")
    replacement_identity = room_cadence_identity(replacement_floor, "room-a")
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
        room_identities={"room-a": original_identity},
        floor_token=plan_floor_token(original_floor),
    )
    schedule = manager.repository.robot("serial")["shared_room_cadence"]["room-a"]
    schedule["progress"] = {"mop": 2, "coverage": 1}

    await manager.catalog.async_save_plan(
        "serial",
        "home",
        plan,
        room_identities={"room-a": replacement_identity},
        floor_token=plan_floor_token(replacement_floor),
    )

    assert schedule["identity"] == replacement_identity
    assert schedule["floor_token"] == plan_floor_token(replacement_floor)
    assert schedule["progress"] == {"mop": 0, "coverage": 0}
