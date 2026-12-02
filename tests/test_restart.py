"""Restart tests."""

import asyncio
import hashlib
from copy import deepcopy
from dataclasses import asdict, replace
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from homeassistant.core import CoreState
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.util import dt as dt_util

from custom_components.matic_robot.client.commands import UserCommand, _wrapped_uuid
from custom_components.matic_robot.client.exceptions import (
    CannotConnectError,
    MaticError,
)
from custom_components.matic_robot.plan_model import CleaningRoom, plan_floor_token
from custom_components.matic_robot.plans import CleaningPlanManager
from custom_components.matic_robot.restart import (
    _matches_mixed_session_hash,
    async_recover_managed_run,
)
from tests.plans.fakes import recovery_record, save_run_checkpoint
from tests.restart_test_support import _area_entry, _set_interrupted_mixed_dispatch


async def test_recovery_passes_existing_dispatch_and_run_identity(hass, recovery_state):
    manager, entry, _, room = recovery_state

    async def execute(*args, **kwargs):
        assert kwargs["recovery"].run_id == "run"
        assert kwargs["recovered_dispatch"].rooms == (room,)
        assert kwargs["recovered_dispatch"].native_identity == b"synthetic-session"
        assert kwargs["floor_is_current"]()
        assert kwargs["mapped_room_names"] == ("Kitchen", "Office", "Hall")
        await manager.ledger.async_finish_run(
            "serial", "run", "completed", "all_rooms_verified", 1
        )

    with patch(
        "custom_components.matic_robot.restart.async_execute_rooms",
        side_effect=execute,
    ) as runner:
        await async_recover_managed_run(hass, entry, "serial")
    runner.assert_awaited_once()
    entry.runtime_data.client.async_send_user_command.assert_not_awaited()
    assert manager.history.snapshot("serial")["last_run"]["outcome"] == "completed"
    assert manager.history.snapshot("serial")["active_plan"] is None


async def test_mixed_session_checkpoint_saves_only_fingerprint(recovery_state):
    manager, _, checkpoint, _ = recovery_state
    checkpoint["phase"] = "dispatching"
    session_id = "33333333-3333-4333-8333-333333333333"
    expected_hash = hashlib.sha256(session_id.encode("ascii")).hexdigest()

    await manager.recovery.async_set_recovery_checkpoint("serial", "run", checkpoint)
    await manager.recovery.async_checkpoint_mixed_session(
        "serial", "run", expected_hash
    )

    stored = recovery_record(manager)["recovery_checkpoint"]
    assert stored["mixed_initial_session_hash"] == expected_hash
    assert session_id not in str(stored)


async def test_mixed_session_checkpoint_rejects_invalid_fingerprint(recovery_state):
    manager, _, _, _ = recovery_state
    with pytest.raises(ValueError, match="SHA-256"):
        await manager.recovery.async_checkpoint_mixed_session(
            "serial", "run", "not-a-hash"
        )


async def test_mixed_session_checkpoint_rejects_wrong_phase(recovery_state):
    manager, _, _, _ = recovery_state
    expected_hash = hashlib.sha256(b"session").hexdigest()
    with pytest.raises(HomeAssistantError, match="not dispatchable"):
        await manager.recovery.async_checkpoint_mixed_session(
            "serial", "run", expected_hash
        )


@pytest.mark.parametrize(("leg_index", "dispatchable"), [(0, False), (1, True)])
async def test_mixed_session_checkpoint_refuses_a_custom_area_leg(
    recovery_state, leg_index, dispatchable
):
    manager, _, checkpoint, room = recovery_state
    checkpoint.update(
        {
            "phase": "dispatching",
            "leg_index": leg_index,
            "entries": [_area_entry(), {"kind": "room", "room_id": room.room_id}],
        }
    )
    await manager.recovery.async_set_recovery_checkpoint("serial", "run", checkpoint)
    expected_hash = hashlib.sha256(b"session").hexdigest()

    if dispatchable:
        await manager.recovery.async_checkpoint_mixed_session(
            "serial", "run", expected_hash
        )
        stored = recovery_record(manager)["recovery_checkpoint"]
        assert stored["mixed_initial_session_hash"] == expected_hash
    else:
        with pytest.raises(HomeAssistantError, match="not dispatchable"):
            await manager.recovery.async_checkpoint_mixed_session(
                "serial", "run", expected_hash
            )


