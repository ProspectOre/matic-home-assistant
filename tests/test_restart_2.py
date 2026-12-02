"""Restart tests."""

import hashlib
from copy import deepcopy
from dataclasses import asdict
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from homeassistant.core import CoreState, ServiceCall, callback
from homeassistant.util import dt as dt_util

from custom_components.matic_robot.client.commands import UserCommand
from custom_components.matic_robot.client.exceptions import CannotConnectError
from custom_components.matic_robot.client.models import RobotActivity
from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.managed_area import _async_wait_for_area_end
from custom_components.matic_robot.managed_executor import async_execute_rooms
from custom_components.matic_robot.managed_observation import (
    NativeRoomVerdict,
    async_wait_for_owned_start,
)
from custom_components.matic_robot.managed_run import PlanCancelledError, RoomRunOutcome
from custom_components.matic_robot.plan_model import CleaningRoom
from custom_components.matic_robot.plans import CleaningPlanManager
from custom_components.matic_robot.restart import async_recover_managed_run
from custom_components.matic_robot.robot_commands import CleanPlanArea
from tests.plans.fakes import recovery_record, save_run_checkpoint
from tests.restart_test_support import (
    _area_entry,
    _area_leg_checkpoint,
)
from tests.restart_test_support import (
    fast_area_polls as _fast_area_polls,  # noqa: F401
)
from tests.session_fakes import FakeRobot, robot_port
from tests.wire_builders import _session_identity


async def test_checkpoint_load_preserves_active_room_and_hides_private_state(
    hass, recovery_state
):
    manager, _, _, room = recovery_state
    await manager.recovery.async_checkpoint_stop_intent(
        "serial", "after_room", run_id="run"
    )
    saved = deepcopy(manager.repository.data)
    assert manager.control.finish_room_event("serial").is_set()
    manager.control.finish_room_event("serial").clear()
    manager.repository.store.async_load = AsyncMock(return_value=saved)
    await manager.async_load()
    snapshot = manager.history.snapshot("serial")
    assert snapshot["active_plan"]["status"] == "recovering"
    assert snapshot["active_plan"]["smart_stop_pending"] is True
    assert snapshot["active_plan"]["smart_stop_phase"] == "finishing_room"
    assert manager.control.finish_room_event("serial").is_set()
    assert "recovery_checkpoint" not in snapshot["last_run"]
    assert snapshot["interrupted_runs"] == 0
    await manager.ledger.async_mark_completed(
        "serial", "plan", room, duration_seconds=30
    )
    await manager.ledger.async_mark_completed(
        "serial", "plan", room, duration_seconds=30
    )
    assert manager.history.snapshot("serial")["completed_runs"] == 1
    assert manager.history.snapshot("serial")["active_plan"]["smart_stop_phase"] == (
        "returning_to_dock"
    )


async def test_recovery_retries_then_honors_stop(hass, recovery_state):
    manager, entry, _, _ = recovery_state
    client = entry.runtime_data.client
    client.async_get_cleaning_session_identity.side_effect = CannotConnectError(
        "offline"
    )

    async def stop_after_retry(s):  # s is 0 for the finalizer's yield
        assert not s or manager.control.request_stop("serial").behavior == "immediate"

    with patch(
        "custom_components.matic_robot.restart.asyncio.sleep",
        side_effect=stop_after_retry,
    ):
        await async_recover_managed_run(hass, entry, "serial")
    assert (
        manager.history.snapshot("serial")["last_run"]["reason_code"] == "managed_stop"
    )
    client.async_send_user_command.assert_not_awaited()


async def test_recovered_command_remains_owned_and_stop_fenced(hass, recovery_state):
    manager, entry, _, _ = recovery_state

    async def execute(*args, **kwargs):
        token = manager.control.begin_managed_motion("serial")
        await kwargs["managed_user_command"](token, UserCommand.STOP)
        assert manager.control.stop_pending("serial")
        await manager.ledger.async_finish_run(
            "serial", "run", "cancelled", "managed_stop", 0
        )

    with patch(
        "custom_components.matic_robot.restart.async_execute_rooms",
        side_effect=execute,
    ):
        await async_recover_managed_run(hass, entry, "serial")
    entry.runtime_data.client.async_send_user_command.assert_awaited_once_with(
        UserCommand.STOP
    )


