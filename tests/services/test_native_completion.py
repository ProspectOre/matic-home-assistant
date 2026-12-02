"""Native completion reconciliation and robot observation."""

import asyncio
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from homeassistant.exceptions import (
    ServiceValidationError,
)
from homeassistant.util import dt as dt_util

from custom_components.matic_robot.client.exceptions import (
    MaticError,
)
from custom_components.matic_robot.client.models import (
    CleaningSession,
    CleaningSessionRecord,
    RobotActivity,
)
from custom_components.matic_robot.managed_observation import (
    _async_wait_for_robot_activity,
)
from custom_components.matic_robot.managed_reconciliation import (
    _async_expire_native_reconciliation,
    _async_reconcile_native_stop,
    _native_completion_match,
    schedule_native_reconciliation,
)
from custom_components.matic_robot.managed_run import (
    NativeReconciliation,
)
from custom_components.matic_robot.plan_model import (
    CleaningRoom,
)
from custom_components.matic_robot.plans import CleaningPlanManager
from custom_components.matic_robot.stop_return import (
    ensure_stop_settled,
)
from tests.plans.fakes import memory_manager
from tests.session_fakes import FakeRobot


@pytest.mark.parametrize("run_id", [None, "synthetic-run"])
async def test_oem_stop_reconciliation_credits_late_native_session(
    hass, run_id
) -> None:
    """The ten-minute OEM stop can finish a room after the runner saw an error."""
    robot = FakeRobot()
    manager = memory_manager(hass)
    room = CleaningRoom("room-study", "Study", "vacuum", "quick")
    now = dt_util.utcnow()
    events = []
    hass.bus.async_listen("matic_robot_room_reconciled", events.append)
    await manager.ledger.async_mark_started("serial", "away", room)
    await manager.ledger.async_mark_failed(
        "serial",
        "away",
        room,
        "The selected Matic robot reported an error",
        native_reconciliation={
            "plan_id": "away",
            "room_id": room.room_id,
            "room": room.name,
            "dispatched_at": (now - timedelta(seconds=5)).isoformat(),
            "run_id": run_id,
        },
    )
    assert (
        manager.ledger.native.pending_reconciliation("serial").get("run_id") == run_id
    )
    session = CleaningSession(
        (now - timedelta(seconds=10)).isoformat(),
        (now - timedelta(seconds=1)).isoformat(),
        9,
        (room.name,),
        ((room.name, 9),),
        True,
        (room.name,),
    )
    reads = AsyncMock(side_effect=[(), (CleaningSessionRecord(b"new", session),)])
    robot.show("docked")
    confirmed = MagicMock()
    reconciliation = NativeReconciliation(
        "away", room.room_id, room.name, now - timedelta(seconds=5), run_id=run_id
    )
    with patch(
        "custom_components.matic_robot.managed_reconciliation.OEM_STOP_RECONCILIATION_POLL_SECONDS",
        0,
    ):
        await _async_reconcile_native_stop(
            hass,
            manager,
            "serial",
            "vacuum.test",
            room,
            reconciliation,
            frozenset(),
            robot.port(session_history=reads, confirm_room_completed=confirmed),
            None,
        )

    record = manager.history.snapshot("serial")["plan_history"]["away"]["rooms"][
        room.room_id
    ]
    assert record["last_result"] == "completed"
    assert record["last_duration_seconds"] == 9
    assert manager.history.snapshot("serial")["native_reconciliation_pending"] is False
    confirmed.assert_called_once_with(room.name)
    await hass.async_block_till_done()
    assert events[0].data.get("run_id") == run_id


