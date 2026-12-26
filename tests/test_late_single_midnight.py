"""Single-room native reconciliation across local midnight."""

from datetime import datetime, timedelta
from unittest.mock import AsyncMock, patch

import pytest
from homeassistant.util import dt as dt_util

from custom_components.matic_robot.client import native_session_hash
from custom_components.matic_robot.client.models import (
    CleaningSession,
    CleaningSessionRecord,
    FloorPlan,
    Room,
)
from custom_components.matic_robot.managed_reconciliation import (
    _async_reconcile_native_stop,
)
from custom_components.matic_robot.managed_run import NativeReconciliation
from custom_components.matic_robot.native_history import (
    reconcile_pending_native_history,
)
from custom_components.matic_robot.plan_model import CleaningRoom, plan_floor_token
from tests.client.test_coverage_receipts import history_key
from tests.plans.fakes import memory_manager
from tests.session_fakes import FakeRobot

ROOM = CleaningRoom("room-kitchen", "Kitchen", "vacuum", "standard")
FLOOR = FloorPlan(
    1,
    "partition",
    b"partition",
    (
        Room(
            ROOM.room_id,
            ROOM.name,
            "protocol-kitchen",
            b"kitchen",
            ((0, 0), (1, 0), (1, 1), (0, 1)),
        ),
    ),
)


def _evidence():
    # Use the previous local midnight so both timestamps are in the past.
    midnight = dt_util.as_local(dt_util.utcnow()).replace(
        hour=0, minute=0, second=0, microsecond=0
    ) - timedelta(days=1)
    start = midnight - timedelta(minutes=2)
    end = midnight + timedelta(minutes=2)
    record = CleaningSessionRecord(
        history_key(),
        CleaningSession(
            start.isoformat(),
            end.isoformat(),
            240,
            (ROOM.name,),
            ((ROOM.name, 240),),
            True,
            (ROOM.name,),
        ),
    )
    return start, end, midnight - timedelta(seconds=30), record


def _marker(start, record, *, bound):
    return {
        "plan_id": "away",
        "room_id": ROOM.room_id,
        "room": ROOM.name,
        "dispatched_at": start.isoformat(),
        "expires_at": (dt_util.utcnow() + timedelta(minutes=5)).isoformat(),
        "cleaning_mode": ROOM.cleaning_mode,
        "coverage_setting": ROOM.coverage_setting,
        "run_id": "run",
        **(
            {
                "session_hash": native_session_hash(record.key),
                "floor_token": plan_floor_token(FLOOR),
            }
            if bound
            else {}
        ),
    }


def _assert_receipt(robot, end, observed, *, run_id):
    receipt = robot["daily_room_completions"][ROOM.room_id]
    if observed is not None and run_id == "run":
        assert not receipt.get("unknown_time_holds")
        assert not receipt.get("unknown_time_until")
        assert (
            datetime.fromisoformat(
                robot["rotations"]["away"]["rooms"][ROOM.room_id]["last_completed"]
            )
            == observed
        )
    else:
        assert receipt.get("unknown_time_holds") or receipt.get("unknown_time_until")
        assert (
            datetime.fromisoformat(
                robot["rotations"]["away"]["rooms"][ROOM.room_id]["last_completed"]
            )
            == end
        )


@pytest.mark.parametrize("observed_run", [None, "run", "other"])
async def test_late_single_watcher_keeps_overnight_finish_uncertain(hass, observed_run):
    start, end, observed, record = _evidence()
    manager = memory_manager(hass)
    robot = manager.repository.robot("serial")
    marker = _marker(start, record, bound=True)
    robot["pending_native_reconciliation"] = marker
    if observed_run is not None:
        robot["last_run"] = {
            "run_id": observed_run,
            "plan_id": "away",
            "cleaned_rooms": {ROOM.room_id: observed.isoformat()},
        }
    reconciliation = NativeReconciliation(
        "away",
        ROOM.room_id,
        ROOM.name,
        start,
        ROOM.cleaning_mode,
        "run",
        ROOM.coverage_setting,
        native_session_hash(record.key),
        plan_floor_token(FLOOR),
    )
    hass.states.async_set("sensor.synthetic", "docked")
    port = FakeRobot().port(session_history=AsyncMock(return_value=(record,)))
    with (
        patch(
            "custom_components.matic_robot.managed_reconciliation.current_entity_floor_plan",
            return_value=FLOOR,
        ),
        patch(
            "custom_components.matic_robot.managed_reconciliation.current_room_cadence_identity",
            return_value=None,
        ),
    ):
        await _async_reconcile_native_stop(
            hass,
            manager,
            "serial",
            "sensor.synthetic",
            ROOM,
            reconciliation,
            frozenset(),
            port,
            None,
        )
    robot = manager.repository.robot("serial")
    assert "pending_native_reconciliation" not in robot
    _assert_receipt(robot, end, observed if observed_run else None, run_id=observed_run)


@pytest.mark.parametrize("observed_run", [None, "run", "other"])
def test_legacy_single_history_keeps_overnight_finish_uncertain(observed_run):
    start, end, observed, record = _evidence()
    robot = {
        "rotations": {},
        "rooms": {},
        "pending_native_reconciliation": _marker(start, record, bound=False),
    }
    if observed_run is not None:
        robot["last_run"] = {
            "run_id": observed_run,
            "plan_id": "away",
            "cleaned_rooms": {ROOM.room_id: observed.isoformat()},
        }
    assert reconcile_pending_native_history(robot, FLOOR, [record])
    assert "pending_native_reconciliation" not in robot
    _assert_receipt(robot, end, observed if observed_run else None, run_id=observed_run)


def test_timestamp_only_caller_without_a_valid_time_uses_reconciliation_time(freezer):
    from custom_components.matic_robot.native_history import reconciled_finish

    marker = {"session_hash": "a" * 64}
    assert reconciled_finish({}, marker, None, "unknown") == (
        dt_util.utcnow().isoformat(),
        marker["session_hash"],
    )
