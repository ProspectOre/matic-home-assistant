"""Reauthentication, robot replacement, and identity recovery steps."""

from __future__ import annotations

import asyncio
import logging
import re
from collections.abc import Mapping
from typing import TYPE_CHECKING, Any

import probatio
from homeassistant import config_entries
from homeassistant.const import CONF_HOST, CONF_PORT
from homeassistant.core import callback
from homeassistant.data_entry_flow import section

from .bluetooth_pairing import (
    BluetoothBondRecoveryRequiredError,
    BluetoothBondResetFailedError,
    BluetoothCandidateAmbiguousError,
    BluetoothCredentialGrant,
    BluetoothPairingIncompleteError,
    BluetoothPairingResetError,
    BluetoothPairingUnavailableError,
    async_has_local_bluetooth_adapter,
    async_request_bluetooth_credential,
)
from .client import (
    HermesCredential,
    InvalidRobotCertificateError,
    MaticError,
    MaticHermesClient,
    PairingModeRequiredError,
    async_fetch_peer_certificate,
    validate_certificate,
)
from .config_flow_common import (
    CONF_IMPORT_CREDENTIAL,
    CONF_RECOVER_IDENTITY,
    CONF_ROBOT_ADDRESS,
    PAIRING_ATTEMPTS,
    PAIRING_RETRY_SECONDS,
    PAIRING_TIMEOUT_SECONDS,
    RECOVERY_ADDRESS_ERRORS,
    bluetooth_credential_data,
    existing_robot_error,
    recovery_error,
    recovery_identity,
    verify_recovered_robot,
)
from .const import (
    BLUETOOTH_HELP_URL,
    CONF_BLUETOOTH_ADDRESS,
    CONF_CERTIFICATE_FINGERPRINT,
    CONF_HERMES_CREDENTIAL,
    CONF_HOSTNAME,
    CONF_SERIAL_NUMBER,
)

if TYPE_CHECKING:
    from .config_flow_types import ConfigFlowOwner

_LOGGER = logging.getLogger(__name__)