async def test_reconciliation_abandons_a_room_seen_ending_in_place(hass) -> None:
    """Watching the robot stop disproves the completion its record claims."""
    robot = FakeRobot()
    manager = memory_manager(hass)
    room = CleaningRoom("room-study", "Study", "vacuum", "quick")
    dispatched_at = dt_util.utcnow() - timedelta(seconds=30)
    manager.repository.robot("serial")["pending_native_reconciliation"] = {
        "plan_id": "away",
        "room_id": room.room_id,
        "room": room.name,
        "dispatched_at": dispatched_at.isoformat(),
        "expires_at": (dt_util.utcnow() + timedelta(minutes=12)).isoformat(),
    }
    ended = dt_util.utcnow()
    record = CleaningSessionRecord(
        b"late",
        CleaningSession(
            (ended - timedelta(seconds=20)).isoformat(),
            ended.isoformat(),
            20,
            ("Study",),
            (("Study", 20),),
            True,
            completed_rooms=("Study",),
        ),
    )
    robot.show("idle", current_area="Study")
    confirmed: list[str] = []

    with (
        patch(
            "custom_components.matic_robot.managed_reconciliation.OEM_STOP_RECONCILIATION_SECONDS",
            0.05,
        ),
        patch(
            "custom_components.matic_robot.managed_reconciliation."
            "OEM_STOP_RECONCILIATION_POLL_SECONDS",
            0,
        ),
    ):
        await _async_reconcile_native_stop(
            hass,
            manager,
            "serial",
            "vacuum.matic",
            room,
            NativeReconciliation("away", room.room_id, room.name, dispatched_at),
            frozenset(),
            robot.port(
                session_history=AsyncMock(return_value=(record,)),
                confirm_room_completed=confirmed.append,
            ),
            None,
        )

    assert confirmed == []
    snapshot = manager.history.snapshot("serial")
    assert snapshot["last_completed_by_room"].get(room.room_id) is None


async def test_native_stop_reconciliation_handles_transport_and_timeout(hass) -> None:
    robot = FakeRobot()
    room = CleaningRoom("room-study", "Study", "vacuum", "quick")
    now = dt_util.utcnow()
    manager = CleaningPlanManager(hass)
    save = AsyncMock()
    manager.repository.store = SimpleNamespace(async_save=save)
    await manager.ledger.async_mark_started("serial", "away", room)
    await manager.ledger.async_mark_failed(
        "serial",
        "away",
        room,
        "The selected Matic robot reported an error",
        native_reconciliation={
            "plan_id": "away",
            "room_id": room.room_id,
            "room": room.name,
            "dispatched_at": (now - timedelta(seconds=5)).isoformat(),
        },
    )
    save.reset_mock()
    robot.show("cleaning")
    history = AsyncMock(side_effect=MaticError("synthetic offline"))
    reconciliation = NativeReconciliation(
        "away", room.room_id, room.name, now - timedelta(seconds=5)
    )
    with (
        patch(
            "custom_components.matic_robot.managed_reconciliation.monotonic",
            side_effect=[0, 0, 1],
        ),
        patch(
            "custom_components.matic_robot.managed_reconciliation.OEM_STOP_RECONCILIATION_SECONDS",
            1,
        ),
        patch(
            "custom_components.matic_robot.managed_reconciliation.OEM_STOP_RECONCILIATION_POLL_SECONDS",
            0,
        ),
    ):
        await _async_reconcile_native_stop(
            hass,
            manager,
            "serial",
            "vacuum.test",
            room,
            reconciliation,
            frozenset(),
            robot.port(session_history=history),
            None,
        )
    history.assert_awaited_once()
    assert manager.history.snapshot("serial")["native_reconciliation_pending"] is False
    save.assert_awaited_once()


async def test_native_stop_reconciliation_expires_without_history_baseline(
    hass,
) -> None:
    """Missing pre-dispatch history disables credit, not durable cleanup."""
    room = CleaningRoom("room-study", "Study", "vacuum", "quick")
    now = dt_util.utcnow()
    dispatched_at = now - timedelta(seconds=5)
    manager = CleaningPlanManager(hass)
    save = AsyncMock()
    manager.repository.store = SimpleNamespace(async_save=save)
    await manager.ledger.async_mark_failed(
        "serial",
        "away",
        room,
        "The selected Matic robot reported an error",
        native_reconciliation={
            "plan_id": "away",
            "room_id": room.room_id,
            "room": room.name,
            "dispatched_at": dispatched_at.isoformat(),
        },
    )
    save.reset_mock()
    history = AsyncMock()
    reconciliation = NativeReconciliation(
        "away", room.room_id, room.name, dispatched_at
    )

    with (
        patch(
            "custom_components.matic_robot.managed_reconciliation.OEM_STOP_RECONCILIATION_SECONDS",
            1,
        ),
        patch(
            "custom_components.matic_robot.managed_executor.asyncio.sleep", AsyncMock()
        ) as sleep,
    ):
        await _async_expire_native_reconciliation(
            manager, "serial", room, reconciliation
        )

    sleep.assert_awaited_once_with(1)
    history.assert_not_awaited()
    assert manager.history.snapshot("serial")["native_reconciliation_pending"] is False
    save.assert_awaited_once()


