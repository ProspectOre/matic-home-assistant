"""Shared setup and recovery forms for local pairing and credential import."""

from __future__ import annotations

from abc import abstractmethod
from typing import Any

import probatio
from homeassistant import config_entries
from homeassistant.const import CONF_HOST, CONF_PORT
from homeassistant.data_entry_flow import section

from .bluetooth_pairing import async_has_local_bluetooth_adapter
from .config_flow_base import MaticFlowBase
from .config_flow_common import CONF_ROBOT_ADDRESS, RECOVERY_ADDRESS_ERRORS
from .const import BLUETOOTH_HELP_URL


class PairingForms(MaticFlowBase):
    """Offer the import route when Home Assistant has no local adapter."""

    def _show_pairing_form(
        self,
        step_id: str,
        errors: dict[str, str] | None = None,
    ) -> config_entries.ConfigFlowResult:
        """Show local pairing or offer import under Advanced options."""
        if self._import_available():
            mode = "reauth" if step_id == "reauth_confirm" else "setup"
            self._advanced_import_route = (step_id, mode)
            return self.async_show_menu(
                step_id=step_id,
                menu_options=["advanced_options"],
                description_placeholders={
                    "adapter_note": (
                        "This Home Assistant has no Bluetooth adapter it can use "
                        "directly. Bluetooth proxies cannot pair the robot. "
                    ),
                    "help_url": BLUETOOTH_HELP_URL,
                },
            )
        return self.async_show_form(
            step_id=step_id,
            errors=errors,
            data_schema=None,
            description_placeholders={
                "adapter_note": "",
                "help_url": BLUETOOTH_HELP_URL,
            },
        )

    def _import_available(self) -> bool:
        """Return whether this host must import a pairing made elsewhere."""
        return not self._has_local_bluetooth_adapter()

    async def async_step_advanced_options(
        self, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult:
        """Open credential import only after the user chooses Advanced."""
        del user_input
        if self._advanced_import_route is None:
            return self.async_abort(reason="pairing_session_expired")
        step_id, mode = self._advanced_import_route
        self._advanced_import_route = None
        return await self._async_choose_import(step_id, mode)

    async def _async_choose_import(
        self, step_id: str, mode: str
    ) -> config_entries.ConfigFlowResult:
        """Recheck availability before opening credential import."""
        if not self._import_available():
            if step_id == "recover_identity":
                return self._show_recovery_form()
            return self._show_pairing_form(step_id)
        self._import_mode = mode
        return await self.async_step_import_credential()

    def _has_local_bluetooth_adapter(self) -> bool:
        """Return whether Home Assistant can pair the robot locally."""
        return async_has_local_bluetooth_adapter(self.hass)

    def _show_recovery_form(
        self,
        errors: dict[str, str] | None = None,
        *,
        retry: bool = False,
    ) -> config_entries.ConfigFlowResult:
        """Show recovery pairing, with the robot address one click away."""
        entry = self._get_reconfigure_entry()
        host, port = self._recovery_address or (
            entry.data[CONF_HOST],
            entry.data[CONF_PORT],
        )
        address_suspect = (errors or {}).get("base") in RECOVERY_ADDRESS_ERRORS
        schema: dict[Any, Any] = {
            probatio.Required(CONF_ROBOT_ADDRESS): section(
                probatio.Schema(
                    {
                        probatio.Required(CONF_HOST, default=host): str,
                        probatio.Required(CONF_PORT, default=port): int,
                    }
                ),
                {"collapsed": not address_suspect},
            )
        }
        return self.async_show_form(
            step_id="recover_identity_retry" if retry else "recover_identity",
            data_schema=probatio.Schema(schema),
            errors=errors,
            description_placeholders={
                "name": entry.title,
                "help_url": BLUETOOTH_HELP_URL,
                "adapter_note": (
                    "This Home Assistant has no Bluetooth adapter it can use "
                    "directly. Bluetooth proxies cannot pair the robot. "
                    "After checking the robot address, choose Advanced options "
                    "to import a pairing made on another device. "
                    if self._import_available()
                    else ""
                ),
            },
        )

    @abstractmethod
    async def async_step_import_credential(
        self, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult: ...
