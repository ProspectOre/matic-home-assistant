from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock, MagicMock

import pytest
from homeassistant.data_entry_flow import FlowResultType

from custom_components.matic_robot import config_flow as flow_module
from custom_components.matic_robot.config_flow import (
    MaticRobotConfigFlow,
)
from tests.config_flow_support import _discovery_info

pytestmark = pytest.mark.usefixtures("local_bluetooth_adapter")


async def test_automatic_pairing_retries_until_the_window_opens(monkeypatch) -> None:
    flow = MaticRobotConfigFlow()
    flow._pairing_data = {"host": "robot.invalid", "port": 16320}
    expected = {"type": FlowResultType.CREATE_ENTRY, "title": "Matic", "data": {}}
    create = AsyncMock(
        side_effect=[
            {
                "type": FlowResultType.FORM,
                "step_id": "pair",
                "errors": {"base": "robot_not_found"},
            },
            expected,
        ]
    )
    monkeypatch.setattr(flow, "_async_create_or_error", create)
    monkeypatch.setattr(
        "custom_components.matic_robot.config_flow.asyncio.sleep", AsyncMock()
    )

    await flow._async_wait_for_pairing()

    assert flow._pairing_result == expected
    assert create.await_count == 2


async def test_pairing_form_progress_completion_and_finish(hass, monkeypatch) -> None:
    flow = MaticRobotConfigFlow()
    flow.hass = hass
    flow.context = {}
    flow._pairing_data = {"host": "robot.invalid", "port": 16320}
    expected = {"type": FlowResultType.CREATE_ENTRY, "title": "Matic", "data": {}}
    release = asyncio.Event()

    async def finish_pairing():
        await release.wait()
        flow._pairing_result = expected

    monkeypatch.setattr(flow, "_async_wait_for_pairing", finish_pairing)

    assert (await flow.async_step_pair())["step_id"] == "pair"
    progress = await flow.async_step_pair({})
    assert progress["type"] is FlowResultType.SHOW_PROGRESS
    release.set()
    assert flow._pairing_task is not None
    await flow._pairing_task
    assert flow._pairing_checkpoint_task is not None
    await flow._pairing_checkpoint_task
    assert (await flow.async_step_pair({}))["type"] is FlowResultType.SHOW_PROGRESS_DONE
    assert await flow.async_step_finish() == expected
    assert flow._pairing_task is None


async def test_pairing_requires_confirmation_before_starting(hass) -> None:
    flow = MaticRobotConfigFlow()
    flow.hass = hass
    flow.context = {}
    flow._pairing_data = {"host": "robot.invalid", "port": 16320}

    flow._async_wait_for_pairing = AsyncMock()

    form = await flow.async_step_pair()

    assert form["data_schema"] is None
    assert flow._pairing_task is None
    # Submitting the empty form is the confirmation that Pairing mode is on.
    progress = await flow.async_step_pair({})
    assert progress["type"] is FlowResultType.SHOW_PROGRESS
    assert progress["progress_action"] == "wait_for_pairing"
    assert flow._pairing_task is not None
    await flow._pairing_task


async def test_pairing_pauses_for_the_code_shown_on_matic(hass, monkeypatch) -> None:
    flow = MaticRobotConfigFlow()
    flow.hass = hass
    flow.context = {}
    flow._pairing_data = {"host": "robot.invalid", "port": 16320}
    expected = {"type": FlowResultType.CREATE_ENTRY, "title": "Matic", "data": {}}
    received_passkey = None

    async def finish_pairing():
        nonlocal received_passkey
        flow._async_begin_pairing_attempt()
        assert flow._passkey_exchange is not None
        received_passkey = await flow._passkey_exchange.async_request_passkey()
        flow._pairing_result = expected

    monkeypatch.setattr(flow, "_async_wait_for_pairing", finish_pairing)

    assert (await flow.async_step_pair())["step_id"] == "pair"
    assert (await flow.async_step_pair({}))["type"] is FlowResultType.SHOW_PROGRESS
    assert flow._pairing_checkpoint_task is not None
    await flow._pairing_checkpoint_task

    checkpoint = await flow.async_step_pair({})
    assert checkpoint["type"] is FlowResultType.SHOW_PROGRESS_DONE
    assert checkpoint["step_id"] == "pairing_code"

    form = await flow.async_step_pairing_code()
    assert form["type"] is FlowResultType.FORM
    assert form["step_id"] == "pairing_code"
    invalid = await flow.async_step_pairing_code({"passkey": "12345"})
    assert invalid["errors"] == {"passkey": "invalid_passkey"}

    verifying = await flow.async_step_pairing_code({"passkey": "012345"})
    assert verifying["type"] is FlowResultType.SHOW_PROGRESS
    assert verifying["progress_action"] == "verifying"
    assert flow._pairing_task is not None
    await flow._pairing_task
    assert flow._pairing_checkpoint_task is not None
    await flow._pairing_checkpoint_task
    done = await flow.async_step_pairing_code()
    assert done["type"] is FlowResultType.SHOW_PROGRESS_DONE
    assert done["step_id"] == "finish"

    result = await flow.async_step_finish()

    assert result == expected
    assert received_passkey == 12345
    assert flow._pairing_task is None