async def test_mixed_stop_checkpoint_rejects_stale_owner(recovery_state):
    manager, _, _, _ = recovery_state
    with pytest.raises(HomeAssistantError, match="no longer owns"):
        await manager.recovery.async_prepare_mixed_dispatch_stop(
            "serial", "run", "0" * 64
        )


async def test_mixed_stop_rollback_ignores_changed_fence_owner(recovery_state):
    manager, entry, checkpoint, _ = recovery_state
    _, expected_hash = await _set_interrupted_mixed_dispatch(manager, entry, checkpoint)
    await manager.recovery.async_prepare_mixed_dispatch_stop(
        "serial", "run", expected_hash
    )
    manager.repository.robot("serial")["stop_fence_run_id"] = "replacement-run"

    await manager.recovery.async_rollback_mixed_dispatch_stop(
        "serial", "run", expected_hash
    )

    assert recovery_record(manager)["recovery_checkpoint"]["stop_intent"] == (
        "immediate"
    )


def test_mixed_session_fingerprint_rejects_malformed_values():
    expected_hash = hashlib.sha256(b"session").hexdigest()
    assert not _matches_mixed_session_hash(b"not-a-uuid", expected_hash)
    assert not _matches_mixed_session_hash(b"valid-would-be-opaque", None)


async def test_interrupted_mixed_dispatch_does_not_steal_replaced_motion(
    hass, recovery_state
):
    manager, entry, checkpoint, _ = recovery_state
    identity, _ = await _set_interrupted_mixed_dispatch(manager, entry, checkpoint)

    async def replace_before_reconcile():
        manager.control.replace_managed_motion("serial")
        return identity

    entry.runtime_data.client.async_get_cleaning_session_identity.side_effect = (
        replace_before_reconcile
    )
    await async_recover_managed_run(hass, entry, "serial")

    entry.runtime_data.client.async_send_user_command.assert_not_awaited()
    assert manager.history.snapshot("serial")["last_run"]["outcome"] == "cancelled"


async def test_interrupted_mixed_dispatch_rechecks_generation_after_identity_read(
    hass, recovery_state
):
    manager, entry, checkpoint, _ = recovery_state
    identity, _ = await _set_interrupted_mixed_dispatch(manager, entry, checkpoint)
    reads = 0

    async def replacement_on_second_read():
        nonlocal reads
        reads += 1
        if reads == 2:
            manager.control.replace_managed_motion("serial")
        return identity

    entry.runtime_data.client.async_get_cleaning_session_identity.side_effect = (
        replacement_on_second_read
    )
    await async_recover_managed_run(hass, entry, "serial")

    entry.runtime_data.client.async_send_user_command.assert_not_awaited()
    assert manager.history.snapshot("serial")["last_run"]["outcome"] == "cancelled"


async def test_interrupted_mixed_dispatch_rechecks_after_stop_fence_persist(
    hass, recovery_state
):
    manager, entry, checkpoint, _ = recovery_state
    await _set_interrupted_mixed_dispatch(manager, entry, checkpoint)
    prepare_stop = manager.recovery.async_prepare_mixed_dispatch_stop

    async def replace_during_persist(*args):
        await prepare_stop(*args)
        manager.control.replace_managed_motion("serial")

    manager.recovery.async_prepare_mixed_dispatch_stop = replace_during_persist
    with patch(
        "custom_components.matic_robot.restart.schedule_dock_after_stop"
    ) as schedule:
        await async_recover_managed_run(hass, entry, "serial")

    entry.runtime_data.client.async_send_user_command.assert_not_awaited()
    schedule.assert_not_called()
    assert manager.history.snapshot("serial")["last_run"]["outcome"] == "cancelled"


async def test_interrupted_mixed_dispatch_rechecks_identity_after_fence_persist(
    hass, recovery_state
):
    manager, entry, checkpoint, _ = recovery_state
    identity, _ = await _set_interrupted_mixed_dispatch(manager, entry, checkpoint)
    reads = 0

    async def replacement_on_final_read():
        nonlocal reads
        reads += 1
        if reads == 3:
            manager.control.replace_managed_motion("serial")
        return identity

    entry.runtime_data.client.async_get_cleaning_session_identity.side_effect = (
        replacement_on_final_read
    )
    with patch(
        "custom_components.matic_robot.restart.schedule_dock_after_stop"
    ) as schedule:
        await async_recover_managed_run(hass, entry, "serial")

    entry.runtime_data.client.async_send_user_command.assert_not_awaited()
    schedule.assert_not_called()
    assert manager.history.snapshot("serial")["last_run"]["outcome"] == "cancelled"