async def test_recovery_storage_ignores_retired_run_and_preserves_stop_intent(
    hass, recovery_state
):
    manager, entry, checkpoint, _ = recovery_state
    await manager.recovery.async_set_recovery_checkpoint("serial", "different-run", {})
    assert recovery_record(manager)["recovery_checkpoint"] == checkpoint
    await manager.recovery.async_checkpoint_stop_intent(
        "serial", "after_room", run_id="run"
    )
    await manager.recovery.async_set_recovery_checkpoint("serial", "run", checkpoint)
    assert (
        recovery_record(manager)["recovery_checkpoint"]["stop_intent"] == "after_room"
    )
    await manager.ledger.async_finish_run(
        "serial", "run", "cancelled", "managed_stop", 0
    )
    await manager.recovery.async_mark_recovery_status(
        "serial", "running", reason="obsolete"
    )
    await async_recover_managed_run(hass, entry, "serial")
    assert recovery_record(manager) is None


async def test_new_plan_cannot_replace_pending_recovery(hass, recovery_state):
    manager, _, checkpoint, room = recovery_state
    from homeassistant.exceptions import ServiceValidationError

    with pytest.raises(ServiceValidationError, match="reconnecting"):
        await async_execute_rooms(
            hass,
            ServiceCall(hass, DOMAIN, "run_selected_plan", checkpoint["data"]),
            manager,
            checkpoint["entity_id"],
            "serial",
            [room],
            floor_token="floor",
            robot=robot_port(),
        )


async def test_cooperative_shutdown_does_not_finalize(hass, recovery_state):
    manager, _, checkpoint, room = recovery_state
    await manager.ledger.async_finish_run("serial", "run", "unverified", "test", 0)
    hass.set_state(CoreState.stopping)
    with patch(
        "custom_components.matic_robot.managed_leg.async_run_room_leg",
        AsyncMock(side_effect=PlanCancelledError),
    ):
        await async_execute_rooms(
            hass,
            ServiceCall(hass, DOMAIN, "run_selected_plan", checkpoint["data"]),
            manager,
            checkpoint["entity_id"],
            "serial",
            [room],
            floor_token="floor",
            robot=robot_port(),
        )
    assert manager.history.snapshot("serial")["last_run"]["outcome"] == "running"


async def test_stop_during_recovery_status_save_wins(hass, recovery_state):
    manager, entry, _, _ = recovery_state

    async def stop(*_args, **_kwargs):
        manager.control.request_stop("serial")

    with (
        patch.object(manager.recovery, "async_mark_recovery_status", side_effect=stop),
        patch(
            "custom_components.matic_robot.restart.async_execute_rooms",
            new_callable=AsyncMock,
        ) as runner,
    ):
        await async_recover_managed_run(hass, entry, "serial")
    runner.assert_not_awaited()
    assert manager.history.snapshot("serial")["last_run"]["outcome"] == "cancelled"


async def test_verified_credit_retries_failed_persistence_without_duplication(
    hass, recovery_state
):
    manager, _, _, room = recovery_state
    manager.repository.store.async_save.side_effect = [
        OSError("disk unavailable"),
        None,
    ]
    with pytest.raises(OSError):
        await manager.ledger.async_mark_completed(
            "serial", "plan", room, duration_seconds=30
        )
    await manager.ledger.async_mark_completed(
        "serial", "plan", room, duration_seconds=30
    )
    assert manager.repository.store.async_save.await_count >= 2
    assert manager.history.snapshot("serial")["completed_runs"] == 1


async def test_restart_after_final_credit_preserves_verified_completion(
    hass, recovery_state
):
    manager, entry, _, room = recovery_state
    events = []
    hass.bus.async_listen("matic_robot_plan_finished", events.append)
    await manager.ledger.async_mark_completed(
        "serial", "plan", room, duration_seconds=30
    )
    entry.runtime_data.client.async_get_cleaning_session_identity.return_value = b""
    with patch(
        "custom_components.matic_robot.restart.async_execute_rooms",
        new_callable=AsyncMock,
    ) as runner:
        await async_recover_managed_run(hass, entry, "serial")
    runner.assert_not_awaited()
    entry.runtime_data.client.async_send_user_command.assert_not_awaited()
    assert manager.history.snapshot("serial")["last_run"]["outcome"] == "completed"
    assert manager.history.snapshot("serial")["completed_runs"] == 1
    await hass.async_block_till_done()
    assert "room_outcomes" not in events[0].data