async def test_pairing_code_without_a_live_session_aborts(hass) -> None:
    flow = MaticRobotConfigFlow()
    flow.hass = hass
    flow.context = {}

    result = await flow.async_step_pairing_code()

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "pairing_session_expired"


async def test_pairing_code_resubmission_waits_for_the_live_bond(hass) -> None:
    flow = MaticRobotConfigFlow()
    flow.hass = hass
    flow.context = {}
    expected = {"type": FlowResultType.CREATE_ENTRY, "title": "Matic", "data": {}}
    flow._passkey_exchange = flow_module.BluetoothPasskeyExchange()
    flow._passkey_exchange.submit(123456)
    release = asyncio.Event()

    async def finish_pairing():
        await release.wait()
        flow._pairing_result = expected

    flow._pairing_task = hass.async_create_task(finish_pairing())
    release.set()

    progress = await flow.async_step_pairing_code({"passkey": "654321"})
    assert progress["type"] is FlowResultType.SHOW_PROGRESS
    assert progress["progress_task"] is flow._pairing_task
    await flow._pairing_task
    done = await flow.async_step_pairing_code()
    assert done["type"] is FlowResultType.SHOW_PROGRESS_DONE

    result = await flow.async_step_finish()

    assert result == expected
    assert flow._pairing_task is None


async def test_pairing_code_skips_entry_when_pairing_already_finished(hass) -> None:
    flow = MaticRobotConfigFlow()
    flow.hass = hass
    flow.context = {}
    flow._passkey_exchange = flow_module.BluetoothPasskeyExchange()
    expired = {
        "type": FlowResultType.FORM,
        "step_id": "pair",
        "errors": {"base": "pairing_code_expired"},
    }
    flow._pairing_result = expired

    async def already_finished():
        return None

    task = hass.async_create_task(already_finished())
    await task
    flow._pairing_task = task

    result = await flow.async_step_pairing_code()

    assert result == expired
    assert flow._pairing_task is None


@pytest.mark.parametrize(
    ("error", "result_type"),
    [
        ("bluetooth_unavailable", FlowResultType.FORM),
        ("invalid_certificate", FlowResultType.ABORT),
        ("invalid_credential", FlowResultType.ABORT),
    ],
)
async def test_pairing_wait_refreshes_discovery_and_stops_on_terminal_error(
    monkeypatch, error, result_type
) -> None:
    flow = MaticRobotConfigFlow()
    flow._pairing_data = {"host": "stale.invalid", "port": 16320}
    flow._discovery_info = _discovery_info()
    refresh = AsyncMock(return_value="192.0.2.4")
    terminal = {
        "type": FlowResultType.FORM,
        "step_id": "pair",
        "errors": {"base": error},
    }
    monkeypatch.setattr(
        "custom_components.matic_robot.config_flow_pairing.async_select_discovery_host",
        refresh,
    )
    monkeypatch.setattr(
        flow, "_async_create_or_error", AsyncMock(return_value=terminal)
    )

    await flow._async_wait_for_pairing()
    assert flow._pairing_result is not None
    # Bluetooth faults stay on the form; certificate and credential faults end
    # setup with one sentence.
    assert flow._pairing_result["type"] is result_type
    if result_type is FlowResultType.FORM:
        assert flow._pairing_result["errors"] == {"base": error}
    else:
        assert flow._pairing_result["reason"] == error
    assert flow._pairing_data["host"] == "192.0.2.4"


