"""The command-recovery read uses private and current robot evidence."""

import json
from http import HTTPStatus
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from homeassistant.exceptions import Unauthorized

from custom_components.matic_robot.client import MaticError, RobotActivity
from custom_components.matic_robot.client.operational_state import (
    decode_operational_state,
)
from custom_components.matic_robot.client.proto.hermes_pb2 import KabukiOutputWire
from custom_components.matic_robot.motion_status_view import MaticMotionStatusView
from tests.test_slam_scene import _entry, _hass, _request, _runtime


def _endpoint(activity=RobotActivity.DOCKED, active=False, codes=()):
    runtime = _runtime()
    control = runtime.cleaning_plans.control
    control.command_lock = MagicMock(
        return_value=SimpleNamespace(locked=MagicMock(return_value=False))
    )
    control.motion_generation = MagicMock(return_value=0)
    control.stop_request_generation = MagicMock(return_value=0)
    runtime.session.error = SimpleNamespace(value=None)
    runtime.client.async_get_state = AsyncMock(
        return_value=SimpleNamespace(
            activity=activity,
            state_codes=codes,
            native_session_activity=lambda: active,
            docked_with_known_alert=False,
        )
    )
    hass = _hass(_entry(runtime))
    return runtime, hass, MaticMotionStatusView()


async def test_motion_status_requires_admin_and_loaded_entry():
    runtime, hass, view = _endpoint()
    with pytest.raises(Unauthorized):
        await view.get(_request(hass, admin=False), "entry")
    response = await view.get(_request(_hass(None)), "entry")
    assert response.status == HTTPStatus.NOT_FOUND
    assert "no-store" in response.headers["Cache-Control"]
    runtime.client.async_get_state.assert_not_awaited()


@pytest.mark.parametrize(
    ("activity", "active", "codes", "quiet"),
    [
        (RobotActivity.DOCKED, False, (), True),
        (RobotActivity.CHARGING, True, (), False),
        (RobotActivity.READY, None, (212,), False),
        (RobotActivity.RETURNING, False, (), False),
        # Parked after a visit, as the robot reports it; driving there; and a
        # clean paused where it stands.
        (RobotActivity.READY, None, (109, 212), True),
        (RobotActivity.RETURNING, None, (104, 109), False),
        (RobotActivity.PAUSED, True, (109, 200, 119), False),
    ],
)
async def test_only_fresh_idle_robot_with_no_native_task_is_quiet(
    activity, active, codes, quiet
):
    runtime, hass, view = _endpoint(activity, active, codes)
    response = await view.get(_request(hass), "entry")
    working = "paused" if activity is RobotActivity.PAUSED else None
    assert json.loads(response.body) == {
        "quiet": quiet,
        "answered": True,
        "working": working,
    }
    assert "no-store" in response.headers["Cache-Control"]
    runtime.client.async_get_state.assert_awaited_once_with()


@pytest.mark.parametrize(
    ("states", "errors", "quiet"),
    [
        # A missing or full bag, or no mopping water, on a robot at its dock.
        *(((dock,), (code,), True) for dock in (106, 107) for code in (205, 206, 220)),
        ((106,), (205, 220), True),
        # The same alert beside a clean it still holds, a trip home, or off the dock.
        *(((107, 119), (code,), False) for code in (205, 206, 220)),
        ((107, 200), (206,), False),
        ((107, 104), (206,), False),
        ((212,), (206,), False),
        # A code without a known meaning can hide a task.
        ((107,), (304,), False),
        ((107,), (206, 304), False),
    ],
)
async def test_a_docked_robot_that_only_needs_care_is_at_rest(states, errors, quiet):
    runtime, hass, view = _endpoint()
    payload = KabukiOutputWire(states=states, errors=errors).SerializeToString()
    runtime.client.async_get_state.return_value = decode_operational_state(payload)
    response = await view.get(_request(hass), "entry")
    assert json.loads(response.body)["quiet"] is quiet


@pytest.mark.parametrize("activity", [RobotActivity.CLEANING, RobotActivity.PAUSED])
@pytest.mark.parametrize("run", [False, True])
async def test_a_robot_at_work_says_so_with_or_without_a_run_of_its_own(activity, run):
    runtime, hass, view = _endpoint(activity, True)
    if run:
        runtime.cleaning_plans.control.lock.return_value.locked.return_value = True
        runtime.cleaning_plans.history.running_run.return_value = object()
    response = await view.get(_request(hass), "entry")
    assert json.loads(response.body) == {
        "quiet": False,
        "answered": True,
        "working": activity.value,
    }


@pytest.mark.parametrize(
    "block", ["offline", "locked", "dispatching", "stop", "running", "reconcile"]
)
async def test_status_read_does_not_admit_locally_busy_robot(block):
    runtime, hass, view = _endpoint()
    plans = runtime.cleaning_plans
    match block:
        case "offline":
            runtime.session.error.value = MaticError("offline")
        case "locked":
            plans.control.lock.return_value.locked.return_value = True
        case "dispatching":
            plans.control.command_lock.return_value.locked.return_value = True
        case "stop":
            plans.control.stop_pending.return_value = True
        case "running":
            plans.history.running_run.return_value = object()
        case "reconcile":
            plans.ledger.pending_native_reconciliation.return_value = object()
    response = await view.get(_request(hass), "entry")
    assert json.loads(response.body) == {
        "quiet": False,
        "answered": block != "offline",
        "working": None,
    }
    # A command on its way would make the answer stale before it is read.
    if block in ("offline", "dispatching", "stop"):
        runtime.client.async_get_state.assert_not_awaited()


@pytest.mark.parametrize("failure", [MaticError("read failed"), TimeoutError()])
async def test_failed_fresh_read_never_substitutes_a_dock_report(failure):
    runtime, hass, view = _endpoint()
    runtime.client.async_get_state.side_effect = failure
    response = await view.get(_request(hass), "entry")
    assert json.loads(response.body) == {
        "quiet": False,
        "answered": False,
        "working": None,
    }


@pytest.mark.parametrize("activity", [RobotActivity.DOCKED, RobotActivity.CLEANING])
@pytest.mark.parametrize(
    "change",
    ["unload", "new_stop", "dispatching", "motion_generation", "stop_generation"],
)
async def test_status_result_is_discarded_if_ownership_or_stop_changes(
    change, activity
):
    runtime, hass, view = _endpoint(activity)
    read = runtime.client.async_get_state

    async def changed():
        if change == "unload":
            hass.config_entries.async_get_entry.return_value = None
        else:
            control = runtime.cleaning_plans.control
            match change:
                case "new_stop":
                    control.stop_pending.return_value = True
                case "dispatching":
                    control.command_lock.return_value.locked.return_value = True
                case "motion_generation":
                    control.motion_generation.return_value = 1
                case "stop_generation":
                    control.stop_request_generation.return_value = 1
        return read.return_value

    read.side_effect = changed
    response = await view.get(_request(hass), "entry")
    assert json.loads(response.body) == {
        "quiet": False,
        "answered": True,
        "working": None,
    }
