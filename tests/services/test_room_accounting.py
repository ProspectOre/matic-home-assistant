"""Scheduling and cadence accounting for manual room runs."""

import asyncio
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from homeassistant.core import ServiceCall

from custom_components.matic_robot.const import (
    DOMAIN,
)
from custom_components.matic_robot.plan_model import (
    MANUAL_ROOM_SEQUENCE_PLAN_ID,
    CleaningRoom,
    plan_floor_token,
)
from custom_components.matic_robot.plans import CleaningPlanManager
from custom_components.matic_robot.service_execution import (
    async_execute_rooms,
)
from custom_components.matic_robot.service_plans import (
    plan_cadence_bindings,
)
from custom_components.matic_robot.service_schemas import (
    CLEAN_ROOM_SEQUENCE_SCHEMA,
    SAVE_PLAN_SCHEMA,
)
from tests.plans.fakes import memory_manager
from tests.service_fakes import (
    area_floor_plan,
    registered_handler,
    registered_services,
    service_session,
)
from tests.session_fakes import robot_client, robot_port


@pytest.mark.parametrize(
    ("use_room_schedule", "override_room_schedule"),
    [(False, False), (True, False), (True, True)],
)
@pytest.mark.parametrize("requested_mode", ["vacuum", "vacuum_and_mop", "mop"])
async def test_clean_room_sequence_schedule_selection_controls_shared_accounting(
    hass, use_room_schedule, override_room_schedule, requested_mode
) -> None:
    """Only a manual run using the room schedule may advance shared progress."""
    manager = memory_manager(hass)
    floor_plan = area_floor_plan()
    room = floor_plan.rooms[0]
    identity = plan_cadence_bindings(
        SimpleNamespace(
            runtime_data=SimpleNamespace(
                session=service_session(floor_plan=floor_plan),
                slam_map=SimpleNamespace(
                    floor_plan_is_current=MagicMock(return_value=True)
                ),
            )
        )
    )[1][room.id]
    await manager.catalog.async_save_plan(
        "serial",
        "quick_clean",
        {
            "name": "Quick Clean",
            "rooms": [
                {
                    "room_id": room.id,
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                    "cadence": {"scope": "plan", "mop_every_n": 1},
                }
            ],
        },
        floor_token=plan_floor_token(floor_plan),
        room_identities={room.id: identity},
    )
    private_room_progress = (
        manager.repository.robot("serial")["plan_room_cadence"]
        .setdefault("quick_clean", {})
        .setdefault(
            room.id,
            {"identity": identity, "progress": {"mop": 0, "coverage": 0}},
        )
    )
    private_progress = private_room_progress["progress"]
    private_progress_before = deepcopy(private_progress)
    await manager.catalog.async_save_plan(
        "serial",
        "home",
        {
            "name": "Home",
            "rooms": [
                {
                    "room_id": room.id,
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                    "cadence": {
                        "scope": "shared",
                        "mop_every_n": 2,
                        "coverage_every_n": 2,
                        "periodic_coverage_setting": "quick",
                    },
                }
            ],
        },
        floor_token=plan_floor_token(floor_plan),
        room_identities={room.id: identity},
    )
    # Preserve this pre-existing legacy plan while exercising manual-run IDs.
    manager.repository.robot("serial")["plans"][MANUAL_ROOM_SEQUENCE_PLAN_ID] = {
        "name": "Legacy saved plan",
        "rooms": [],
    }
    await manager.catalog.async_save_plan(
        "serial",
        MANUAL_ROOM_SEQUENCE_PLAN_ID,
        {"name": "Legacy saved plan", "rooms": []},
        select=False,
    )
    manager.repository.robot("serial")["shared_room_cadence"][room.id]["progress"] = {
        "mop": 1,
        "coverage": 1,
    }
    session = service_session(
        floor_plan=floor_plan, refresh=AsyncMock(), confirm_room_completed=MagicMock()
    )
    entry = SimpleNamespace(
        entry_id="entry",
        runtime_data=SimpleNamespace(
            session=session,
            client=robot_client(
                async_get_active_cleaning_session_state=AsyncMock(return_value=False),
                async_get_cleaning_session_records=AsyncMock(return_value=()),
                async_get_cleaning_session_identity=AsyncMock(return_value=b"native"),
                async_send_user_command=AsyncMock(),
            ),
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        ),
    )
    services = await registered_services(hass, manager)
    service_data = {
        "entity_id": ["vacuum.test"],
        "rooms": [
            {
                "room": room.id,
                "cleaning_mode": requested_mode,
                "coverage_setting": "standard",
            }
        ],
    }
    if use_room_schedule:
        service_data["use_room_schedule"] = True
    if override_room_schedule:
        service_data["override_room_schedule"] = True
    call = ServiceCall(
        hass,
        DOMAIN,
        "clean_room_sequence",
        CLEAN_ROOM_SEQUENCE_SCHEMA(service_data),
    )

    async def execute_sequence(*args, **kwargs):
        run_id = (
            "manual-with-schedule" if use_room_schedule else "manual-without-schedule"
        )
        run_manager = args[2]
        plan_id = args[1].data["plan_id"]
        run_rooms = args[5]
        await run_manager.ledger.async_begin_run(
            "serial",
            plan_id,
            run_id,
            len(run_rooms),
            trigger="user",
            service="clean_room_sequence",
        )
        await run_manager.ledger.async_mark_started(
            "serial", plan_id, run_rooms[0], run_id=run_id
        )
        cadence_by_room = kwargs["cadence_by_room"]
        await run_manager.recovery.async_set_recovery_checkpoint(
            "serial",
            run_id,
            {"cadence_by_room": cadence_by_room},
        )
        # This method is the managed executor's verified-completion boundary.
        await run_manager.ledger.async_mark_completed(
            "serial", plan_id, run_rooms[0], run_id=run_id
        )

    execute = AsyncMock(side_effect=execute_sequence)
    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=("vacuum.test", entry, "serial", {room.id: room.name}),
        ),
        patch(
            "custom_components.matic_robot.service_execution.async_execute_rooms",
            execute,
        ),
    ):
        await registered_handler(services, "clean_room_sequence")(call)

    effective_mode = (
        "vacuum_and_mop"
        if use_room_schedule and not override_room_schedule
        else requested_mode
    )
    assert execute.await_args.args[5] == [
        CleaningRoom(
            room.id,
            room.name,
            effective_mode,
            "quick" if use_room_schedule and not override_room_schedule else "standard",
        )
    ]
    snapshot = execute.await_args.kwargs["cadence_by_room"][room.id]
    assert execute.await_args.args[1].data["plan_id"] == (
        f"{MANUAL_ROOM_SEQUENCE_PLAN_ID}_1"
    )
    assert snapshot["scope"] == ("shared" if use_room_schedule else "plan")
    assert snapshot["schedule_active"] is use_room_schedule
    assert snapshot["mop_due"] is use_room_schedule
    assert snapshot["coverage_due"] is use_room_schedule
    expected_progress = (
        {"mop": 0, "coverage": 1}
        if use_room_schedule and effective_mode == "vacuum_and_mop"
        else {"mop": 1, "coverage": 1}
    )
    assert (
        manager.repository.robot("serial")["shared_room_cadence"][room.id]["progress"]
        == expected_progress
    )
    assert (
        manager.repository.robot("serial")["plans"]["quick_clean"]["name"]
        == "Quick Clean"
    )
    assert (
        manager.repository.robot("serial")["plans"][MANUAL_ROOM_SEQUENCE_PLAN_ID][
            "name"
        ]
        == "Legacy saved plan"
    )
    assert (
        manager.repository.robot("serial")["plan_room_cadence"]["quick_clean"][room.id][
            "progress"
        ]
        == private_progress_before
    )