@pytest.mark.parametrize("paused", [False, True])
async def test_reloaded_room_retains_elapsed_and_original_timestamps(
    hass, recovery_state, paused
):
    manager, _, checkpoint, room = recovery_state
    robot = manager.repository.robot("serial")
    active = robot["active_plan"]
    earlier = (dt_util.utcnow() - timedelta(seconds=90)).isoformat()
    active.update(
        started=earlier,
        cleaning_started=earlier,
        active_elapsed_seconds=45,
        active_segment_started=None if paused else earlier,
    )
    persisted = deepcopy(manager.repository.data)
    restored = CleaningPlanManager(hass)
    restored.repository.store = SimpleNamespace(
        async_load=AsyncMock(return_value=persisted), async_save=AsyncMock()
    )
    await restored.async_load()
    await restored.recovery.async_mark_recovery_status(
        "serial", "running", reason="test"
    )
    assert not await restored.ledger.async_mark_started(
        "serial", "plan", room, run_id="run"
    )
    recovered = restored.history.snapshot("serial")["active_plan"]
    assert recovered["started"] == earlier
    assert recovered["cleaning_started"] == earlier
    assert recovered["active_elapsed_seconds"] >= (45 if paused else 135)
    await restored.recovery.async_set_recovery_checkpoint("serial", "run", checkpoint)
    another = CleaningRoom("office", "Office", "vacuum", "standard")
    assert await restored.ledger.async_mark_started(
        "serial", "plan", another, run_id="run"
    )
    await restored.recovery.async_set_recovery_checkpoint("serial", "run", checkpoint)
    assert recovery_record(restored)["recovery_checkpoint"]["started_room_ids"] == [
        room.room_id,
        another.room_id,
    ]
    assert not await restored.ledger.async_mark_started(
        "serial", "plan", room, run_id="run"
    )


@pytest.mark.parametrize("multi", [False, True])
@pytest.mark.parametrize("provenance", ["user", "automation"])
async def test_startup_rejoins_real_executor_to_completion_without_clean_command(
    hass, recovery_state, multi, provenance
):
    manager, entry, checkpoint, room = recovery_state
    starts = []
    hass.bus.async_listen("matic_robot_room_started", starts.append)
    completions = []
    hass.bus.async_listen("matic_robot_room_completed", completions.append)
    rooms = (
        [room, CleaningRoom("office", "Office", "vacuum", "standard")]
        if multi
        else [room]
    )
    if multi:
        await manager.ledger.async_begin_run(
            "serial",
            "plan",
            "run",
            2,
            trigger="automation",
            service="run_selected_plan",
        )
        checkpoint["rooms"] = [asdict(value) for value in rooms]
        await manager.recovery.async_set_recovery_checkpoint(
            "serial", "run", checkpoint
        )
        await manager.ledger.async_mark_started(
            "serial", "plan", rooms[1], run_id="run"
        )
    manager.repository.robot("serial")["last_run"]["provenance"] = provenance
    with (
        patch(
            "custom_components.matic_robot.managed_dispatch.async_dispatch_leg_command",
            new_callable=AsyncMock,
        ) as dispatch,
        patch(
            "custom_components.matic_robot.managed_observation.async_wait_for_owned_start",
            AsyncMock(return_value=RobotActivity.CLEANING),
        ),
        patch(
            "custom_components.matic_robot.managed_observation.async_wait_with_native_identity",
            AsyncMock(return_value=(RoomRunOutcome.HANDOFF_CANDIDATE, None)),
        ),
        patch(
            "custom_components.matic_robot.managed_observation.async_wait_for_active_session_resolution",
            AsyncMock(return_value=False),
        ),
        patch(
            "custom_components.matic_robot.managed_observation.async_adjudicate_room_end",
            AsyncMock(return_value=NativeRoomVerdict.COMPLETED),
        ),
        patch(
            "custom_components.matic_robot.managed_observation.async_verify_leg_completion",
            AsyncMock(
                return_value={
                    value.room_id: (dt_util.utcnow().isoformat(), 30) for value in rooms
                }
            ),
        ),
    ):
        await async_recover_managed_run(hass, entry, "serial")
    dispatch.assert_not_awaited()
    entry.runtime_data.client.async_send_user_command.assert_not_awaited()
    run = manager.history.snapshot("serial")["last_run"]
    assert run["run_id"] == "run"
    assert run["outcome"] == "completed"
    assert run["completed_room_count"] == len(rooms)
    assert manager.history.snapshot("serial")["active_plan"] is None
    await hass.async_block_till_done()
    assert not starts
    assert len(completions) == len(rooms)
    assert all(event.data["provenance"] == provenance for event in completions)
    assert run["provenance"] == provenance


