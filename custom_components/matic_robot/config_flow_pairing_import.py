"""Optional credential import steps for the native pairing flow."""

from __future__ import annotations

from typing import Any, cast

from homeassistant import config_entries

from .const import BLUETOOTH_HELP_URL


class PairingImportFlow:
    """Keep credential import behind Advanced options when local BT is absent."""

    _import_mode: str | None
    _advanced_import_route: tuple[str, str] | None

    def _show_pairing_form(
        self: Any,
        step_id: str,
        errors: dict[str, str] | None = None,
    ) -> config_entries.ConfigFlowResult:
        """Show local pairing, or say what it needs when it can't run here."""
        if self._import_available():
            mode = "reauth" if step_id == "reauth_confirm" else "setup"
            return cast(
                config_entries.ConfigFlowResult, self._show_no_adapter(step_id, mode)
            )
        return cast(
            config_entries.ConfigFlowResult,
            self.async_show_form(
                step_id=step_id,
                errors=errors,
                data_schema=None,
                description_placeholders={"help_url": BLUETOOTH_HELP_URL},
            ),
        )

    def _show_no_adapter(
        self: Any, step_id: str, mode: str
    ) -> config_entries.ConfigFlowResult:
        """Say that pairing needs an adapter, and offer import instead."""
        self._advanced_import_route = (step_id, mode)
        return cast(
            config_entries.ConfigFlowResult,
            self.async_show_menu(
                step_id="no_adapter",
                menu_options=["advanced_options"],
                description_placeholders={"help_url": BLUETOOTH_HELP_URL},
            ),
        )

    def _show_local_form(self: Any, step_id: str) -> config_entries.ConfigFlowResult:
        """Show the form that pairs over this host's own adapter."""
        return cast(
            config_entries.ConfigFlowResult,
            self._show_recovery_form()
            if step_id == "recover_identity"
            else self._show_pairing_form(step_id),
        )

    def _import_available(self: Any) -> bool:
        """Return whether this host must import a pairing made elsewhere."""
        # Keep the adapter capability check on the flow itself so existing HA
        # callers and tests observe one injectable source of truth.
        return not self._has_local_bluetooth_adapter()

    async def async_step_advanced_options(
        self: Any, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult:
        """Open credential import only after the user chooses Advanced."""
        del user_input
        if self._advanced_import_route is None:
            return cast(
                config_entries.ConfigFlowResult,
                self.async_abort(reason="pairing_session_expired"),
            )
        step_id, mode = self._advanced_import_route
        self._advanced_import_route = None
        return cast(
            config_entries.ConfigFlowResult,
            await self._async_choose_import(step_id, mode),
        )

    async def _async_choose_import(
        self: Any, step_id: str, mode: str
    ) -> config_entries.ConfigFlowResult:
        """Recheck availability before opening credential import."""
        if not self._import_available():
            return cast(config_entries.ConfigFlowResult, self._show_local_form(step_id))
        self._import_mode = mode
        return cast(
            config_entries.ConfigFlowResult, await self.async_step_import_credential()
        )
