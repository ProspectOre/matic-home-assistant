"""Cadence accounting tests."""

from __future__ import annotations

from copy import deepcopy

import pytest

import custom_components.matic_robot.plan_state as plan_state_module
from custom_components.matic_robot.cadence import advance_cadence
from custom_components.matic_robot.plan_model import (
    CleaningRoom,
    plan_floor_token,
    room_cadence_identity,
)
from tests.cadence_test_support import _floor
from tests.plans.fakes import memory_manager


async def test_tracked_manual_override_counts_only_verified_compatible_work(hass):
    manager = memory_manager(hass)
    identity = room_cadence_identity(_floor(), "room-a")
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
                    "cadence": {"scope": "shared", "mop_every_n": 2},
                }
            ],
        },
        room_identities={"room-a": identity},
        floor_token=plan_floor_token(_floor()),
    )
    schedule = manager.repository.robot("serial")["shared_room_cadence"]["room-a"]
    schedule["progress"] = {"mop": 1, "coverage": 0}
    explicit_mop = CleaningRoom("room-a", "Kitchen", "vacuum_and_mop", "standard")
    effective, snapshots = manager.cadence.resolve_cadence(
        "serial",
        "quick_clean",
        [explicit_mop],
        room_identities={"room-a": identity},
        use_shared_schedule=True,
        apply_due_settings=False,
    )
    assert effective == [explicit_mop]
    assert snapshots["room-a"]["mop_due"] is True
    await manager.ledger.async_begin_run(
        "serial",
        "quick_clean",
        "manual-compatible",
        1,
        trigger="user",
        service="clean_room_sequence",
    )
    await manager.recovery.async_set_recovery_checkpoint(
        "serial",
        "manual-compatible",
        {"cadence_by_room": {"room-a": {**snapshots["room-a"], "identity": identity}}},
    )
    await manager.ledger.async_mark_completed("serial", "quick_clean", explicit_mop)
    assert schedule["progress"]["mop"] == 0

    schedule["progress"] = {"mop": 1, "coverage": 0}
    vacuum_override = CleaningRoom("room-a", "Kitchen", "vacuum", "standard")
    _effective, snapshots = manager.cadence.resolve_cadence(
        "serial",
        "quick_clean",
        [vacuum_override],
        room_identities={"room-a": identity},
        use_shared_schedule=True,
        apply_due_settings=False,
    )
    await manager.ledger.async_begin_run(
        "serial",
        "quick_clean",
        "manual-omitted",
        1,
        trigger="user",
        service="clean_room_sequence",
    )
    await manager.recovery.async_set_recovery_checkpoint(
        "serial",
        "manual-omitted",
        {"cadence_by_room": {"room-a": {**snapshots["room-a"], "identity": identity}}},
    )
    await manager.ledger.async_mark_completed("serial", "quick_clean", vacuum_override)
    assert schedule["progress"]["mop"] == 1


@pytest.mark.parametrize("plan_id", [None, "home"])
@pytest.mark.parametrize("requested_mode", ["vacuum_and_mop", "mop"])
@pytest.mark.parametrize("apply_due_settings", [True, False])
async def test_one_time_due_shared_schedule_accepts_requested_mop_modes(
    hass, plan_id, requested_mode, apply_due_settings
):
    manager = memory_manager(hass)
    identity = room_cadence_identity(_floor(), "room-a")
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
                        "coverage_every_n": 3,
                        "periodic_coverage_setting": "heavy_duty",
                    },
                }
            ],
        },
        room_identities={"room-a": identity},
        floor_token=plan_floor_token(_floor()),
    )
    schedule = manager.repository.robot("serial")["shared_room_cadence"]["room-a"]
    schedule["progress"] = {"mop": 2, "coverage": 2}
    before = deepcopy(manager.repository.robot("serial"))

    effective, snapshots = manager.cadence.resolve_cadence(
        "serial",
        plan_id,
        [CleaningRoom("room-a", "Kitchen", requested_mode, "standard")],
        room_identities={"room-a": identity},
        use_shared_schedule=True,
        apply_due_settings=apply_due_settings,
    )
    expected_coverage = "heavy_duty" if apply_due_settings else "standard"
    expected_mode = "vacuum_and_mop" if apply_due_settings else requested_mode
    assert effective == [
        CleaningRoom("room-a", "Kitchen", expected_mode, expected_coverage)
    ]
    assert snapshots["room-a"]["mop_due"] is True
    assert snapshots["room-a"]["coverage_due"] is True
    assert snapshots["room-a"]["effective_cleaning_mode"] == expected_mode
    assert snapshots["room-a"]["effective_coverage_setting"] == expected_coverage
    assert manager.repository.robot("serial") == before


