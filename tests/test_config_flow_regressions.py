"""Regression coverage for config-flow safety fallbacks."""

from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from homeassistant.data_entry_flow import FlowResultType

from custom_components.matic_robot.config_flow_common import CONF_IMPORT_CREDENTIAL
from tests.config_flow_support import ENTRY_DATA, _flow

pytestmark = pytest.mark.usefixtures("local_bluetooth_adapter")


async def test_advanced_import_aborts_if_pairing_route_expired(hass) -> None:
    flow = _flow(hass)

    result = await flow.async_step_advanced_options()

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "pairing_session_expired"


async def test_advanced_recovery_import_returns_to_local_recovery(hass) -> None:
    flow = _flow(hass)
    flow._advanced_import_route = ("recover_identity", "recover")
    flow._has_local_bluetooth_adapter = lambda: True
    show_recovery = MagicMock(
        return_value={"type": FlowResultType.FORM, "step_id": "recover_identity"}
    )
    flow._show_recovery_form = show_recovery

    result = await flow.async_step_advanced_options()

    assert result["step_id"] == "recover_identity"
    show_recovery.assert_called_once_with()


async def test_legacy_pairing_import_choice_returns_to_pairing_form(hass) -> None:
    flow = _flow(hass)
    flow._pairing_data = {"host": "192.0.2.1", "port": 16320}

    result = await flow.async_step_pair({CONF_IMPORT_CREDENTIAL: True})

    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "pair"
    assert flow._pairing_task is None


async def test_identity_recovery_retry_shows_recovery_form(hass, monkeypatch) -> None:
    flow = _flow(hass)
    flow.context = {"entry_id": "entry"}
    entry = SimpleNamespace(entry_id="entry", title="Synthetic robot", data=ENTRY_DATA)
    monkeypatch.setattr(flow, "_get_reconfigure_entry", lambda: entry)

    result = await flow.async_step_recover_identity_retry()

    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "recover_identity"


async def test_repeated_pairing_stage_does_not_wake_the_progress_form(hass) -> None:
    flow = _flow(hass)
    flow._async_set_pairing_stage("verifying")
    assert flow._pairing_update.is_set()
    flow._pairing_update.clear()

    flow._async_set_pairing_stage("verifying")
    assert not flow._pairing_update.is_set()