@pytest.mark.parametrize("stop_intent", [None, "after_room"])
@pytest.mark.parametrize("renamed", [False, True])
async def test_restart_stops_only_exact_interrupted_mixed_initial_session(
    hass, recovery_state, stop_intent, renamed
):
    manager, entry, checkpoint, _ = recovery_state
    identity, expected_hash = await _set_interrupted_mixed_dispatch(
        manager, entry, checkpoint
    )
    if stop_intent is not None:
        checkpoint["stop_intent"] = stop_intent
        await manager.recovery.async_set_recovery_checkpoint(
            "serial", "run", checkpoint
        )
    if renamed:
        floor = entry.runtime_data.session.floor.value
        entry.runtime_data.session.floor.value = replace(
            floor,
            rooms=tuple(replace(room, name="The Kitchen") for room in floor.rooms),
        )

    async def send_stop(command, *, on_transmitted=None):
        assert command is UserCommand.STOP
        assert manager.control.pending_stop_run_id("serial") == "run"
        assert (
            recovery_record(manager)["recovery_checkpoint"][
                "mixed_initial_session_hash"
            ]
            == expected_hash
        )
        assert (
            recovery_record(manager)["recovery_checkpoint"]["stop_intent"]
            == "immediate"
        )
        assert entry.runtime_data.client.async_get_cleaning_session_identity.await_args
        if on_transmitted is not None:
            on_transmitted()

    entry.runtime_data.client.async_send_user_command.side_effect = send_stop
    with (
        patch("custom_components.matic_robot.restart.RECOVERY_ATTEMPTS", 1),
        patch(
            "custom_components.matic_robot.restart.schedule_dock_after_stop"
        ) as schedule,
    ):
        await async_recover_managed_run(hass, entry, "serial")

    entry.runtime_data.client.async_send_user_command.assert_awaited_once()
    assert entry.runtime_data.client.async_send_user_command.await_args.args == (
        UserCommand.STOP,
    )
    schedule.assert_called_once()
    assert manager.history.snapshot("serial")["last_run"]["outcome"] == "cancelled"
    assert manager.control.pending_stop_run_id("serial") == "run"
    assert identity


async def test_interrupted_mixed_dispatch_rolls_back_failed_stop_prepare(
    hass, recovery_state
):
    manager, entry, checkpoint, _ = recovery_state
    await _set_interrupted_mixed_dispatch(manager, entry, checkpoint)
    first_save = True

    async def fail_first_save(_data):
        nonlocal first_save
        if first_save:
            first_save = False
            raise OSError("save failed")

    manager.repository.store.async_save.side_effect = fail_first_save

    with (
        pytest.raises(OSError, match="save failed"),
        patch(
            "custom_components.matic_robot.restart.schedule_dock_after_stop"
        ) as schedule,
    ):
        await async_recover_managed_run(hass, entry, "serial")

    entry.runtime_data.client.async_send_user_command.assert_not_awaited()
    schedule.assert_not_called()
    assert not manager.control.stop_pending("serial")
    assert "stop_fence_run_id" not in manager.repository.robot("serial")
    assert not manager.repository.robot("serial")["last_run"].get("recovery_checkpoint")
    assert manager.control.actor("serial").managed_motion is None
    assert manager.history.snapshot("serial")["last_run"]["outcome"] == "unverified"


async def test_restart_does_not_stop_replacement_for_interrupted_mixed_dispatch(
    hass, recovery_state
):
    manager, entry, checkpoint, _ = recovery_state
    await _set_interrupted_mixed_dispatch(manager, entry, checkpoint)
    entry.runtime_data.client.async_get_cleaning_session_identity.return_value = (
        _wrapped_uuid("44444444-4444-4444-8444-444444444444")
    )

    await async_recover_managed_run(hass, entry, "serial")

    entry.runtime_data.client.async_send_user_command.assert_not_awaited()
    assert manager.control.pending_stop_run_id("serial") is None
    assert manager.history.snapshot("serial")["last_run"]["outcome"] == "unverified"


async def test_restart_rolls_back_locally_rejected_mixed_recovery_stop(
    hass, recovery_state
):
    manager, entry, checkpoint, _ = recovery_state
    await _set_interrupted_mixed_dispatch(manager, entry, checkpoint)
    entry.runtime_data.client.async_send_user_command.side_effect = MaticError(
        "local send rejected"
    )

    await async_recover_managed_run(hass, entry, "serial")

    assert manager.control.pending_stop_run_id("serial") is None
    assert manager.history.snapshot("serial")["last_run"]["outcome"] == "unverified"
    assert recovery_record(manager) is None