@pytest.mark.parametrize("plan_id", [None, "home"])
async def test_one_time_mop_borrowing_due_coverage_keeps_its_coverage(hass, plan_id):
    manager = memory_manager(hass)
    identity = room_cadence_identity(_floor(), "room-a")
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
                        "coverage_every_n": 3,
                        "periodic_coverage_setting": "heavy_duty",
                    },
                }
            ],
        },
        room_identities={"room-a": identity},
        floor_token=plan_floor_token(_floor()),
    )
    schedule = manager.repository.robot("serial")["shared_room_cadence"]["room-a"]
    schedule["progress"] = {"mop": 0, "coverage": 2}

    effective, snapshots = manager.cadence.resolve_cadence(
        "serial",
        plan_id,
        [CleaningRoom("room-a", "Kitchen", "mop", "standard")],
        room_identities={"room-a": identity},
        use_shared_schedule=True,
    )

    assert effective == [CleaningRoom("room-a", "Kitchen", "mop", "standard")]
    snapshot = snapshots["room-a"]
    assert snapshot["coverage_due"] is True
    assert snapshot["effective_coverage_setting"] == "standard"
    assert advance_cadence(
        snapshot,
        schedule["progress"],
        verified_mode="mop",
        verified_coverage="standard",
    ) == {"mop": 0, "coverage": 2}


async def test_cadence_editor_state_uses_the_dispatch_policy_and_explanation(hass):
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
                        "coverage_every_n": 2,
                        "periodic_coverage_setting": "heavy_duty",
                    },
                }
            ],
        },
        room_identities={room.room_id: identity},
        floor_token=plan_floor_token(_floor()),
    )
    manager.repository.robot("serial")["plan_room_cadence"]["home"][room.room_id] = {
        "identity": identity,
        "progress": {"mop": 0, "coverage": 1},
    }

    state = manager.cadence.cadence_editor_state(
        "serial",
        "home",
        room,
        floor_token=plan_floor_token(_floor()),
        identity=identity,
    )

    assert state["cadence"] == {
        "scope": "plan",
        "mop_every_n": None,
        "coverage_every_n": 2,
        "periodic_coverage_setting": "heavy_duty",
        "do_mop_next": False,
        "do_coverage_next": False,
    }
    assert state["cadence_progress"]["coverage_due"] is True
    assert state["cadence_progress"]["effective_coverage_setting"] == "heavy_duty"
    assert state["cadence_reasons"] == ["coverage_due"]


async def test_manual_cadence_editor_state_reads_shared_room_schedule(hass):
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

    state = manager.cadence.cadence_editor_state(
        "serial",
        "quick_clean",
        room,
        identity=identity,
        use_shared_schedule=True,
    )

    assert state["cadence"]["scope"] == "shared"
    assert state["cadence_progress"]["mop_due"] is True
    assert state["cadence_reasons"] == ["mop_due"]


async def test_unverified_private_cadence_blocks_until_each_mode_is_reset(hass) -> None:
    manager = memory_manager(hass)
    floor = _floor()
    identity = room_cadence_identity(floor, "room-a")
    room = CleaningRoom("room-a", "Kitchen", "vacuum", "standard")
    await manager.catalog.async_save_plan(
        "serial",
        "quick_clean",
        {
            "name": "Quick Clean",
            "rooms": [
                {
                    "room_id": room.room_id,
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                    "cadence": {
                        "scope": "plan",
                        "mop_every_n": 3,
                        "coverage_every_n": 2,
                        "periodic_coverage_setting": "heavy_duty",
                    },
                }
            ],
        },
        floor_token=plan_floor_token(floor),
        room_identities={room.room_id: identity},
    )
    record = (
        manager.repository.robot("serial")["plan_room_cadence"]
        .setdefault("quick_clean", {})
        .setdefault(room.room_id, {})
    )
    record["progress"] = {"mop": 2, "coverage": 1}
    record["unverified_modes"] = ["mop", "coverage"]
    room_map = {room.room_id: room.name}
    state = manager.cadence.cadence_editor_state(
        "serial",
        "quick_clean",
        room,
        floor_token=plan_floor_token(floor),
        identity=identity,
    )

    assert state["cadence_reasons"] == [
        "mop_progress_unverified",
        "coverage_progress_unverified",
    ]
    with pytest.raises(ValueError, match="progress is unverified"):
        manager.planning.preview(
            "serial",
            room_map,
            "quick_clean",
            floor_token=plan_floor_token(floor),
            room_identities={room.room_id: identity},
        )

    await manager.cadence.async_reset_cadence(
        "serial", "quick_clean", [room.room_id], modes=("mop",)
    )
    assert record["progress"] == {"mop": 0, "coverage": 1}
    assert record["unverified_modes"] == ["coverage"]
    state = manager.cadence.cadence_editor_state(
        "serial",
        "quick_clean",
        room,
        floor_token=plan_floor_token(floor),
        identity=identity,
    )
    assert state["cadence_reasons"] == ["coverage_progress_unverified"]
    with pytest.raises(ValueError, match="coverage before use"):
        manager.cadence.resolve_cadence("serial", "quick_clean", [room])

    await manager.cadence.async_reset_cadence(
        "serial", "quick_clean", [room.room_id], modes=("coverage",)
    )
    assert record["progress"] == {"mop": 0, "coverage": 0}
    assert "unverified_modes" not in record
    preview = manager.planning.preview(
        "serial",
        room_map,
        "quick_clean",
        floor_token=plan_floor_token(floor),
        room_identities={room.room_id: identity},
    )
    assert preview["rooms"][0]["cleaning_mode"] == "vacuum"


