"""Config flow for the Matic Robot integration."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Mapping
from typing import Any

import probatio
from homeassistant import config_entries
from homeassistant.const import CONF_HOST, CONF_PORT
from homeassistant.core import callback
from homeassistant.helpers import selector
from homeassistant.helpers.service_info.zeroconf import ZeroconfServiceInfo

from .bluetooth_pairing import (
    BluetoothPasskeyExchange,
    async_has_local_bluetooth_adapter,
)
from .client import (
    CannotConnectError,
    InvalidRobotCertificateError,
    async_fetch_peer_certificate,
    new_hermes_user_id,
    validate_certificate,
)
from .config_flow_discovery import (
    async_discover_robots,
    async_select_discovery_host,
    discovery_certificate_identity,
    fallback_robot_name,
    robot_label,
)
from .config_flow_pairing import PairingSteps
from .config_flow_pairing_import import PairingImportFlow
from .config_flow_recovery import RecoverySteps
from .const import (
    CONF_HOSTNAME,
    DEFAULT_PORT,
    DOMAIN,
)
from .options_flow import MaticRobotOptionsFlow

_LOGGER = logging.getLogger(__name__)


class MaticRobotConfigFlow(
    PairingImportFlow,
    RecoverySteps,
    PairingSteps,
    config_entries.ConfigFlow,
    domain=DOMAIN,
):
    """Configure a certificate-pinned local Matic robot."""

    VERSION = 1

    def _has_local_bluetooth_adapter(self) -> bool:
        """Expose the adapter capability through the flow's owning module."""
        return async_has_local_bluetooth_adapter(self.hass)

    MINOR_VERSION = 5

    # Home Assistant resolves these entry points by name at runtime. Keep the
    # dispatch table explicit after the behavior is split across mixins.
    async_step_pair = PairingSteps.async_step_pair
    async_step_pairing_code = PairingSteps.async_step_pairing_code
    async_step_reset_bond = PairingSteps.async_step_reset_bond
    async_step_advanced_options = PairingImportFlow.async_step_advanced_options
    async_step_reauth = RecoverySteps.async_step_reauth
    async_step_reconfigure = RecoverySteps.async_step_reconfigure
    async_step_recover_identity_retry = RecoverySteps.async_step_recover_identity_retry
    async_step_replace_local_access = RecoverySteps.async_step_replace_local_access
    async_step_update_address = RecoverySteps.async_step_update_address

    @staticmethod
    def async_get_options_flow(
        config_entry: config_entries.ConfigEntry,
    ) -> config_entries.OptionsFlow:
        """Return native integration settings and maintenance actions."""
        del config_entry
        return MaticRobotOptionsFlow()

    def __init__(self) -> None:
        self._discovered: dict[str, Any] = {}
        self._discovered_serial: str | None = None
        self._discovery_info: ZeroconfServiceInfo | None = None
        self._manual_discoveries: dict[str, ZeroconfServiceInfo] = {}
        self._discovery_task: asyncio.Task[list[ZeroconfServiceInfo]] | None = None
        self._discovery_ui_progress = False
        self._recovery_address: tuple[str, int] | None = None
        self._pairing_data: dict[str, Any] | None = None
        self._pairing_user_id = new_hermes_user_id()
        self._reset_bond_paths: set[str] = set()
        self._reset_bond_path: str | None = None
        self._bond_recovery_candidates: dict[str, str] = {}
        self._pairing_task: asyncio.Task[None] | None = None
        self._pairing_runner_name: str | None = None
        self._pairing_checkpoint_task: asyncio.Task[None] | None = None
        self._import_task: asyncio.Task[config_entries.ConfigFlowResult] | None = None
        self._import_flow_removed = asyncio.Event()
        self._flow_removed = False
        self._passkey_exchange: BluetoothPasskeyExchange | None = None
        self._pairing_result: config_entries.ConfigFlowResult | None = None
        self._pairing_diagnostic: str | None = None
        self._pairing_update = asyncio.Event()
        self._pairing_stage = "wait_for_pairing"
        self._pairing_retry_note: str | None = None
        self._pairing_ui_progress = False
        # Which flow the import step finishes: "setup", "reauth" or "recover".
        self._import_mode: str | None = None
        self._advanced_import_route: tuple[str, str] | None = None

    @callback
    def _abort_if_configured_with_updates(self, updates: dict[str, Any]) -> None:
        """Let the loaded entry's listener reload after discovery updates."""
        entry = (
            self.hass.config_entries.async_entry_for_domain_unique_id(
                DOMAIN, self.unique_id
            )
            if self.unique_id is not None
            else None
        )
        if entry is not None and entry.update_listeners:
            self._abort_if_unique_id_configured(updates=updates, reload_on_update=False)
        else:
            self._abort_if_unique_id_configured(updates=updates)

    @callback
    def _update_reload_and_abort(
        self,
        entry: config_entries.ConfigEntry,
        *,
        data_updates: Mapping[str, Any],
        reason: str,
    ) -> config_entries.ConfigFlowResult:
        """Update connection data and schedule exactly one entry reload."""
        if not entry.update_listeners:
            return self.async_update_reload_and_abort(
                entry, data_updates=data_updates, reason=reason
            )
        changed = self.hass.config_entries.async_update_entry(
            entry, data={**entry.data, **data_updates}
        )
        if not changed:
            # Reauthentication must also retry an unchanged credential.
            self.hass.config_entries.async_schedule_reload(entry.entry_id)
        return self.async_abort(reason=reason)

    @callback
    def async_remove(self) -> None:
        """Cancel pending flow-owned work when Home Assistant removes it."""
        self._flow_removed = True
        self._import_flow_removed.set()
        super().async_remove()
        for task in (
            self._pairing_checkpoint_task,
            self._pairing_task,
            self._import_task,
        ):
            if task is not None and not task.done():
                task.cancel()
        self._import_task = None
        if self._passkey_exchange is not None:
            self._passkey_exchange.cancel()
        self._bond_recovery_candidates.clear()
        self._reset_bond_path = None
        self._reset_bond_paths.clear()

    async def async_step_zeroconf(
        self, discovery_info: ZeroconfServiceInfo
    ) -> config_entries.ConfigFlowResult:
        """Handle Matic robot zeroconf discovery."""
        self._discovery_info = discovery_info
        hostname, self._discovered_serial = discovery_certificate_identity(
            discovery_info
        )
        host = await async_select_discovery_host(discovery_info)
        self._discovered = {
            CONF_HOST: host,
            CONF_PORT: discovery_info.port,
            CONF_HOSTNAME: hostname,
        }
        self.context["title_placeholders"] = {"name": robot_label(discovery_info)}
        if self._discovered_serial:
            await self.async_set_unique_id(self._discovered_serial)
            self._abort_if_configured_with_updates(
                {CONF_HOST: host, CONF_PORT: discovery_info.port}
            )
        self._pairing_data = dict(self._discovered)
        return self._show_pairing_form("pair")

    async def async_step_user(
        self, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult:
        """Discover robots on the network while the dialog shows progress."""
        if self._discovery_task is None:
            self._discovery_task = self.hass.async_create_task(
                async_discover_robots(self.hass), "matic_robot_discovery"
            )
        if not (self._discovery_ui_progress and self._discovery_task.done()):
            self._discovery_ui_progress = True
            return self.async_show_progress(
                step_id="user",
                progress_action="discovering",
                progress_task=self._discovery_task,
            )
        discoveries = self._discovery_task.result()
        self._discovery_task = None
        self._discovery_ui_progress = False
        if not discoveries:
            return self.async_show_progress_done(next_step_id="discovery_failed")
        configured = self._async_current_ids(include_ignore=False)
        self._manual_discoveries = {
            info.name: info
            for info in discoveries
            if discovery_certificate_identity(info)[1] not in configured
        }
        return self.async_show_progress_done(next_step_id="select_robot")

    async def async_step_discovery_failed(
        self, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult:
        """Offer retry and advanced recovery after discovery fails."""
        return self.async_show_menu(
            step_id="discovery_failed",
            menu_options=["retry", "manual"],
        )

    async def async_step_retry(
        self, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult:
        """Retry automatic robot discovery."""
        return await self.async_step_user()

    async def async_step_select_robot(
        self, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult:
        """Let a multi-robot home choose which unconfigured robot to add."""
        if user_input is not None:
            if (discovery := self._manual_discoveries.get(user_input["robot"])) is None:
                return self.async_abort(reason="pairing_session_expired")
            return await self.async_step_zeroconf(discovery)
        if not self._manual_discoveries:
            return self.async_abort(reason="already_configured")
        if len(self._manual_discoveries) == 1:
            (discovery,) = self._manual_discoveries.values()
            return await self.async_step_zeroconf(discovery)
        return self.async_show_form(
            step_id="select_robot",
            data_schema=probatio.Schema(
                {
                    probatio.Required("robot"): selector.SelectSelector(
                        selector.SelectSelectorConfig(
                            options=[
                                selector.SelectOptionDict(
                                    value=info.name,
                                    label=(
                                        f"{robot_label(info)} "
                                        f"({info.hostname.rstrip('.')})"
                                    ),
                                )
                                for info in self._manual_discoveries.values()
                            ],
                            mode=selector.SelectSelectorMode.DROPDOWN,
                        )
                    )
                }
            ),
        )

    async def async_step_manual(
        self, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult:
        """Check a robot address that local discovery did not find, then pair."""
        errors: dict[str, str] = {}
        if user_input is not None:
            host = user_input[CONF_HOST]
            port = user_input[CONF_PORT]
            try:
                identity = validate_certificate(
                    await async_fetch_peer_certificate(host, port)
                )
            except CannotConnectError:
                errors["base"] = "cannot_connect"
            except InvalidRobotCertificateError:
                errors["base"] = "invalid_certificate"
            else:
                self._discovered_serial = identity.serial_number
                await self.async_set_unique_id(identity.serial_number)
                self._abort_if_unique_id_configured()
                self._pairing_data = {
                    CONF_HOST: host,
                    CONF_PORT: port,
                    CONF_HOSTNAME: identity.hostname,
                }
                self.context["title_placeholders"] = {
                    "name": fallback_robot_name(identity.hostname)
                }
                return self._show_pairing_form("pair")

        schema = probatio.Schema(
            {
                probatio.Required(CONF_HOST): str,
                probatio.Optional(CONF_PORT, default=DEFAULT_PORT): int,
            }
        )
        return self.async_show_form(step_id="manual", data_schema=schema, errors=errors)