@pytest.mark.parametrize("multi", [False, True])
@pytest.mark.parametrize("handoff_read", [2, 3])
@pytest.mark.parametrize(
    "state,identity,verified",
    [
        ("returning", b"", True),
        ("docked", b"", True),
        ("returning", b"", False),
        ("idle", b"", False),
        ("returning", b"replacement", False),
        ("returning", None, False),
    ],
)
async def test_recovery_handoff_terminal_state_uses_history_not_new_start(
    hass, recovery_state, multi, handoff_read, state, identity, verified
):
    manager, entry, checkpoint, room = recovery_state
    rooms = (
        [room, CleaningRoom("office", "Office", "vacuum", "standard")]
        if multi
        else [room]
    )
    if multi:
        await manager.ledger.async_begin_run(
            "serial",
            "plan",
            "run",
            2,
            trigger="automation",
            service="run_selected_plan",
        )
        checkpoint["rooms"] = [asdict(r) for r in rooms]
        await manager.recovery.async_set_recovery_checkpoint(
            "serial", "run", checkpoint
        )
    reads = 0

    async def native_identity():
        nonlocal reads
        reads += 1
        if reads == handoff_read:
            entry.robot.show(state)
        if reads < handoff_read:
            return b"synthetic-session"
        return identity

    entry.runtime_data.client.async_get_cleaning_session_identity.side_effect = (
        native_identity
    )
    with (
        patch(
            "custom_components.matic_robot.managed_observation.ACTIVE_SESSION_UNKNOWN_RETRY_SECONDS",
            0,
        ),
        patch("custom_components.matic_robot.managed_run.RECONNECT_SECONDS", 0),
        patch(
            "custom_components.matic_robot.managed_observation.async_adjudicate_room_end",
            AsyncMock(
                return_value=NativeRoomVerdict.COMPLETED
                if verified
                else NativeRoomVerdict.UNVERIFIED
            ),
        ) as room_history,
        patch(
            "custom_components.matic_robot.managed_observation.async_verify_leg_completion",
            AsyncMock(
                return_value={
                    r.room_id: (dt_util.utcnow().isoformat(), 30) for r in rooms
                }
                if verified
                else {}
            ),
        ) as leg_history,
        patch(
            "custom_components.matic_robot.managed_dispatch.async_dispatch_leg_command",
            new_callable=AsyncMock,
        ) as dispatch,
    ):
        await async_recover_managed_run(hass, entry, "serial")
    run = manager.history.snapshot("serial")["last_run"]
    assert run["outcome"] == ("completed" if verified else "unverified")
    history = leg_history if multi else room_history
    if state in {"returning", "docked"} and identity == b"":
        history.assert_awaited_once()
    else:
        history.assert_not_awaited()
    dispatch.assert_not_awaited()
    entry.runtime_data.client.async_send_user_command.assert_not_awaited()