async def test_pairing_wait_timeout_returns_actionable_abort(monkeypatch) -> None:
    flow = MaticRobotConfigFlow()
    flow._pairing_data = {"host": "robot.invalid", "port": 16320}
    monkeypatch.setattr(
        "custom_components.matic_robot.config_flow_pairing.PAIRING_ATTEMPTS", 0
    )

    await flow._async_wait_for_pairing()

    assert flow._pairing_result is not None
    assert flow._pairing_result["type"] is FlowResultType.FORM
    assert flow._pairing_result["errors"] == {"base": "pairing_timeout"}


async def test_pairing_timeout_logs_sanitized_bluetooth_detail(
    monkeypatch, caplog
) -> None:
    flow = MaticRobotConfigFlow()
    flow._pairing_data = {"host": "robot.invalid", "port": 16320}
    flow._pairing_diagnostic = (
        "Matic Bluetooth credential request failed: Bluetooth connection and "
        "pairing failed (BleakConnectionError)"
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.config_flow_pairing.PAIRING_ATTEMPTS", 0
    )

    await flow._async_wait_for_pairing()

    assert "Bluetooth connection and pairing failed" in caplog.text
    assert "robot.invalid" not in caplog.text


async def test_unreachable_robot_is_reported_after_three_tries(monkeypatch) -> None:
    flow = MaticRobotConfigFlow()
    flow._pairing_data = {"host": "robot.invalid", "port": 16320}
    flow.async_update_progress = MagicMock()
    monkeypatch.setattr(flow_module.asyncio, "sleep", AsyncMock())
    create = AsyncMock(
        return_value={
            "type": FlowResultType.FORM,
            "step_id": "pair",
            "errors": {"base": "cannot_connect"},
        }
    )
    monkeypatch.setattr(flow, "_async_create_or_error", create)

    await flow._async_wait_for_pairing()

    assert create.await_count == 3
    assert flow._pairing_result is not None
    assert flow._pairing_result["step_id"] == "pair"
    assert flow._pairing_result["errors"] == {"base": "cannot_connect"}
    # The bar is indeterminate: the 5-minute limit is in the progress text.
    flow.async_update_progress.assert_not_called()


async def test_pairing_wait_deadline_returns_actionable_abort(monkeypatch) -> None:
    flow = MaticRobotConfigFlow()
    flow._pairing_data = {"host": "robot.invalid", "port": 16320}
    never = asyncio.Event()

    async def wait_forever(*_args):
        await never.wait()

    monkeypatch.setattr(
        "custom_components.matic_robot.config_flow_pairing.PAIRING_TIMEOUT_SECONDS",
        0.001,
    )
    monkeypatch.setattr(flow, "_async_create_or_error", wait_forever)

    await flow._async_wait_for_pairing()

    assert flow._pairing_result is not None
    assert flow._pairing_result["type"] is FlowResultType.FORM
    assert flow._pairing_result["errors"] == {"base": "pairing_timeout"}


async def test_removing_flow_cancels_pairing_tasks_and_passkey() -> None:
    flow = MaticRobotConfigFlow()
    wait = asyncio.Event()

    async def wait_forever():
        await wait.wait()

    flow._pairing_task = asyncio.create_task(wait_forever())
    flow._pairing_checkpoint_task = asyncio.create_task(wait_forever())
    flow._passkey_exchange = flow_module.BluetoothPasskeyExchange()
    pairing_task = flow._pairing_task
    checkpoint_task = flow._pairing_checkpoint_task
    passkey_exchange = flow._passkey_exchange

    flow.async_remove()
    await asyncio.gather(pairing_task, checkpoint_task, return_exceptions=True)

    assert pairing_task.cancelled()
    assert checkpoint_task.cancelled()
    assert passkey_exchange._passkey.cancelled()


async def test_pairing_code_shows_progress_while_a_new_code_is_prepared(hass) -> None:
    flow = MaticRobotConfigFlow()
    flow.hass = hass
    flow.context = {}
    flow._passkey_exchange = flow_module.BluetoothPasskeyExchange()
    request = asyncio.create_task(flow._passkey_exchange.async_request_passkey())
    await flow._passkey_exchange._requested.wait()
    flow._passkey_exchange.cancel()
    await asyncio.gather(request, return_exceptions=True)
    never = asyncio.Event()

    async def still_running():
        await never.wait()

    flow._pairing_task = hass.async_create_task(still_running())

    result = await flow.async_step_pairing_code()

    assert result["type"] is FlowResultType.SHOW_PROGRESS
    for task in (flow._pairing_checkpoint_task, flow._pairing_task):
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