class RecoverySteps:
    """Own reauthentication and endpoint-identity recovery steps."""

    _recovery_address: tuple[str, int] | None
    _pairing_result: config_entries.ConfigFlowResult | None
    _pairing_diagnostic: str | None
    _pairing_retry_note: str | None
    _advanced_import_route: tuple[str, str] | None

    async def async_step_reauth(
        self: ConfigFlowOwner, entry_data: dict[str, Any]
    ) -> config_entries.ConfigFlowResult:
        """Start recovery when the robot rejects its local credential."""
        return await self.async_step_reauth_confirm()

    async def async_step_reauth_confirm(
        self: ConfigFlowOwner, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult:
        """Issue and verify a replacement credential over Bluetooth.

        Reauth reuses the initial-setup passkey mechanism: a background task
        drives the Bluetooth bond through a live BluetoothPasskeyExchange while
        the flow shows progress and, when Matic asks for its displayed code,
        routes to the shared passkey-entry step.
        """
        if self._pairing_task is None and user_input is None:
            return self._show_pairing_form("reauth_confirm")

        if self._pairing_task is None:
            # The empty-form display returned above; a submit reached this far.
            assert user_input is not None
            if user_input.get(CONF_IMPORT_CREDENTIAL) is True:
                return self._show_pairing_form("reauth_confirm")
            if not async_has_local_bluetooth_adapter(self.hass):
                return self._show_pairing_form(
                    "reauth_confirm", {"base": "bluetooth_unavailable"}
                )
            self._async_start_pairing("matic_robot_reauth")
        return self._async_pairing_progress("reauth_confirm")

    @callback
    def _async_note_code_outcome(self: ConfigFlowOwner) -> None:
        """Remember why the last displayed code stopped working."""
        if (exchange := self._passkey_exchange) is None or not exchange.requested:
            return
        self._pairing_retry_note = (
            "pairing_code_rejected" if exchange.submitted else "pairing_code_expired"
        )

    def _other_bluetooth_addresses(
        self: ConfigFlowOwner, entry_id: str | None
    ) -> frozenset[str]:
        """Return the Bluetooth addresses recorded by other configured robots."""
        return frozenset(
            entry.data[CONF_BLUETOOTH_ADDRESS]
            for entry in self._async_current_entries(include_ignore=False)
            if entry.entry_id != entry_id and CONF_BLUETOOTH_ADDRESS in entry.data
        )

    def _require_selected_grant_address(
        self: ConfigFlowOwner, grant: BluetoothCredentialGrant
    ) -> BluetoothCredentialGrant:
        """Bind a reset-authorized grant to the selected BlueZ path address."""
        if self._reset_bond_path is None:
            return grant
        _adapter, separator, device = self._reset_bond_path.rpartition("/dev_")
        if (
            not separator
            or re.fullmatch(r"(?:[0-9A-Fa-f]{2}_){5}[0-9A-Fa-f]{2}", device) is None
            or grant.address is None
            or grant.address.upper() != device.replace("_", ":").upper()
        ):
            raise BluetoothPairingIncompleteError(
                "The credential came from a different Bluetooth device"
            )
        return grant

    async def _async_reauth_credential(
        self: ConfigFlowOwner, entry: config_entries.ConfigEntry
    ) -> BluetoothCredentialGrant:
        """Request a replacement credential, renewing expired codes in place."""
        if self._reset_bond_path is not None:
            if self._pairing_runner_name == "matic_robot_recover_identity":
                assert self._recovery_address is not None
                host, port = self._recovery_address
                await recovery_identity(host, port, entry.data)
            else:
                certificate = await async_fetch_peer_certificate(
                    entry.data[CONF_HOST], entry.data[CONF_PORT]
                )
                validate_certificate(
                    certificate,
                    expected_hostname=entry.data[CONF_HOSTNAME],
                    expected_serial=entry.data[CONF_SERIAL_NUMBER],
                    expected_fingerprint=entry.data[CONF_CERTIFICATE_FINGERPRINT],
                )
        excluded_addresses = self._other_bluetooth_addresses(entry.entry_id)
        last_error: MaticError = PairingModeRequiredError(
            "no reauthorization attempt completed"
        )
        try:
            async with asyncio.timeout(PAIRING_TIMEOUT_SECONDS):
                for _attempt in range(PAIRING_ATTEMPTS):
                    self._async_begin_pairing_attempt()
                    try:
                        grant = await async_request_bluetooth_credential(
                            self.hass,
                            self._pairing_user_id,
                            self._passkey_exchange,
                            stage_callback=self._async_set_pairing_stage,
                            replace_existing_bond=True,
                            bond_address=entry.data.get(CONF_BLUETOOTH_ADDRESS),
                            excluded_addresses=excluded_addresses,
                            reset_bond_paths=self._reset_bond_paths,
                            reset_bond_path=self._reset_bond_path,
                        )
                        return self._require_selected_grant_address(grant)
                    except BluetoothPairingResetError as err:
                        last_error = BluetoothPairingIncompleteError(str(err))
                        self._pairing_diagnostic = str(err)
                    except BluetoothBondRecoveryRequiredError:
                        raise
                    except (
                        BluetoothPairingIncompleteError,
                        PairingModeRequiredError,
                    ) as err:
                        last_error = err
                        self._pairing_diagnostic = str(err)
                        self._async_note_code_outcome()
                        if (
                            self._passkey_exchange is not None
                            and self._passkey_exchange.requested
                        ):
                            raise
                    await asyncio.sleep(PAIRING_RETRY_SECONDS)
        except TimeoutError:
            pass
        raise last_error

    async def _async_reauth(self: ConfigFlowOwner) -> None:
        """Reissue and verify the local credential during Matic pairing."""
        entry = (
            self._get_reconfigure_entry()
            if self.context.get("source") == config_entries.SOURCE_RECONFIGURE
            else self._get_reauth_entry()
        )
        try:
            grant = await self._async_reauth_credential(entry)
            await self._async_verify_existing_robot(
                entry.data[CONF_HOST],
                entry.data[CONF_PORT],
                entry.data,
                grant.credential,
            )
        except BluetoothCandidateAmbiguousError as err:
            self._pairing_diagnostic = str(err)
            self._pairing_result = self._show_pairing_form(
                "reauth_confirm", {"base": "multiple_robots_nearby"}
            )
        except BluetoothBondRecoveryRequiredError as err:
            self._bond_recovery_candidates = err.candidates
            self._pairing_diagnostic = str(err)
            self._pairing_result = self._show_bond_recovery()
        except BluetoothBondResetFailedError as err:
            self._pairing_diagnostic = str(err)
            self._pairing_result = self._show_pairing_form(
                "reauth_confirm", {"base": "bond_reset_failed"}
            )
        except BluetoothPairingIncompleteError as err:
            self._pairing_diagnostic = str(err)
            error = self._pairing_retry_note or "pairing_incomplete"
            self._pairing_result = self._show_pairing_form(
                "reauth_confirm", {"base": error}
            )
        except PairingModeRequiredError as err:
            self._pairing_diagnostic = str(err)
            self._pairing_result = self._show_pairing_form(
                "reauth_confirm", {"base": "robot_not_found"}
            )
        except BluetoothPairingUnavailableError as err:
            self._pairing_diagnostic = str(err)
            _LOGGER.warning("Matic Bluetooth reauthentication stopped: %s", err)
            self._pairing_result = self._show_pairing_form(
                "reauth_confirm", {"base": "bluetooth_unavailable"}
            )
        except MaticError as err:
            self._pairing_result = self._show_pairing_form(
                "reauth_confirm", {"base": existing_robot_error(err)}
            )
        else:
            await self.async_set_unique_id(entry.unique_id)
            self._abort_if_unique_id_mismatch()
            self._pairing_result = self._update_reload_and_abort(
                entry,
                data_updates=bluetooth_credential_data(grant),
                reason="reauth_successful",
            )

    async def async_step_reconfigure(
        self: ConfigFlowOwner, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult:
        """Choose a connection-management operation.

        The identity Repair starts this flow with ``{"recover_identity": True}``
        to open recovery directly.
        """
        if user_input is not None and user_input.get(CONF_RECOVER_IDENTITY) is True:
            return await self.async_step_recover_identity()
        return self.async_show_menu(
            step_id="reconfigure",
            menu_options=["update_address", "replace_local_access", "recover_identity"],
        )

    async def async_step_update_address(
        self: ConfigFlowOwner, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult:
        """Update a robot address while preserving its pinned identity."""
        entry = self._get_reconfigure_entry()
        errors: dict[str, str] = {}
        if user_input is not None:
            credential = (
                HermesCredential.from_storage(entry.data[CONF_HERMES_CREDENTIAL])
                if CONF_HERMES_CREDENTIAL in entry.data
                else None
            )
            try:
                await self._async_verify_existing_robot(
                    user_input[CONF_HOST],
                    user_input[CONF_PORT],
                    entry.data,
                    credential,
                )
            except MaticError as err:
                errors["base"] = existing_robot_error(err)
            else:
                await self.async_set_unique_id(entry.unique_id)
                self._abort_if_unique_id_mismatch()
                return self._update_reload_and_abort(
                    entry,
                    data_updates={
                        CONF_HOST: user_input[CONF_HOST],
                        CONF_PORT: user_input[CONF_PORT],
                    },
                    reason="reconfigure_successful",
                )

        return self.async_show_form(
            step_id="update_address",
            data_schema=probatio.Schema(
                {
                    probatio.Required(
                        CONF_HOST,
                        default=(user_input or entry.data)[CONF_HOST],
                    ): str,
                    probatio.Required(
                        CONF_PORT,
                        default=(user_input or entry.data)[CONF_PORT],
                    ): int,
                }
            ),
            errors=errors,
        )

    async def async_step_replace_local_access(
        self: ConfigFlowOwner, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult:
        """Replace the saved credential through an explicit Bluetooth pairing."""
        return await self.async_step_reauth_confirm(user_input)

    def _show_recovery_form(
        self: ConfigFlowOwner,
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

    async def async_step_recover_identity_retry(
        self: ConfigFlowOwner, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult:
        """Retry recovery after Home Assistant could not confirm pairing."""
        return await self.async_step_recover_identity(user_input)

    async def async_step_recover_identity(
        self: ConfigFlowOwner, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult:
        """Pair a reset robot again; nothing is saved until every check passes."""
        if self._pairing_task is not None:
            return self._async_pairing_progress("recover_identity")
        if user_input is None:
            # Recovery registers BlueZ's default agent; a dialog opened while
            # another one for this robot is open (Repair and Reconfigure, or
            # reauth) would race it, so the later one is refused.
            if self._async_in_progress(
                include_uninitialized=True,
                match_context={"entry_id": self.context["entry_id"]},
            ):
                return self.async_abort(reason="recovery_in_progress")
            return self._show_recovery_form()
        entry = self._get_reconfigure_entry()
        address = user_input[CONF_ROBOT_ADDRESS]
        self._recovery_address = (address[CONF_HOST], address[CONF_PORT])
        if (
            user_input.get(CONF_IMPORT_CREDENTIAL) is True
            and not self._import_available()
        ):
            return self._show_recovery_form()
        # Pre-flight before any code is requested: the endpoint must present a
        # Matic-CA certificate for the stored serial and hostname.
        try:
            host, port = self._recovery_address
            await recovery_identity(host, port, entry.data)
        except MaticError as err:
            error = recovery_error(err)
        else:
            if not async_has_local_bluetooth_adapter(self.hass):
                self._advanced_import_route = ("recover_identity", "recover")
                return self.async_show_menu(
                    step_id="recover_identity",
                    menu_options=["advanced_options"],
                    description_placeholders={
                        "name": entry.title,
                        "help_url": BLUETOOTH_HELP_URL,
                        "adapter_note": (
                            "Use Advanced options to import a pairing made on "
                            "another device."
                        ),
                    },
                )
            self._async_start_pairing("matic_robot_recover_identity")
            return self._async_pairing_progress("recover_identity")
        return self._show_recovery_form({"base": error})

    async def _async_recover_identity(self: ConfigFlowOwner) -> None:
        """Re-pin a reset robot after a fresh passkey bond and authenticated check.

        Every failure leaves the old pin, credential and Repair untouched; the
        entry is written once, after the new credential authenticates against
        the stored serial on the newly pinned certificate.
        """
        entry = self._get_reconfigure_entry()
        assert self._recovery_address is not None
        host, port = self._recovery_address
        try:
            grant = await self._async_reauth_credential(entry)
            if not grant.fresh_passkey_bond:
                self._pairing_result = self._show_recovery_form(
                    {"base": "pairing_not_confirmed"}, retry=True
                )
                return
            fingerprint = await verify_recovered_robot(
                host, port, entry.data, grant.credential
            )
        except BluetoothCandidateAmbiguousError as err:
            self._pairing_diagnostic = str(err)
            error = "multiple_robots_nearby"
        except BluetoothBondRecoveryRequiredError as err:
            self._bond_recovery_candidates = err.candidates
            self._pairing_diagnostic = str(err)
            self._pairing_result = self._show_bond_recovery()
            return
        except BluetoothBondResetFailedError as err:
            self._pairing_diagnostic = str(err)
            error = "bond_reset_failed"
        except BluetoothPairingIncompleteError as err:
            self._pairing_diagnostic = str(err)
            error = self._pairing_retry_note or "pairing_incomplete"
        except PairingModeRequiredError as err:
            self._pairing_diagnostic = str(err)
            error = "robot_not_found"
        except BluetoothPairingUnavailableError as err:
            self._pairing_diagnostic = str(err)
            _LOGGER.warning("Matic Bluetooth identity recovery stopped: %s", err)
            error = "bluetooth_unavailable"
        except MaticError as err:
            error = recovery_error(err)
        else:
            self._pairing_result = self._async_finish_recovery(
                entry, host, port, fingerprint, bluetooth_credential_data(grant)
            )
            return
        self._pairing_result = self._show_recovery_form({"base": error})

    async def _async_verify_existing_robot(
        self: ConfigFlowOwner,
        host: str,
        port: int,
        entry_data: Mapping[str, Any],
        credential: HermesCredential | None,
    ) -> None:
        """Verify connectivity against the config entry's pinned identity."""
        certificate = await async_fetch_peer_certificate(host, port)
        validate_certificate(
            certificate,
            expected_hostname=entry_data[CONF_HOSTNAME],
            expected_serial=entry_data[CONF_SERIAL_NUMBER],
            expected_fingerprint=entry_data[CONF_CERTIFICATE_FINGERPRINT],
        )
        async with MaticHermesClient(
            host,
            port,
            hostname=entry_data[CONF_HOSTNAME],
            serial_number=entry_data[CONF_SERIAL_NUMBER],
            certificate_fingerprint=entry_data[CONF_CERTIFICATE_FINGERPRINT],
            credential=credential,
        ) as client:
            info = await client.async_get_info()
        if info.serial_number != entry_data[CONF_SERIAL_NUMBER]:
            raise InvalidRobotCertificateError("robot serial number changed")