async def test_clear_native_reconciliation_requires_the_exact_marker(hass) -> None:
    """An old watcher cannot remove a newer durable reconciliation marker."""
    manager = CleaningPlanManager(hass)
    save = AsyncMock()
    manager.repository.store = SimpleNamespace(async_save=save)
    room = CleaningRoom("room-study", "Study", "vacuum", "quick")
    dispatched_at = dt_util.utcnow() - timedelta(seconds=5)
    await manager.ledger.async_mark_failed(
        "serial",
        "away",
        room,
        "The selected Matic robot reported an error",
        native_reconciliation={
            "plan_id": "away",
            "room_id": room.room_id,
            "room": room.name,
            "dispatched_at": dispatched_at.isoformat(),
        },
    )
    save.reset_mock()

    assert (
        await manager.ledger.native.async_clear_reconciliation(
            "serial", "away", room.room_id, dispatched_at - timedelta(seconds=1)
        )
        is False
    )
    assert manager.history.snapshot("serial")["native_reconciliation_pending"] is True
    save.assert_not_awaited()

    save.side_effect = OSError("disk unavailable")
    with pytest.raises(OSError, match="disk unavailable"):
        await manager.ledger.native.async_clear_reconciliation(
            "serial", "away", room.room_id, dispatched_at
        )
    assert manager.history.snapshot("serial")["native_reconciliation_pending"] is True
    save.side_effect = None

    assert (
        await manager.ledger.native.async_clear_reconciliation(
            "serial", "away", room.room_id, dispatched_at
        )
        is True
    )
    assert manager.history.snapshot("serial")["native_reconciliation_pending"] is False
    assert save.await_count == 2  # failed clear plus successful retry


async def test_native_reconciliation_schedule_and_stop_fence_guards(hass) -> None:
    robot = FakeRobot()
    room = CleaningRoom("room-study", "Study", "vacuum", "quick")
    now = dt_util.utcnow()
    reconciliation = NativeReconciliation(
        "away", room.room_id, room.name, now - timedelta(seconds=5)
    )
    manager = memory_manager(hass)
    created: list[str] = []

    def create_background_task(coro, name: str) -> asyncio.Task:
        created.append(name)
        return hass.async_create_task(asyncio.sleep(0, coro.close()))

    schedule_native_reconciliation(
        SimpleNamespace(async_create_background_task=create_background_task),
        manager,
        "serial",
        "vacuum.test",
        room,
        reconciliation,
        frozenset(),
        robot.port(session_history=AsyncMock()),
        None,
    )
    schedule_native_reconciliation(
        SimpleNamespace(async_create_background_task=create_background_task),
        manager,
        "serial",
        "vacuum.test",
        room,
        reconciliation,
        None,
        robot.port(session_history=AsyncMock()),
        None,
    )
    assert len(created) == 2

    hass.states.async_set("vacuum.test", "cleaning")
    manager_with_fence = memory_manager(hass)
    manager_with_fence.control.mark_stop_pending("serial")
    native_active = AsyncMock(return_value=False)
    fresh_state = AsyncMock(
        return_value=SimpleNamespace(
            returning=False,
            cleaning=False,
            paused=False,
            charging=False,
            charging_idle=True,
            error_codes=(),
        )
    )
    with pytest.raises(ServiceValidationError) as blocked:
        await ensure_stop_settled(
            hass,
            manager_with_fence,
            "serial",
            "vacuum.test",
            native_active,
            fresh_state,
        )
    assert blocked.value.translation_key == "robot_stop_pending"
    hass.states.async_set("vacuum.test", "docked")
    await ensure_stop_settled(
        hass,
        manager_with_fence,
        "serial",
        "vacuum.test",
        native_active,
        fresh_state,
    )
    assert manager_with_fence.control.stop_pending("serial") is False

    manager_with_fence.control.mark_stop_pending("serial")
    await ensure_stop_settled(
        hass,
        manager_with_fence,
        "serial",
        "vacuum.test",
        native_active,
        fresh_state,
    )
    assert manager_with_fence.control.stop_pending("serial") is False


