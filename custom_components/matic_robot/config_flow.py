"""Config flow for the Matic Robot integration."""

from __future__ import annotations

import logging
from typing import Any

import probatio
from homeassistant import config_entries
from homeassistant.const import CONF_HOST, CONF_PORT
from homeassistant.helpers import selector
from homeassistant.helpers.service_info.zeroconf import ZeroconfServiceInfo

from .client import (
    CannotConnectError,
    InvalidRobotCertificateError,
    async_fetch_peer_certificate,
    validate_certificate,
)
from .config_flow_discovery import (
    async_discover_robots,
    async_select_discovery_host,
    discovery_certificate_identity,
    fallback_robot_name,
    robot_label,
)
from .config_flow_recovery import RecoverySteps
from .const import (
    CONF_HOSTNAME,
    DEFAULT_PORT,
    DOMAIN,
)
from .options_flow import MaticRobotOptionsFlow

_LOGGER = logging.getLogger(__name__)


class MaticRobotConfigFlow(RecoverySteps, domain=DOMAIN):
    """Configure a certificate-pinned local Matic robot."""

    VERSION = 1
    MINOR_VERSION = 5

    @staticmethod
    def async_get_options_flow(
        config_entry: config_entries.ConfigEntry,
    ) -> config_entries.OptionsFlow:
        """Return native integration settings and maintenance actions."""
        del config_entry
        return MaticRobotOptionsFlow()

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