async def test_restart_does_not_replay_ambiguous_mixed_recovery_stop(
    hass, recovery_state
):
    manager, entry, checkpoint, _ = recovery_state
    await _set_interrupted_mixed_dispatch(manager, entry, checkpoint)

    async def transmitted_then_lost_ack(command, *, on_transmitted=None):
        assert command is UserCommand.STOP
        if on_transmitted is not None:
            on_transmitted()
        raise MaticError("acknowledgment lost")

    entry.runtime_data.client.async_send_user_command.side_effect = (
        transmitted_then_lost_ack
    )
    with patch(
        "custom_components.matic_robot.restart.schedule_dock_after_stop"
    ) as schedule:
        await async_recover_managed_run(hass, entry, "serial")

    assert entry.runtime_data.client.async_send_user_command.await_count == 1
    schedule.assert_called_once()
    assert manager.control.pending_stop_run_id("serial") == "run"
    assert manager.history.snapshot("serial")["last_run"]["outcome"] == "cancelled"

    restored = CleaningPlanManager(hass)
    restored.repository.store = SimpleNamespace(
        async_save=AsyncMock(),
        async_load=AsyncMock(return_value=deepcopy(manager.repository.data)),
    )
    await restored.async_load()
    entry.runtime_data.cleaning_plans = restored
    with patch(
        "custom_components.matic_robot.restart.schedule_dock_after_stop"
    ) as schedule_settlement:
        await async_recover_managed_run(hass, entry, "serial")
    entry.runtime_data.client.async_send_user_command.assert_awaited_once()
    schedule_settlement.assert_called_once()


@pytest.mark.parametrize("transmitted", [False, True])
async def test_restart_cancellation_respects_mixed_stop_transmission(
    hass, recovery_state, transmitted
):
    manager, entry, checkpoint, _ = recovery_state
    await _set_interrupted_mixed_dispatch(manager, entry, checkpoint)

    async def cancel_stop(_command, *, on_transmitted=None):
        if transmitted and on_transmitted is not None:
            on_transmitted()
        raise asyncio.CancelledError

    entry.runtime_data.client.async_send_user_command.side_effect = cancel_stop
    with (
        patch(
            "custom_components.matic_robot.restart.schedule_dock_after_stop"
        ) as schedule,
        pytest.raises(asyncio.CancelledError),
    ):
        await async_recover_managed_run(hass, entry, "serial")

    if transmitted:
        assert manager.control.pending_stop_run_id("serial") == "run"
        schedule.assert_called_once()
    else:
        assert manager.control.pending_stop_run_id("serial") is None
        schedule.assert_not_called()


@pytest.mark.parametrize("transmitted", [False, True])
async def test_restart_unexpected_stop_error_respects_transmission(
    hass, recovery_state, transmitted
):
    manager, entry, checkpoint, _ = recovery_state
    await _set_interrupted_mixed_dispatch(manager, entry, checkpoint)

    async def fail_stop(_command, *, on_transmitted=None):
        if transmitted and on_transmitted is not None:
            on_transmitted()
        raise RuntimeError("transport implementation failure")

    entry.runtime_data.client.async_send_user_command.side_effect = fail_stop
    with patch(
        "custom_components.matic_robot.restart.schedule_dock_after_stop"
    ) as schedule:
        if transmitted:
            await async_recover_managed_run(hass, entry, "serial")
        else:
            with pytest.raises(RuntimeError, match="transport implementation failure"):
                await async_recover_managed_run(hass, entry, "serial")

    if transmitted:
        assert manager.control.pending_stop_run_id("serial") == "run"
        schedule.assert_called_once()
    else:
        assert manager.control.pending_stop_run_id("serial") is None
        schedule.assert_not_called()