async def test_restart_does_not_confirm_native_history_after_ownership_changes(
    hass, recovery_state
):
    manager, entry, checkpoint, room = recovery_state
    second_room = CleaningRoom("office", "Office", "vacuum", "standard")
    rooms = [room, second_room]
    await manager.ledger.async_begin_run(
        "serial",
        "plan",
        "run",
        len(rooms),
        trigger="automation",
        service="run_selected_plan",
    )
    checkpoint.update(
        {
            "phase": "verifying",
            "verification_deadline": (
                dt_util.utcnow() + timedelta(minutes=1)
            ).isoformat(),
            "rooms": [asdict(value) for value in rooms],
            "completed_room_ids": [],
        }
    )
    await manager.recovery.async_set_recovery_checkpoint("serial", "run", checkpoint)
    manager.ledger.async_mark_completed = AsyncMock(return_value=False)
    entry.runtime_data.client.async_get_cleaning_session_identity.return_value = b""
    completed_events = []
    hass.bus.async_listen("matic_robot_room_completed", completed_events.append)

    evidence = {value.room_id: (dt_util.utcnow().isoformat(), 30) for value in rooms}
    with (
        patch("custom_components.matic_robot.restart.RECOVERY_ATTEMPTS", 1),
        patch(
            "custom_components.matic_robot.restart.async_verify_leg_completion",
            AsyncMock(return_value=evidence),
        ) as verify,
    ):
        await async_recover_managed_run(hass, entry, "serial")

    verify.assert_awaited_once()
    assert manager.ledger.async_mark_completed.await_count == 1
    assert all(
        call.kwargs["run_id"] == "run"
        for call in manager.ledger.async_mark_completed.await_args_list
    )
    entry.runtime_data.session.heartbeat.async_confirm_room_completed.assert_not_called()
    await hass.async_block_till_done()
    assert completed_events == []
    run = manager.history.snapshot("serial")["last_run"]
    assert run["outcome"] == "unverified"
    assert run["completed_room_count"] == 0
    entry.runtime_data.client.async_send_user_command.assert_not_awaited()


async def test_recovered_paused_start_enters_resume_monitor(hass):
    robot = FakeRobot()
    robot.show("paused")
    assert (
        await async_wait_for_owned_start(
            robot.port(session_identity=AsyncMock()),
            120,
            None,
            [],
            MagicMock(),
            None,
            b"synthetic",
            already_accepted=True,
        )
        == "paused"
    )


async def test_restart_rejoins_an_accepted_area_until_its_session_ends(
    hass, recovery_state, fast_area_polls
):
    manager, entry, checkpoint, room = recovery_state
    await _area_leg_checkpoint(manager, checkpoint, room)
    client = entry.runtime_data.client
    events = []
    hass.bus.async_listen(
        f"{DOMAIN}_area_started", callback(lambda event: events.append(event))
    )
    hass.bus.async_listen(
        f"{DOMAIN}_area_finished", callback(lambda event: events.append(event))
    )
    mark_started = manager.ledger.areas.async_mark_started

    async def rejoined(*args, **kwargs):
        await mark_started(*args, **kwargs)
        # The area's own session ends once the run has rejoined it.
        client.async_get_cleaning_session_identity.return_value = b""

    manager.ledger.areas.async_mark_started = rejoined
    with entry.robot.taking_starts():
        await async_recover_managed_run(hass, entry, "serial")
    await hass.async_block_till_done()

    assert not entry.robot.started
    client.async_send_user_command.assert_not_awaited()
    # A rejoined area keeps its start and announces only its finish.
    assert [event.event_type for event in events] == [f"{DOMAIN}_area_finished"]
    assert events[0].data["area_id"] == "rug"
    snapshot = manager.history.snapshot("serial")
    assert snapshot["last_run"]["outcome"] == "completed"
    assert snapshot["active_plan"] is None


async def test_restart_does_not_rejoin_an_area_whose_session_ended(
    hass, recovery_state
):
    manager, entry, checkpoint, room = recovery_state
    await _area_leg_checkpoint(manager, checkpoint, room)
    entry.runtime_data.client.async_get_cleaning_session_identity.return_value = b""

    with patch("custom_components.matic_robot.restart.async_execute_rooms") as execute:
        await async_recover_managed_run(hass, entry, "serial")

    execute.assert_not_called()
    entry.runtime_data.client.async_send_user_command.assert_not_awaited()
    assert manager.history.snapshot("serial")["last_run"]["outcome"] == "unverified"


async def test_restart_completes_a_run_whose_last_area_finished(hass, recovery_state):
    manager, entry, checkpoint, room = recovery_state
    await manager.ledger.async_mark_completed(
        "serial", "plan", room, run_id="run", duration_seconds=30
    )
    await _area_leg_checkpoint(manager, checkpoint, room, finished_area_legs=[1])
    entry.runtime_data.client.async_get_cleaning_session_identity.return_value = b""

    with patch("custom_components.matic_robot.restart.async_execute_rooms") as execute:
        await async_recover_managed_run(hass, entry, "serial")

    execute.assert_not_called()
    entry.runtime_data.client.async_send_user_command.assert_not_awaited()
    snapshot = manager.history.snapshot("serial")
    assert snapshot["last_run"]["outcome"] == "completed"
    assert snapshot["last_run"]["completed_room_count"] == 1