async def test_manual_room_run_identity_preserves_legacy_saved_plan_ids(hass) -> None:
    manager = memory_manager(hass)
    manager.catalog.release_manual_room_sequence_plan_id("serial", "unreserved")
    # A saved plan that predates the private namespace remains editable.
    manager.repository.robot("serial")["plans"][MANUAL_ROOM_SEQUENCE_PLAN_ID] = {
        "name": "Existing plan",
        "rooms": [],
    }
    await manager.catalog.async_save_plan(
        "serial",
        MANUAL_ROOM_SEQUENCE_PLAN_ID,
        {"name": "Edited plan", "rooms": []},
    )
    assert manager.catalog.plan("serial", MANUAL_ROOM_SEQUENCE_PLAN_ID)["name"] == (
        "Edited plan"
    )

    first = manager.catalog.reserve_manual_room_sequence_plan_id("serial")
    assert first == f"{MANUAL_ROOM_SEQUENCE_PLAN_ID}_1"
    with pytest.raises(ValueError, match="reserved for manual Map Studio room runs"):
        await manager.catalog.async_save_plan("serial", first, {"name": "Collision"})
    manager.catalog.release_manual_room_sequence_plan_id("serial", first)
    with pytest.raises(ValueError, match="reserved for manual Map Studio room runs"):
        await manager.catalog.async_save_plan(
            "serial", first, {"name": "Spoofed plan", "rooms": []}
        )

    # A legacy plan already using this ID may still be edited after release.
    manager.repository.robot("serial")["plans"][first] = {
        "name": "Legacy manual plan",
        "rooms": [],
    }
    await manager.catalog.async_save_plan(
        "serial", first, {"name": "Edited plan", "rooms": []}
    )
    assert manager.catalog.plan("serial", first)["name"] == "Edited plan"

    second = manager.catalog.reserve_manual_room_sequence_plan_id("serial")
    assert second == f"{MANUAL_ROOM_SEQUENCE_PLAN_ID}_2"
    manager.catalog.release_manual_room_sequence_plan_id("serial", second)
    manager.repository.robot("serial")["last_run"] = {
        "run_id": "running-manual",
        "plan_id": second,
        "outcome": "running",
    }
    with pytest.raises(ValueError, match="reserved for manual Map Studio room runs"):
        await manager.catalog.async_save_plan(
            "serial", second, {"name": "Still active"}
        )
    manager.repository.robot("serial")["last_run"] = None
    manager.catalog.release_manual_room_sequence_plan_id("serial", second)
    with pytest.raises(ValueError, match="reserved for manual Map Studio room runs"):
        await manager.catalog.async_save_plan("serial", second, {"name": "Released ID"})


