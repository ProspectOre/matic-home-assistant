"""Pairing entry point behavior across local Bluetooth availability."""

import pytest
from homeassistant.data_entry_flow import FlowResultType

from tests import test_config_flow_import as pairing_tests
from tests.config_flow_support import set_local_adapter

pytestmark = pytest.mark.usefixtures("local_bluetooth_adapter")


@pytest.mark.parametrize("adapter", [False, True])
async def test_pair_form_offers_the_import_only_without_a_local_adapter(
    hass, monkeypatch, adapter
) -> None:
    """Without an adapter, import is behind Advanced options."""
    set_local_adapter(monkeypatch, adapter)
    pairing_tests._mock_robot(monkeypatch)
    flow = pairing_tests._flow(hass)
    flow._pairing_data = {"host": pairing_tests.HOST, "port": pairing_tests.PORT}

    form = await flow.async_step_pair()
    if adapter:
        assert form["type"] is FlowResultType.FORM
        assert form.get("data_schema") is None
        # The Bluetooth path is untouched: submitting the form starts the
        # live pairing progress.
        progress = await flow.async_step_pair({})
        assert progress["type"] is FlowResultType.SHOW_PROGRESS
        assert flow._pairing_task is not None
        await flow._pairing_task
        finished = await flow.async_step_finish()
        assert finished["type"] is FlowResultType.CREATE_ENTRY
        # This robot needs no credential, so no pairing method is recorded.
        assert pairing_tests.CONF_PAIRING_METHOD not in finished["data"]
        assert flow._pairing_task is None
    else:
        assert form["type"] is FlowResultType.MENU
        assert form["step_id"] == "pair"
        assert form["menu_options"] == ["advanced_options"]
        assert (
            "Bluetooth proxies cannot pair the robot"
            in form["description_placeholders"]["adapter_note"]
        )
        assert flow._pairing_task is None