def test_unverified_cadence_storage_normalizes_modes_and_removes_empty_marker() -> None:
    robot = {
        "plans": {},
        "plan_room_cadence": {
            "quick_clean": {
                "room-a": {
                    "progress": {"mop": 1, "coverage": 0},
                    "unverified_modes": ["coverage", "mop", "coverage", "invalid", {}],
                }
            }
        },
    }

    assert plan_state_module.normalize_robot(robot) is True
    record = robot["plan_room_cadence"]["quick_clean"]["room-a"]
    assert record["unverified_modes"] == ["mop", "coverage"]
    record["unverified_modes"] = None

    assert plan_state_module.normalize_robot(robot) is True
    assert "unverified_modes" not in record


@pytest.mark.parametrize("shared", [False, True], ids=["private", "shared"])
async def test_cadence_editor_contains_invalid_persisted_policy(hass, shared) -> None:
    manager = memory_manager(hass)
    room = CleaningRoom("room-a", "Kitchen", "vacuum", "standard")
    robot = manager.repository.robot("serial")
    robot["plans"]["home"] = {
        "name": "Home",
        "rooms": [
            {
                "room_id": room.room_id,
                "cleaning_mode": "vacuum",
                "coverage_setting": "standard",
                "cadence": (
                    {"scope": "shared", "mop_every_n": 3}
                    if shared
                    else {"mop_every_n": 0}
                ),
            }
        ],
    }
    if shared:
        robot["shared_room_cadence"][room.room_id] = {
            "policy": {"mop_every_n": 0},
            "progress": {"mop": 1, "coverage": 0},
        }

    state = manager.cadence.cadence_editor_state(
        "serial",
        "home",
        room,
        identity=room_cadence_identity(_floor(), room.room_id),
    )

    assert state == {
        "cadence": None,
        "cadence_progress": None,
        "cadence_reasons": ["invalid_cadence_policy"],
    }


async def test_cadence_editor_contains_non_object_persisted_policy(hass) -> None:
    manager = memory_manager(hass)
    room = CleaningRoom("room-a", "Kitchen", "vacuum", "standard")
    manager.repository.robot("serial")["plans"]["home"] = {
        "name": "Home",
        "rooms": [{"room_id": room.room_id, "cadence": "corrupt"}],
    }

    state = manager.cadence.cadence_editor_state("serial", "home", room)

    assert state == {
        "cadence": None,
        "cadence_progress": None,
        "cadence_reasons": ["invalid_cadence_policy"],
    }
    with pytest.raises(ValueError, match="room cadence must be an object"):
        manager.cadence.resolve_cadence("serial", "home", [room])