@pytest.mark.parametrize("phase", ["verifying", "dispatching"])
async def test_restart_never_verifies_or_mixes_an_area_leg(hass, recovery_state, phase):
    manager, entry, checkpoint, room = recovery_state
    changes = {"phase": phase}
    if phase == "verifying":
        changes["verification_deadline"] = (
            dt_util.utcnow() + timedelta(minutes=5)
        ).isoformat()
    else:
        changes["mixed_initial_session_hash"] = hashlib.sha256(b"session").hexdigest()
    await _area_leg_checkpoint(manager, checkpoint, room, **changes)

    with patch("custom_components.matic_robot.restart.async_execute_rooms") as execute:
        await async_recover_managed_run(hass, entry, "serial")

    execute.assert_not_called()
    entry.runtime_data.client.async_get_cleaning_session_identity.assert_not_awaited()
    entry.runtime_data.client.async_send_user_command.assert_not_awaited()
    assert manager.history.snapshot("serial")["last_run"]["outcome"] == "unverified"


@pytest.mark.parametrize("area_finished", [False, True])
async def test_restart_handoff_after_an_area_requires_its_finish(
    hass, recovery_state, area_finished
):
    manager, entry, checkpoint, room = recovery_state
    checkpoint.update(
        {
            "phase": "handoff",
            "entries": [_area_entry(), {"kind": "room", "room_id": room.room_id}],
            "leg_index": 1,
            "handoff_history": [],
            "finished_area_legs": [0] if area_finished else [],
        }
    )
    await manager.recovery.async_set_recovery_checkpoint("serial", "run", checkpoint)

    with (
        patch(
            "custom_components.matic_robot.restart.async_wait_for_settled_leg_handoff",
            AsyncMock(return_value=True),
        ),
        patch("custom_components.matic_robot.restart.async_execute_rooms") as execute,
    ):
        await async_recover_managed_run(hass, entry, "serial")

    assert execute.called is area_finished
    if area_finished:
        assert execute.call_args.kwargs["recovered_dispatch"] is None
        assert execute.call_args.kwargs["handoff_expected_identity"] == (
            b"synthetic-session"
        )


async def test_restart_handoff_dispatches_the_next_custom_area(
    hass, recovery_state, fast_area_polls
):
    manager, entry, checkpoint, room = recovery_state
    checkpoint.update(
        {
            "phase": "handoff",
            "entries": [{"kind": "room", "room_id": room.room_id}, _area_entry()],
            "leg_index": 1,
            "completed_room_ids": [room.room_id],
            "handoff_history": [],
        }
    )
    await save_run_checkpoint(manager, checkpoint)
    client = entry.runtime_data.client
    identity = client.async_get_cleaning_session_identity
    entry.robot.show("docked")

    async def send_command(command):
        identity.return_value = _session_identity(command.session_id)
        entry.robot.show("cleaning")

    async def area_ends(*args):
        # The area's own session ends once its start was confirmed.
        identity.return_value = b""
        entry.robot.show("docked")
        await _async_wait_for_area_end(*args)

    entry.robot.on_start = send_command

    with (
        entry.robot.taking_starts(),
        patch(
            "custom_components.matic_robot.restart.async_wait_for_settled_leg_handoff",
            AsyncMock(return_value=True),
        ),
        patch(
            "custom_components.matic_robot.managed_observation.async_wait_for_settled_leg_handoff",
            AsyncMock(return_value=True),
        ),
        patch(
            "custom_components.matic_robot.managed_area._async_wait_for_area_end",
            side_effect=area_ends,
        ),
    ):
        await async_recover_managed_run(hass, entry, "serial")

    [command] = entry.robot.started
    assert isinstance(command, CleanPlanArea)
    assert (command.area_id, command.fingerprint) == ("rug", "f" * 64)
    assert manager.history.snapshot("serial")["last_run"]["outcome"] == "completed"
    client.async_send_user_command.assert_not_awaited()
