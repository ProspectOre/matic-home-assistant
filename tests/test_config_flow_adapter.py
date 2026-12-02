"""Config-flow adapter fallback behavior."""

from __future__ import annotations

from types import SimpleNamespace

from homeassistant.data_entry_flow import FlowResultType

from tests.config_flow_support import ENTRY_DATA, _flow, set_local_adapter


async def test_pairing_checks_for_a_local_adapter_before_starting(
    hass, monkeypatch
) -> None:
    flow = _flow(hass)
    flow._pairing_data = {"host": "192.0.2.1", "port": 16320}
    flow._get_reauth_entry = lambda: SimpleNamespace(entry_id="entry", data=ENTRY_DATA)
    set_local_adapter(monkeypatch, False)

    for step in (flow.async_step_pair, flow.async_step_reauth_confirm):
        result = await step({})

        assert result["type"] is FlowResultType.MENU
        assert result["menu_options"] == ["advanced_options"]
        assert "help_url" in result["description_placeholders"]
        assert flow._pairing_task is None
        imported = await flow.async_step_advanced_options()
        assert imported["type"] is FlowResultType.FORM
        assert imported["step_id"] == "import_credential"