@pytest.mark.parametrize(
    "case",
    [
        "valid",
        "bad_index",
        "replacement",
        "timeout",
        "cancel",
        "stop",
        "stop_during_wait",
        "missing_history",
        "bad_history",
        "changed_history",
        "history_error",
        "enriched_history",
    ],
)
async def test_handoff_checkpoint_resumes_remaining_legs_after_restart(
    hass, recovery_state, case
):
    """A shutdown during settings handoff resumes the next leg, not the old one."""
    manager, entry, checkpoint, room = recovery_state
    next_room = CleaningRoom("office", "Office", "mop", "standard")
    checkpoint.update(
        {
            "phase": "handoff",
            "handoff_history": [],
            "leg_index": 0 if case == "bad_index" else 1,
            "single_room_missions": True,
            "rooms": [asdict(room), asdict(next_room)],
            "completed_room_ids": [] if case == "bad_index" else [room.room_id],
            **({"stop_intent": "after_room"} if case == "stop" else {}),
        }
    )
    if case == "missing_history":
        checkpoint.pop("handoff_history")
    elif case == "bad_history":
        checkpoint["handoff_history"] = [None]
    elif case in {"changed_history", "enriched_history"}:
        key = b"synthetic-history-key"
        entry.runtime_data.client.async_get_cleaning_session_records.return_value = (
            SimpleNamespace(key=key, session=SimpleNamespace(enriched=True)),
        )
        if case == "enriched_history":
            checkpoint["handoff_history"] = [hashlib.sha256(key).hexdigest()]
    elif case == "history_error":
        entry.runtime_data.client.async_get_cleaning_session_records.side_effect = (
            CannotConnectError("unavailable")
        )
    manager.repository.robot("serial")["last_run"]["room_count"] = 2
    await save_run_checkpoint(manager, checkpoint)
    entry.runtime_data.client.async_get_cleaning_session_identity.return_value = (
        b"replacement" if case == "replacement" else b""
    )
    entry.robot.show("idle")

    async def execute(*_args, **kwargs):
        assert kwargs["recovery"]["recovery_checkpoint"]["phase"] == "handoff"
        assert kwargs["recovered_dispatch"] is None
        assert kwargs["handoff_expected_identity"] == b""
        assert kwargs["mapped_room_names"] == ("Kitchen", "Office", "Hall")

    async def wait_for_handoff(*_args, **_kwargs):
        assert _kwargs["finish_room_event"] is manager.control.finish_room_event(
            "serial"
        )
        if case == "cancel":
            manager.control.begin_managed_motion("serial")
        if case == "stop_during_wait":
            manager.control.finish_room_event("serial").set()
        return case != "timeout"

    with (
        patch(
            "custom_components.matic_robot.restart.async_wait_for_settled_leg_handoff",
            AsyncMock(side_effect=wait_for_handoff),
        ) as settled,
        patch(
            "custom_components.matic_robot.restart.async_execute_rooms",
            side_effect=execute,
        ) as runner,
    ):
        await async_recover_managed_run(hass, entry, "serial")

    if case in {"valid", "timeout", "cancel", "stop_during_wait", "enriched_history"}:
        settled.assert_awaited_once()
    else:
        settled.assert_not_awaited()
    if case in {"valid", "enriched_history"}:
        runner.assert_awaited_once()
    else:
        runner.assert_not_awaited()
    if case == "stop_during_wait":
        assert (
            manager.history.snapshot("serial")["last_run"]["reason_code"]
            == "managed_stop"
        )
    entry.runtime_data.client.async_send_user_command.assert_not_awaited()


@pytest.mark.parametrize("phase", ["accepted", "handoff", "verifying"])
@pytest.mark.parametrize("rename_timing", ["before_recovery", "during_history"])
async def test_recovery_rejects_native_name_alias_without_dispatch_or_credit(
    hass, recovery_state, phase, rename_timing
):
    """A same-floor rename cannot authorize a queued leg or completion credit."""
    manager, entry, checkpoint, room = recovery_state
    runtime = entry.runtime_data
    floor = runtime.session.floor.value
    renamed = replace(
        floor,
        rooms=(
            floor.rooms[0],
            replace(floor.rooms[1], name="The Kitchen"),
            *floor.rooms[2:],
        ),
    )
    assert plan_floor_token(renamed) == checkpoint["floor_token"]
    if phase == "handoff":
        previous = CleaningRoom("office", "Office", "mop", "standard")
        checkpoint.update(
            phase="handoff",
            handoff_history=[],
            leg_index=1,
            rooms=[asdict(previous), asdict(room)],
            completed_room_ids=[previous.room_id],
        )
        manager.repository.robot("serial")["last_run"].update(
            room_count=2, completed_room_count=1
        )
    elif phase == "verifying":
        checkpoint.update(
            phase="verifying",
            verification_deadline=(
                dt_util.utcnow() + timedelta(seconds=300)
            ).isoformat(),
        )
    if phase != "accepted":
        runtime.client.async_get_cleaning_session_identity.return_value = b""
        entry.robot.show("idle")
    await save_run_checkpoint(manager, checkpoint)
    before_count = manager.history.snapshot("serial")["last_run"][
        "completed_room_count"
    ]

    async def history(**_kwargs):
        if rename_timing == "during_history":
            runtime.session.floor.value = renamed
        return ()

    runtime.client.async_get_cleaning_session_records.side_effect = history
    if rename_timing == "before_recovery":
        runtime.session.floor.value = renamed
    with (
        patch("custom_components.matic_robot.restart.RECOVERY_ATTEMPTS", 1),
        patch(
            "custom_components.matic_robot.restart.async_wait_for_settled_leg_handoff",
            AsyncMock(return_value=True),
        ),
        patch(
            "custom_components.matic_robot.restart.async_execute_rooms",
            new_callable=AsyncMock,
        ) as execute,
        patch(
            "custom_components.matic_robot.restart.async_verify_leg_completion",
            AsyncMock(return_value={room.room_id: (dt_util.utcnow().isoformat(), 30)}),
        ) as verify,
    ):
        await async_recover_managed_run(hass, entry, "serial")

    execute.assert_not_awaited()
    verify.assert_not_awaited()
    runtime.client.async_send_user_command.assert_not_awaited()
    runtime.session.heartbeat.async_confirm_room_completed.assert_not_called()
    run = manager.history.snapshot("serial")["last_run"]
    assert run["outcome"] == "unverified"
    assert run["completed_room_count"] == before_count