async def test_manual_room_reservation_skips_persisted_run_owners(hass) -> None:
    manager = CleaningPlanManager(hass)
    robot = manager.repository.robot("serial")
    robot["last_run"] = {
        "run_id": "running-manual",
        "plan_id": MANUAL_ROOM_SEQUENCE_PLAN_ID,
        "outcome": "running",
    }
    robot["active_plan"] = {
        "plan_id": f"{MANUAL_ROOM_SEQUENCE_PLAN_ID}_1",
        "room_id": "room-office",
    }
    robot["pending_native_reconciliation"] = {
        "plan_id": f"{MANUAL_ROOM_SEQUENCE_PLAN_ID}_2",
        "room_id": "room-office",
        "room": "Office",
        "dispatched_at": "2026-09-28T12:00:00+00:00",
        "expires_at": "2099-09-28T12:00:00+00:00",
    }

    reserved = manager.catalog.reserve_manual_room_sequence_plan_id("serial")

    assert reserved == f"{MANUAL_ROOM_SEQUENCE_PLAN_ID}_3"
    manager.catalog.release_manual_room_sequence_plan_id("serial", reserved)


async def test_reset_room_cadence_service_returns_no_receipt_on_save_failure(
    hass,
) -> None:
    manager = CleaningPlanManager(hass)
    save = AsyncMock()
    manager.repository.store = SimpleNamespace(async_save=save)
    room = {
        "room_id": "room-office",
        "cleaning_mode": "vacuum",
        "coverage_setting": "quick",
    }
    await manager.catalog.async_save_plan(
        "serial", "home", {"name": "Home", "rooms": [room]}
    )
    manager.repository.robot("serial")["plan_room_cadence"]["home"] = {
        "room-office": {"progress": {"mop": 1, "coverage": 0}}
    }
    save.side_effect = OSError("disk unavailable")
    services = await registered_services(hass, manager)
    call = ServiceCall(
        hass,
        DOMAIN,
        "reset_room_cadence",
        {"entity_id": ["vacuum.test"], "plan": "Home"},
    )
    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=("vacuum.test", SimpleNamespace(), "serial", {}),
        ),
        pytest.raises(OSError, match="disk unavailable"),
    ):
        await registered_handler(services, "reset_room_cadence")(call)