async def test_native_reconciliation_schedule_registers_lifecycle_task() -> None:
    robot = FakeRobot()
    room = CleaningRoom("room-study", "Study", "vacuum", "quick")
    reconciliation = NativeReconciliation(
        "away", room.room_id, room.name, dt_util.utcnow() - timedelta(seconds=5)
    )
    registered = MagicMock()
    manager = SimpleNamespace(
        ledger=SimpleNamespace(
            native=SimpleNamespace(async_mark_completed=AsyncMock())
        ),
        control=SimpleNamespace(register_reconciliation_task=registered),
    )

    def create_background_task(coro, name: str):
        return asyncio.create_task(coro, name=name)

    with patch(
        "custom_components.matic_robot.managed_reconciliation._async_reconcile_native_stop",
        AsyncMock(),
    ):
        schedule_native_reconciliation(
            SimpleNamespace(async_create_background_task=create_background_task),
            manager,
            "serial",
            "vacuum.test",
            room,
            reconciliation,
            frozenset(),
            robot.port(session_history=AsyncMock()),
            None,
        )
        task = registered.call_args.args[1]
        await task

    registered.assert_called_once_with("serial", task)


def test_native_completion_match_rejects_old_or_invalid_records() -> None:
    room = CleaningRoom("room-study", "Study", "vacuum", "quick")
    now = dt_util.utcnow()
    dispatched_at = now - timedelta(seconds=5)
    old = CleaningSessionRecord(
        b"old",
        CleaningSession(
            (now - timedelta(seconds=10)).isoformat(),
            (now - timedelta(seconds=1)).isoformat(),
            1,
            (room.name,),
            ((room.name, 1),),
            True,
            (room.name,),
        ),
    )
    missing_dates = CleaningSessionRecord(
        b"missing",
        CleaningSession(None, None, None, (room.name,), (), True, (room.name,)),
    )
    future = CleaningSessionRecord(
        b"future",
        CleaningSession(
            (now + timedelta(seconds=1)).isoformat(),
            (now + timedelta(seconds=2)).isoformat(),
            1,
            (room.name,),
            ((room.name, 1),),
            True,
            (room.name,),
        ),
    )
    assert (
        _native_completion_match((old,), frozenset({b"old"}), room, dispatched_at)
        is None
    )
    assert (
        _native_completion_match((missing_dates,), frozenset(), room, dispatched_at)
        is None
    )
    assert _native_completion_match((future,), frozenset(), room, dispatched_at) is None


async def test_wait_returns_immediately_when_state_is_already_desired(hass) -> None:
    robot = FakeRobot()
    robot.show("cleaning")
    state = await _async_wait_for_robot_activity(
        robot.port(), {RobotActivity.CLEANING}, 10
    )
    assert state is RobotActivity.CLEANING


async def test_wait_ignores_an_unreachable_robot_and_fails_on_error(hass) -> None:
    robot = FakeRobot()
    robot.show("idle")
    waiting = asyncio.create_task(
        _async_wait_for_robot_activity(robot.port(), {RobotActivity.CLEANING}, 10)
    )
    await asyncio.sleep(0)
    robot.show("unavailable")
    await asyncio.sleep(0)
    assert not waiting.done()
    robot.show("error")
    with pytest.raises(ServiceValidationError, match="reported an error") as excinfo:
        await waiting
    assert excinfo.value.translation_key == "robot_error"


async def test_wait_returns_reached_state_while_cancel_stays_pending(hass) -> None:
    robot = FakeRobot()
    robot.show("cleaning")
    cancel = asyncio.Event()
    waiting = asyncio.create_task(
        _async_wait_for_robot_activity(robot.port(), {RobotActivity.DOCKED}, 10, cancel)
    )
    await asyncio.sleep(0)
    robot.show("docked")
    assert await waiting is RobotActivity.DOCKED
    assert not cancel.is_set()
