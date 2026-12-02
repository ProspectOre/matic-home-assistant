"""State and lifecycle shared by Matic setup and credential recovery."""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
from typing import Any

from homeassistant import config_entries
from homeassistant.core import callback
from homeassistant.helpers.service_info.zeroconf import ZeroconfServiceInfo

from .bluetooth_pairing import BluetoothPasskeyExchange
from .client import new_hermes_user_id
from .const import DOMAIN


class MaticFlowBase(config_entries.ConfigFlow):
    """Own state and release asynchronous tasks when Home Assistant removes a flow."""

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