async def test_cadence_room_edit_rolls_back_when_persistence_fails(hass) -> None:
    manager = CleaningPlanManager(hass)
    save = AsyncMock()
    manager.repository.store = SimpleNamespace(async_save=save)
    floor_plan = area_floor_plan()
    room = floor_plan.rooms[0]
    entry = SimpleNamespace(
        runtime_data=SimpleNamespace(
            session=service_session(
                floor_plan=floor_plan,
                refresh=AsyncMock(),
                confirm_room_completed=MagicMock(),
            ),
            client=robot_client(
                async_get_active_cleaning_session_state=AsyncMock(return_value=False),
                async_get_cleaning_session_records=AsyncMock(return_value=()),
                async_get_cleaning_session_identity=AsyncMock(
                    return_value=b"native-task"
                ),
            ),
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        )
    )
    identity = plan_cadence_bindings(entry)[1][room.id]
    await manager.catalog.async_save_plan(
        "serial",
        "home",
        {
            "name": "Home",
            "rooms": [
                {
                    "room_id": room.id,
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "quick",
                    "cadence": {"scope": "shared", "mop_every_n": 3},
                }
            ],
        },
        floor_token=plan_floor_token(floor_plan),
        room_identities={room.id: identity},
    )
    schedule = manager.repository.robot("serial")["shared_room_cadence"][room.id]
    schedule["progress"] = {"mop": 2, "coverage": 0}
    services = await registered_services(hass, manager)
    context = ("vacuum.test", entry, "serial", {room.id: room.name})
    update = ServiceCall(
        hass,
        DOMAIN,
        "save_plan",
        SAVE_PLAN_SCHEMA(
            {
                "entity_id": ["vacuum.test"],
                "name": "Home",
                "rooms": [
                    {
                        "room": room.id,
                        "cleaning_mode": "vacuum",
                        "coverage_setting": "quick",
                        "cadence": {"scope": "shared", "mop_every_n": 5},
                    }
                ],
            }
        ),
    )
    save.side_effect = OSError("disk unavailable")
    with (
        patch(
            "custom_components.matic_robot.service_context.saved_plan_context",
            return_value=context,
        ),
        pytest.raises(OSError, match="disk unavailable"),
    ):
        await registered_handler(services, "save_plan")(update)

    assert (
        manager.catalog.plan("serial", "home")["rooms"][0]["cadence"]["mop_every_n"]
        == 3
    )
    assert schedule["progress"] == {"mop": 2, "coverage": 0}


async def test_plan_cadence_bindings_uses_verified_current_map() -> None:
    floor_plan = area_floor_plan()
    entry = SimpleNamespace(
        runtime_data=SimpleNamespace(
            session=service_session(floor_plan=floor_plan),
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        )
    )
    floor_token, identities = plan_cadence_bindings(entry)
    assert floor_token == plan_floor_token(floor_plan)
    assert set(identities) == {room.id for room in floor_plan.rooms}


async def test_tracked_run_checkpoints_its_cadence_snapshot_before_dispatch(
    hass,
) -> None:
    manager = memory_manager(hass)
    cancel = asyncio.Event()
    cancel.set()
    manager.control.prepare_run = MagicMock(return_value=cancel)
    checkpoint_write = AsyncMock(wraps=manager.recovery.async_set_recovery_checkpoint)
    manager.recovery.async_set_recovery_checkpoint = checkpoint_write
    room = CleaningRoom("room-office", "Office", "vacuum", "quick")
    cadence_snapshot = {
        room.room_id: {
            "scope": "shared",
            "mop_due": True,
            "coverage_due": False,
            "identity": "synthetic-room-identity",
        }
    }
    call = ServiceCall(
        hass,
        DOMAIN,
        "clean_room_sequence",
        {
            "plan_id": "quick_clean",
            "return_to_base": False,
            "start_timeout": 120,
            "completion_timeout": 21600,
        },
    )
    with patch(
        "custom_components.matic_robot.stop_return.ensure_stop_settled",
        new=AsyncMock(),
    ):
        await async_execute_rooms(
            hass,
            call,
            manager,
            "vacuum.test",
            "serial",
            [room],
            robot=robot_port(),
            cadence_by_room=cadence_snapshot,
            floor_token="synthetic-floor-token",
        )

    checkpoint_write.assert_awaited()
    checkpoint = checkpoint_write.await_args.args[2]
    assert checkpoint["cadence_by_room"] == cadence_snapshot
    assert checkpoint["rooms"] == [
        {
            "room_id": room.room_id,
            "name": room.name,
            "cleaning_mode": room.cleaning_mode,
            "coverage_setting": room.coverage_setting,
        }
    ]