@pytest.mark.parametrize("shared", [False, True], ids=["private", "shared"])
async def test_mop_only_vacuum_cadence_is_preserved_until_explicitly_repaired(
    hass, shared
):
    manager = memory_manager(hass)
    scope = "shared" if shared else "plan"
    policy = {
        "scope": scope,
        "coverage_every_n": 3,
        "periodic_coverage_setting": "heavy_duty",
    }
    room = CleaningRoom("room-a", "Kitchen", "mop", "quick")
    robot = manager.repository.robot("serial")
    robot["plans"]["home"] = {
        "name": "Home",
        "rooms": [
            {
                "room_id": room.room_id,
                "cleaning_mode": "mop",
                "coverage_setting": "quick",
                "cadence": policy,
            }
        ],
    }
    if shared:
        robot["shared_room_cadence"][room.room_id] = {
            "policy": {key: value for key, value in policy.items() if key != "scope"},
            "progress": {"mop": 0, "coverage": 2},
        }
    robot["selected_plan"] = "home"
    original = deepcopy(robot)
    state = manager.cadence.cadence_editor_state("serial", "home", room)
    assert state["cadence"]["coverage_every_n"] == 3
    assert state["cadence"]["periodic_coverage_setting"] == "heavy_duty"
    assert state["cadence_reasons"] == ["coverage_requires_vacuum"]
    assert state["cadence_progress"] is None
    assert manager.catalog.plans("serial")["home"] == original["plans"]["home"]
    with pytest.raises(ValueError, match="coverage cadence requires vacuum"):
        manager.cadence.resolve_cadence("serial", "home", [room])
    # Even an edit omitting cadence cannot silently remove the inherited rule.
    with pytest.raises(ValueError, match="coverage cadence requires vacuum"):
        await manager.catalog.async_save_plan(
            "serial",
            "home",
            {
                "name": "Renamed",
                "rooms": [
                    {
                        "room_id": room.room_id,
                        "cleaning_mode": "mop",
                        "coverage_setting": "quick",
                    }
                ],
            },
        )
    assert robot == original
    manager.repository.store.async_save.assert_not_awaited()
    # Leave shared participation before clearing this room's private rule.
    await manager.catalog.async_save_plan(
        "serial",
        "home",
        {
            "name": "Home",
            "rooms": [
                {
                    "room_id": room.room_id,
                    "cleaning_mode": "mop",
                    "coverage_setting": "quick",
                    "cadence": {"scope": "plan"},
                }
            ],
        },
    )
    effective, snapshots = manager.cadence.resolve_cadence("serial", "home", [room])
    assert effective == [room]
    assert snapshots[room.room_id]["coverage_every_n"] is None
    assert robot["shared_room_cadence"] == original["shared_room_cadence"]


async def test_changing_a_legacy_mop_plan_to_vacuum_retains_its_coverage_rule(hass):
    manager = memory_manager(hass)
    policy = {"coverage_every_n": 1, "periodic_coverage_setting": "heavy_duty"}
    manager.repository.robot("serial")["plans"]["home"] = {
        "name": "Home",
        "rooms": [
            {
                "room_id": "room-a",
                "cleaning_mode": "mop",
                "coverage_setting": "quick",
                "cadence": policy,
            }
        ],
    }
    await manager.catalog.async_save_plan(
        "serial",
        "home",
        {
            "name": "Home",
            "rooms": [
                {
                    "room_id": "room-a",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "quick",
                }
            ],
        },
    )
    effective, snapshots = manager.cadence.resolve_cadence(
        "serial", "home", [CleaningRoom("room-a", "Kitchen", "vacuum", "quick")]
    )
    assert effective[0].coverage_setting == "heavy_duty"
    assert snapshots["room-a"]["coverage_due"] is True


async def test_repairing_mop_mode_adopts_current_shared_policy_without_overwriting_it(
    hass,
):
    manager = memory_manager(hass)
    floor = _floor()
    identity = room_cadence_identity(floor, "room-a")
    robot = manager.repository.robot("serial")
    robot["plans"]["home"] = {
        "name": "Home",
        "rooms": [
            {
                "room_id": "room-a",
                "cleaning_mode": "mop",
                "coverage_setting": "standard",
                "cadence_identity": identity,
                "cadence": {
                    "scope": "shared",
                    "coverage_every_n": 3,
                    "periodic_coverage_setting": "heavy_duty",
                },
            }
        ],
    }
    robot["shared_room_cadence"]["room-a"] = {
        "identity": identity,
        "floor_token": plan_floor_token(floor),
        "policy": {
            "mop_every_n": None,
            "coverage_every_n": 1,
            "periodic_coverage_setting": "quick",
            "do_mop_next": False,
            "do_coverage_next": False,
        },
        "progress": {"mop": 0, "coverage": 0},
    }
    before = deepcopy(robot["shared_room_cadence"])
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
        floor_token=plan_floor_token(floor),
        room_identities={"room-a": identity},
    )
    assert robot["shared_room_cadence"] == before
    effective, _snapshots = manager.cadence.resolve_cadence(
        "serial",
        "home",
        [CleaningRoom("room-a", "Kitchen", "vacuum", "standard")],
        floor_token=plan_floor_token(floor),
        room_identities={"room-a": identity},
    )
    assert effective[0].coverage_setting == "quick"
