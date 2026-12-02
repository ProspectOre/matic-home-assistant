"""Typed host surface shared by the config-flow behavior mixins."""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
from typing import Any, Protocol

from homeassistant import config_entries

from .bluetooth_pairing import BluetoothCredentialGrant, BluetoothPasskeyExchange
from .client import PeerIdentity


class ConfigFlowOwner(Protocol):
    """Config entry state and helper methods shared across the flow mixins."""

    _recovery_address: tuple[str, int] | None
    _pairing_data: dict[str, Any] | None
    _pairing_user_id: str
    _reset_bond_paths: set[str]
    _reset_bond_path: str | None
    _bond_recovery_candidates: dict[str, str]
    _pairing_task: asyncio.Task[None] | None
    _pairing_runner_name: str | None
    _pairing_checkpoint_task: asyncio.Task[None] | None
    _import_task: asyncio.Task[config_entries.ConfigFlowResult] | None
    _import_flow_removed: asyncio.Event
    _flow_removed: bool
    _passkey_exchange: BluetoothPasskeyExchange | None
    _pairing_result: config_entries.ConfigFlowResult | None
    _pairing_diagnostic: str | None
    _pairing_update: asyncio.Event
    _pairing_stage: str
    _pairing_retry_note: str | None
    _pairing_ui_progress: bool
    _import_mode: str | None
    _advanced_import_route: tuple[str, str] | None

    def async_abort(self, **kwargs: Any) -> config_entries.ConfigFlowResult: ...

    def async_show_form(self, **kwargs: Any) -> config_entries.ConfigFlowResult: ...

    def async_show_menu(self, **kwargs: Any) -> config_entries.ConfigFlowResult: ...

    def async_show_progress(self, **kwargs: Any) -> config_entries.ConfigFlowResult: ...

    def async_show_progress_done(
        self, **kwargs: Any
    ) -> config_entries.ConfigFlowResult: ...

    def async_create_entry(self, **kwargs: Any) -> config_entries.ConfigFlowResult: ...

    def async_update_reload_and_abort(
        self, *args: Any, **kwargs: Any
    ) -> config_entries.ConfigFlowResult: ...

    def _show_import_form(
        self, errors: dict[str, str] | None = None
    ) -> config_entries.ConfigFlowResult: ...

    def _show_passkey_form(
        self, errors: dict[str, str] | None = None
    ) -> config_entries.ConfigFlowResult: ...

    def _show_pairing_form(
        self, step_id: str, errors: dict[str, str] | None = None
    ) -> config_entries.ConfigFlowResult: ...

    def _show_recovery_form(
        self,
        errors: dict[str, str] | None = None,
        *,
        retry: bool = False,
    ) -> config_entries.ConfigFlowResult: ...

    def _show_bond_recovery(self) -> config_entries.ConfigFlowResult: ...

    def _async_pairing_progress(
        self, step_id: str
    ) -> config_entries.ConfigFlowResult: ...

    def _async_finish_recovery(
        self,
        entry: config_entries.ConfigEntry,
        host: str,
        port: int,
        fingerprint: str,
        credential_data: Mapping[str, str],
    ) -> config_entries.ConfigFlowResult: ...

    def _update_reload_and_abort(
        self,
        entry: config_entries.ConfigEntry,
        *,
        data_updates: Mapping[str, Any],
        reason: str,
    ) -> config_entries.ConfigFlowResult: ...

    def _get_reauth_entry(self) -> config_entries.ConfigEntry: ...

    def _get_reconfigure_entry(self) -> config_entries.ConfigEntry: ...

    def _require_selected_grant_address(
        self, grant: BluetoothCredentialGrant
    ) -> BluetoothCredentialGrant: ...

    def _other_bluetooth_addresses(self, entry_id: str | None) -> frozenset[str]: ...

    async def _async_create_or_error(
        self,
        retry_data: dict[str, Any],
        *,
        error_step_id: str = "pair",
    ) -> config_entries.ConfigFlowResult: ...

    async def _async_import_setup(
        self, credential: Any
    ) -> config_entries.ConfigFlowResult: ...

    async def _async_import_reauth(
        self, credential: Any
    ) -> config_entries.ConfigFlowResult: ...

    async def _async_import_recover(
        self, credential: Any
    ) -> config_entries.ConfigFlowResult: ...

    async def _async_verify_existing_robot(
        self,
        host: str,
        port: int,
        entry_data: Mapping[str, Any],
        credential: Any,
    ) -> None: ...

    def _pairing_error_result(
        self, error: Exception, host: str, port: int, identity: PeerIdentity
    ) -> config_entries.ConfigFlowResult: ...

    async def async_step_pair(
        self, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult: ...

    async def async_step_pairing_code(
        self, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult: ...

    async def async_step_advanced_options(
        self, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult: ...

    async def async_step_finish(self) -> config_entries.ConfigFlowResult: ...

    async def async_step_reauth_confirm(
        self, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult: ...

    async def async_step_recover_identity(
        self, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult: ...

    def __getattr__(self, name: str) -> Any: ...
