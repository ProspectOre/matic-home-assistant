"""Pairing entry point behavior across local Bluetooth availability."""

import pytest
from homeassistant.data_entry_flow import FlowResultType
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.matic_robot.const import DOMAIN
from tests import test_config_flow_import as pairing_tests

pytestmark = pytest.mark.usefixtures("local_bluetooth_adapter")


@pytest.mark.parametrize("adapter", [False, True])
async def test_pair_form_offers_the_import_only_without_a_local_adapter(
    hass, monkeypatch, adapter
) -> None:
    """Without an adapter, import is behind Advanced options."""
    pairing_tests._set_adapter(monkeypatch, adapter)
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
        assert form["step_id"] == "no_adapter"
        assert form["menu_options"] == ["advanced_options"]
        assert flow._pairing_task is None


async def test_the_no_adapter_page_shows_again_until_its_import_is_chosen(
    hass, monkeypatch
) -> None:
    """Asked for again it stays the same page; after its choice the flow is over."""
    pairing_tests._set_adapter(monkeypatch, False)
    flow = pairing_tests._flow(hass)

    for step in (flow.async_step_pair, flow.async_step_no_adapter):
        shown = await step()
        assert shown["step_id"] == "no_adapter"
        assert shown["menu_options"] == ["advanced_options"]

    assert (await flow.async_step_advanced_options())["step_id"] == "import_credential"
    ended = await flow.async_step_no_adapter()
    assert ended["reason"] == "pairing_session_expired"


@pytest.mark.parametrize("step_id", ["pair", "reauth_confirm", "recover_identity"])
async def test_reopening_the_no_adapter_page_finds_an_adapter_attached_since(
    hass, monkeypatch, step_id
) -> None:
    """The page says to attach one and open the dialog again, so that must work."""
    pairing_tests._set_adapter(monkeypatch, False)
    flow = pairing_tests._flow(hass)
    entry = MockConfigEntry(
        domain=DOMAIN, data={"host": pairing_tests.HOST, "port": pairing_tests.PORT}
    )
    monkeypatch.setattr(flow, "_get_reconfigure_entry", lambda: entry)
    assert flow._show_no_adapter(step_id, "setup")["step_id"] == "no_adapter"

    pairing_tests._set_adapter(monkeypatch, True)
    form = await flow.async_step_no_adapter()

    assert (form["type"], form["step_id"]) == (FlowResultType.FORM, step_id)
    assert flow._advanced_import_route is None