@pytest.mark.parametrize(
    "case",
    [
        "dispatching",
        "starting",
        "no_identity",
        "changed",
        "ended",
        "unknown",
        "floor",
        "history_error",
        "malformed",
        "no_entity",
        "superseded",
        "bad_time",
        "bad_baseline",
        "stop_intent",
        "bad_deadline",
        "naive_deadline",
    ],
)
async def test_ambiguous_recovery_never_dispatches(hass, recovery_state, case):
    manager, entry, checkpoint, _ = recovery_state
    client = entry.runtime_data.client
    if case in {"dispatching", "starting"}:
        checkpoint["phase"] = case
    elif case == "no_identity":
        checkpoint["native_identity_hash"] = None
    elif case in {"changed", "ended", "unknown"}:
        client.async_get_cleaning_session_identity.return_value = {
            "changed": b"another",
            "ended": b"",
            "unknown": None,
        }[case]
    elif case == "floor":
        entry.runtime_data.slam_map.floor_plan_is_current.return_value = False
    elif case == "history_error":
        client.async_get_cleaning_session_records.side_effect = CannotConnectError(
            "unavailable"
        )
    elif case == "malformed":
        checkpoint["rooms"] = [{"invalid": True}]
    elif case == "no_entity":
        er.async_get(hass).async_remove(checkpoint["entity_id"])
    elif case == "superseded":
        client.async_get_cleaning_session_identity.side_effect = [
            b"synthetic-session",
            b"replacement",
        ]
    elif case == "bad_time":
        checkpoint["dispatched_at"] = "invalid"
    elif case == "bad_baseline":
        checkpoint["history_baseline"] = None
    elif case == "stop_intent":
        checkpoint["stop_intent"] = "immediate"
    elif case == "bad_deadline":
        checkpoint["completion_deadline"] = "invalid"
    elif case == "naive_deadline":
        checkpoint["completion_deadline"] = "2026-01-01T00:00:00"
    await manager.recovery.async_set_recovery_checkpoint("serial", "run", checkpoint)
    with (
        patch("custom_components.matic_robot.restart.RECOVERY_ATTEMPTS", 1),
        patch(
            "custom_components.matic_robot.restart.async_execute_rooms",
            new_callable=AsyncMock,
        ) as runner,
    ):
        await async_recover_managed_run(hass, entry, "serial")
    runner.assert_not_awaited()
    client.async_send_user_command.assert_not_awaited()
    snapshot = manager.history.snapshot("serial")
    assert snapshot["last_run"]["outcome"] == (
        "cancelled" if case == "stop_intent" else "unverified"
    )
    assert snapshot["active_plan"] is None
    assert recovery_record(manager) is None


async def test_repeated_shutdown_preserves_checkpoint(hass, recovery_state):
    manager, entry, _, _ = recovery_state
    hass.set_state(CoreState.stopping)
    entry.runtime_data.client.async_get_cleaning_session_identity.side_effect = (
        asyncio.CancelledError
    )
    with pytest.raises(asyncio.CancelledError):
        await async_recover_managed_run(hass, entry, "serial")
    assert recovery_record(manager) is not None
