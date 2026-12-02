"""Bluetooth pairing, imported credentials, and setup completion steps."""

from __future__ import annotations

import asyncio
import logging
import re
from abc import abstractmethod
from collections.abc import Mapping
from typing import Any

import probatio
from homeassistant import config_entries
from homeassistant.const import CONF_HOST, CONF_PORT
from homeassistant.core import callback
from homeassistant.data_entry_flow import AbortFlow, FlowResultType
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers import selector

from .bluetooth_pairing import (
    BluetoothBondRecoveryRequiredError,
    BluetoothBondResetFailedError,
    BluetoothCredentialGrant,
    BluetoothPairingIncompleteError,
    BluetoothPairingUnavailableError,
    BluetoothPasskeyExchange,
    async_request_bluetooth_credential,
)
from .client import (
    AuthenticationRequiredError,
    CannotConnectError,
    CertificateMismatchError,
    HermesCredential,
    InvalidRobotCertificateError,
    MaticError,
    MaticHermesClient,
    PairingModeRequiredError,
    PeerIdentity,
    async_fetch_peer_certificate,
    validate_certificate,
)
from .config_flow_common import (
    CANNOT_CONNECT_ATTEMPTS,
    CONF_IMPORT_CREDENTIAL,
    CONF_PASSKEY,
    IMPORT_HELP_URL,
    PAIRING_ATTEMPTS,
    PAIRING_ERRORS,
    PAIRING_RETRY_SECONDS,
    PAIRING_TIMEOUT_SECONDS,
    bluetooth_credential_data,
    existing_robot_error,
    imported_credential_data,
    recovery_error,
    verify_recovered_robot,
)
from .config_flow_discovery import async_select_discovery_host, fallback_robot_name
from .config_flow_forms import PairingForms
from .const import (
    CONF_BLUETOOTH_ADDRESS,
    CONF_CERTIFICATE_FINGERPRINT,
    CONF_HERMES_CREDENTIAL,
    CONF_HOSTNAME,
    CONF_PAIRING_METHOD,
    CONF_SERIAL_NUMBER,
    DOMAIN,
    PAIRING_METHOD_BLUETOOTH,
)

_LOGGER = logging.getLogger(__name__)


class PairingSteps(PairingForms):
    """Own setup pairing and credential-import flow steps."""

    def _show_import_form(
        self, errors: dict[str, str] | None = None
    ) -> config_entries.ConfigFlowResult:
        """Ask for the credential string another pairing produced."""
        return self.async_show_form(
            step_id="import_credential",
            data_schema=probatio.Schema(
                {
                    probatio.Required(CONF_HERMES_CREDENTIAL): selector.TextSelector(
                        selector.TextSelectorConfig(
                            type=selector.TextSelectorType.PASSWORD
                        )
                    )
                }
            ),
            errors=errors,
            description_placeholders={"import_help_url": IMPORT_HELP_URL},
        )

    def _show_passkey_form(
        self,
        errors: dict[str, str] | None = None,
    ) -> config_entries.ConfigFlowResult:
        """Ask for the six-digit code displayed by the active Matic bond."""
        return self.async_show_form(
            step_id="pairing_code",
            data_schema=probatio.Schema(
                {
                    # A text field keeps leading zeros; TEL opens a keypad.
                    probatio.Required(CONF_PASSKEY): selector.TextSelector(
                        selector.TextSelectorConfig(
                            type=selector.TextSelectorType.TEL,
                            autocomplete="one-time-code",
                        )
                    )
                }
            ),
            errors=errors,
        )

    @callback
    def _async_signal_pairing_update(self) -> None:
        """Wake the pairing dialog so it can reflect new live state."""
        self._pairing_update.set()

    @callback
    def _async_set_pairing_stage(self, stage: str) -> None:
        """Narrate the live pairing stage in the progress dialog."""
        action = {"searching": "wait_for_pairing"}.get(stage, stage)
        if action != self._pairing_stage:
            self._pairing_stage = action
            self._async_signal_pairing_update()

    @callback
    def _async_begin_pairing_attempt(self) -> None:
        """Arm a fresh passkey exchange and narration for one bond attempt."""
        if self._passkey_exchange is not None:
            self._passkey_exchange.cancel()
        self._passkey_exchange = BluetoothPasskeyExchange(
            on_state_change=self._async_signal_pairing_update
        )
        self._pairing_stage = "wait_for_pairing"
        self._async_signal_pairing_update()

    @callback
    def _async_start_pairing(self, runner_name: str) -> None:
        """Launch the background pairing engine for this flow."""
        self._pairing_runner_name = runner_name
        self._pairing_diagnostic = None
        self._pairing_retry_note = None
        self._pairing_update = asyncio.Event()
        runner = {
            "matic_robot_reauth": self._async_reauth,
            "matic_robot_recover_identity": self._async_recover_identity,
        }.get(runner_name, self._async_wait_for_pairing)
        self._pairing_task = self.hass.async_create_task(runner(), runner_name)

    def _async_pairing_progress(self, step_id: str) -> config_entries.ConfigFlowResult:
        """Show live pairing progress or hand off to the next dialog state."""
        assert self._pairing_task is not None
        exchange = self._passkey_exchange
        task_done = self._pairing_task.done()
        code_ready = exchange is not None and exchange.requested and exchange.can_submit
        if self._pairing_ui_progress:
            if task_done:
                self._pairing_ui_progress = False
                return self.async_show_progress_done(next_step_id="finish")
            if code_ready:
                self._pairing_ui_progress = False
                return self.async_show_progress_done(next_step_id="pairing_code")
        self._pairing_ui_progress = True
        if exchange is not None and exchange.submitted:
            # No further user input is possible after passkey submission. Let
            # Home Assistant observe the terminal pairing task directly so a
            # late or coalesced stage update cannot strand the progress dialog.
            progress_task = self._pairing_task
        else:
            checkpoint = self._pairing_checkpoint_task
            if checkpoint is None or checkpoint.done():
                # Tasks start eagerly, so actionable state may already be waiting;
                # clearing the update signal then would deadlock the dialog. Leave
                # it set so the fresh checkpoint completes immediately and the
                # next configure round performs the hand-off above.
                if not (task_done or code_ready):
                    self._pairing_update.clear()
                checkpoint = self.hass.async_create_task(
                    self._async_wait_for_pairing_checkpoint(),
                    "matic_robot_pairing_checkpoint",
                )
                self._pairing_checkpoint_task = checkpoint
            progress_task = checkpoint
        return self.async_show_progress(
            step_id=step_id,
            progress_action=self._pairing_stage,
            progress_task=progress_task,
        )

    async def async_step_pair(
        self, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult:
        """Finish setup during Matic's active pairing window."""
        if self._pairing_task is None and user_input is None:
            return self._show_pairing_form("pair")
        if self._pairing_data is None:
            return self.async_abort(reason="pairing_session_expired")

        if self._pairing_task is None:
            # The empty-form display returned above; a submit reached this far.
            assert user_input is not None
            if user_input.get(CONF_IMPORT_CREDENTIAL) is True:
                return self._show_pairing_form("pair")
            if not self._has_local_bluetooth_adapter():
                return self._show_pairing_form(
                    "pair", {"base": "bluetooth_unavailable"}
                )
            self._async_start_pairing("matic_robot_wait_for_pairing")
        return self._async_pairing_progress("pair")

    def _show_bond_recovery(
        self,
    ) -> config_entries.ConfigFlowResult:
        """Offer only candidates that rejected a write on a reused bond."""
        return self.async_show_form(
            step_id="reset_bond",
            data_schema=probatio.Schema(
                {
                    probatio.Required("bluetooth_device"): probatio.In(
                        self._bond_recovery_candidates
                    )
                }
            ),
        )

    async def async_step_reset_bond(
        self, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult:
        """Reset only the Bluetooth device explicitly selected by the user."""
        runner_name = self._pairing_runner_name
        if not self._bond_recovery_candidates or runner_name is None:
            return self.async_abort(reason="pairing_session_expired")
        if (
            runner_name not in {"matic_robot_reauth", "matic_robot_recover_identity"}
            and self._pairing_data is None
        ):
            return self.async_abort(reason="pairing_session_expired")
        if (
            user_input is None
            or user_input.get("bluetooth_device") not in self._bond_recovery_candidates
        ):
            return self._show_bond_recovery()
        self._reset_bond_path = user_input["bluetooth_device"]
        self._bond_recovery_candidates: dict[str, str] = {}
        self._async_start_pairing(runner_name)
        step_id = {
            "matic_robot_reauth": "reauth_confirm",
            "matic_robot_recover_identity": "recover_identity",
        }.get(runner_name, "pair")
        return self._async_pairing_progress(step_id)

    async def async_step_pairing_code(
        self, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult:
        """Resume the live BlueZ bond with the code shown on Matic."""
        if self._pairing_task is None or self._passkey_exchange is None:
            return self.async_abort(reason="pairing_session_expired")

        if self._pairing_ui_progress:
            return self._async_pairing_progress("pairing_code")

        if self._pairing_task.done():
            return await self.async_step_finish()

        exchange = self._passkey_exchange
        if user_input is None:
            if exchange.requested and exchange.can_submit:
                note = self._pairing_retry_note
                self._pairing_retry_note = None
                return self._show_passkey_form({"base": note} if note else None)
            # The attempt that displayed the last code already ended; a fresh
            # bond is underway and the robot will show a new code.
            return self._async_pairing_progress("pairing_code")

        passkey = str(user_input.get(CONF_PASSKEY, "")).strip()
        if re.fullmatch(r"\d{6}", passkey) is None:
            return self._show_passkey_form({CONF_PASSKEY: "invalid_passkey"})

        if exchange.can_submit:
            exchange.submit(int(passkey))
            self._async_set_pairing_stage("verifying")
        return self._async_pairing_progress("pairing_code")

    async def async_step_finish(
        self, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult:
        """Return the automatically verified pairing result."""
        if self._pairing_task is None:
            return self.async_abort(reason="pairing_session_expired")
        try:
            if self._pairing_result is None:
                # Every runner records a result unless it failed unexpectedly;
                # retrieve that failure so it is logged, not silently dropped.
                task = self._pairing_task
                if task.done() and not task.cancelled() and task.exception():
                    _LOGGER.error(
                        "Matic pairing stopped unexpectedly", exc_info=task.exception()
                    )
                return self.async_abort(reason="pairing_session_expired")
            self._pairing_task.result()
            return self._pairing_result
        finally:
            keep_reset_form = (
                self._pairing_result is not None
                and self._pairing_result.get("step_id") == "reset_bond"
            )
            keep_reset_budget = (
                self._pairing_result is not None
                and self._pairing_result.get("type") is FlowResultType.FORM
            )
            if self._pairing_checkpoint_task is not None:
                self._pairing_checkpoint_task.cancel()
            if self._passkey_exchange is not None:
                self._passkey_exchange.cancel()
            self._pairing_task = None
            self._pairing_checkpoint_task = None
            self._passkey_exchange = None
            self._pairing_result = None
            self._pairing_retry_note = None
            if not keep_reset_form:
                self._reset_bond_path = None
                self._bond_recovery_candidates.clear()
            if not keep_reset_budget:
                self._reset_bond_paths.clear()
            self._pairing_ui_progress = False
            self._pairing_stage = "wait_for_pairing"

    async def async_step_import_credential(
        self, user_input: dict[str, Any] | None = None
    ) -> config_entries.ConfigFlowResult:
        """Validate a pasted robot credential over the LAN, then save it.

        The credential has exactly the storage form the Bluetooth flow writes:
        a base64-encoded BotToken protobuf. Parsing and the live checks reuse
        HermesCredential and the pinned TLS client, so an entry built from an
        import matches a paired one, minus the Bluetooth address and with
        ``pairing_method`` recording the import.
        """
        if self._flow_removed or self._import_mode is None:
            # Only a pairing form that offered the import opens this step.
            return self.async_abort(reason="pairing_session_expired")
        if user_input is None:
            return self._show_import_form()
        value = str(user_input.get(CONF_HERMES_CREDENTIAL, "")).strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
            value = value[1:-1].strip()
        if value[:7].lower() == "bearer:":
            value = value[7:].strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
            value = value[1:-1].strip()
        try:
            credential = HermesCredential.from_storage(value)
        except ValueError:
            return self._show_import_form(
                {CONF_HERMES_CREDENTIAL: "malformed_credential"}
            )
        if self._import_task is not None:
            # A duplicate request must not cancel the owning request's work or
            # give Core a second terminal result while it is adding the entry.
            task = self._import_task
            await asyncio.wait((task,))
            try:
                result = task.result()
            except AbortFlow:
                pass
            else:
                if result["type"] is FlowResultType.FORM:
                    return result
            await self._import_flow_removed.wait()
            return self.async_abort(reason="pairing_session_expired")
        if self._import_mode == "reauth":
            operation = self._async_import_reauth(credential)
        elif self._import_mode == "recover":
            operation = self._async_import_recover(credential)
        else:
            operation = self._async_import_setup(credential)
        task = asyncio.create_task(operation)
        self._import_task = task
        terminal = False
        try:
            result = await task
            terminal = result["type"] is not FlowResultType.FORM
        except AbortFlow:
            terminal = True
            raise
        finally:
            # Retain terminal ownership through Core's awaited entry setup.
            # A refused import releases it so the same form can retry.
            if not terminal and self._import_task is task:
                self._import_task = None
        # A transport may finish an in-flight read while handling cancellation.
        # Do not let that late result commit after the flow owner has removed us.
        self._raise_if_flow_removed()
        return result

    def _raise_if_flow_removed(self) -> None:
        """Fence synchronous commits after flow cancellation or removal."""
        if self._flow_removed:
            raise asyncio.CancelledError

    async def _async_import_setup(
        self, credential: HermesCredential
    ) -> config_entries.ConfigFlowResult:
        """Finish first setup with the imported credential, like a paired one."""
        if self._pairing_data is None:
            return self.async_abort(reason="pairing_session_expired")
        result = await self._async_create_or_error(
            {**self._pairing_data, **imported_credential_data(credential)},
            error_step_id="import_credential",
        )
        if (
            result["type"] is FlowResultType.FORM
            and result.get("step_id") == "import_credential"
        ):
            # Every error keeps the paste field, so the user can try again.
            errors = dict(result.get("errors") or {})
            if errors.get("base") == "invalid_credential":
                errors["base"] = "import_rejected"
            return self._show_import_form(errors)
        return result

    async def _async_import_reauth(
        self, credential: HermesCredential
    ) -> config_entries.ConfigFlowResult:
        """Validate an imported credential against the entry's pinned robot."""
        entry = (
            self._get_reconfigure_entry()
            if self.context.get("source") == config_entries.SOURCE_RECONFIGURE
            else self._get_reauth_entry()
        )
        try:
            await self._async_verify_existing_robot(
                entry.data[CONF_HOST], entry.data[CONF_PORT], entry.data, credential
            )
        except AuthenticationRequiredError:
            return self._show_import_form({"base": "import_rejected"})
        except MaticError as err:
            return self._show_import_form({"base": existing_robot_error(err)})
        self._raise_if_flow_removed()
        await self.async_set_unique_id(entry.unique_id)
        self._raise_if_flow_removed()
        self._abort_if_unique_id_mismatch()
        return self._update_reload_and_abort(
            entry,
            data_updates=imported_credential_data(credential),
            reason="reauth_successful",
        )

    async def _async_import_recover(
        self, credential: HermesCredential
    ) -> config_entries.ConfigFlowResult:
        """Re-pin a reset robot with a pairing made on another device.

        The same checks as Bluetooth recovery run before anything is saved:
        the endpoint presents a Matic-CA certificate for the stored serial and
        hostname, and the pasted credential authenticates on that exact pinned
        endpoint. A reset robot no longer accepts credentials issued before the
        reset, so one it accepts was issued after it, through a passkey bond on
        the other device.
        """
        entry = self._get_reconfigure_entry()
        if self._recovery_address is None:
            return self.async_abort(reason="pairing_session_expired")
        host, port = self._recovery_address
        try:
            fingerprint = await verify_recovered_robot(
                host, port, entry.data, credential
            )
        except AuthenticationRequiredError:
            return self._show_import_form({"base": "import_rejected"})
        except MaticError as err:
            error = recovery_error(err)
        else:
            self._raise_if_flow_removed()
            return self._async_finish_recovery(
                entry,
                host,
                port,
                fingerprint,
                imported_credential_data(credential),
            )
        # Only the robot's refusal is about the pasted pairing; every other
        # failure is about the robot at this address, which the recovery form
        # edits. It still offers the import, so the pairing can be pasted again.
        self._import_mode = None
        return self._show_recovery_form({"base": error})

    @callback
    def _async_finish_recovery(
        self,
        entry: config_entries.ConfigEntry,
        host: str,
        port: int,
        fingerprint: str,
        credential_data: Mapping[str, str],
    ) -> config_entries.ConfigFlowResult:
        """Save the verified pin and credential once, then clear the Repair."""
        self._raise_if_flow_removed()
        result = self._update_reload_and_abort(
            entry,
            data_updates={
                CONF_HOST: host,
                CONF_PORT: port,
                CONF_CERTIFICATE_FINGERPRINT: fingerprint,
                **credential_data,
            },
            reason="identity_recovered",
        )
        result["description_placeholders"] = {"name": entry.title}
        # Core deletes a Repair only when its fix flow creates an entry, and
        # the reloaded session never raised this one: delete it here.
        ir.async_delete_issue(
            self.hass, DOMAIN, f"robot_identity_changed_{entry.entry_id}"
        )
        return result

    async def _async_wait_for_pairing(self) -> None:
        """Watch for the short Matic authorization window and finish setup.

        Expired or rejected codes never end the flow: the loop starts a fresh
        bond so the robot displays a new code, and the dialog re-prompts with
        an explanatory note until the window closes.
        """
        assert self._pairing_data is not None
        last_error: str | None = None
        cannot_connect_count = 0
        try:
            async with asyncio.timeout(PAIRING_TIMEOUT_SECONDS):
                for _attempt in range(PAIRING_ATTEMPTS):
                    self._async_begin_pairing_attempt()
                    if self._discovery_info is not None:
                        self._pairing_data[
                            CONF_HOST
                        ] = await async_select_discovery_host(self._discovery_info)
                    result = await self._async_create_or_error(self._pairing_data)
                    if result["type"] is not FlowResultType.FORM:
                        self._pairing_result = result
                        return
                    if result.get("step_id") == "reset_bond":
                        self._pairing_result = result
                        return
                    error = (result.get("errors") or {})["base"]
                    if error == "bond_reset_failed":
                        self._pairing_result = result
                        return
                    last_error = error
                    self._async_note_code_outcome()
                    if (
                        self._passkey_exchange is not None
                        and self._passkey_exchange.requested
                    ):
                        self._pairing_result = self._show_pairing_form(
                            "pair",
                            {"base": self._pairing_retry_note or "pairing_incomplete"},
                        )
                        return
                    if error == "cannot_connect":
                        cannot_connect_count += 1
                    if error == "bluetooth_unavailable" or (
                        cannot_connect_count >= CANNOT_CONNECT_ATTEMPTS
                    ):
                        self._pairing_result = self._show_pairing_form(
                            "pair", {"base": error}
                        )
                        return
                    if error not in {
                        "cannot_connect",
                        "pairing_incomplete",
                        "robot_not_found",
                    }:
                        self._pairing_result = self.async_abort(reason=error)
                        return
                    await asyncio.sleep(PAIRING_RETRY_SECONDS)
        except TimeoutError:
            pass
        _LOGGER.warning(
            "Matic pairing timed out after %s seconds; last setup result: %s; "
            "Bluetooth detail: %s",
            PAIRING_TIMEOUT_SECONDS,
            last_error or "no completed attempt",
            self._pairing_diagnostic or "no Bluetooth attempt completed",
        )
        self._pairing_result = self._show_pairing_form(
            "pair", {"base": "pairing_timeout"}
        )

    async def _async_wait_for_pairing_checkpoint(self) -> None:
        """Wait until the pairing dialog must change what it shows."""
        assert self._pairing_task is not None
        update_task = asyncio.create_task(self._pairing_update.wait())
        try:
            await asyncio.wait(
                {self._pairing_task, update_task},
                return_when=asyncio.FIRST_COMPLETED,
            )
        finally:
            update_task.cancel()
            await asyncio.gather(update_task, return_exceptions=True)

    async def _async_create_or_error(
        self, data: dict[str, Any], *, error_step_id: str = "pair"
    ) -> config_entries.ConfigFlowResult:
        """Verify the robot, pair over Bluetooth when needed, and create the entry."""
        host = data[CONF_HOST]
        port = data[CONF_PORT]
        credential_value = data.get(CONF_HERMES_CREDENTIAL)
        bluetooth_address = data.get(CONF_BLUETOOTH_ADDRESS)
        # A credential in ``data`` was imported or issued over Bluetooth by a
        # retry below; each caller names which, and Bluetooth is the default.
        pairing_method = data.get(CONF_PAIRING_METHOD, PAIRING_METHOD_BLUETOOTH)
        try:
            credential = (
                HermesCredential.from_storage(credential_value)
                if credential_value
                else None
            )
        except ValueError:
            return self.async_show_form(
                step_id=error_step_id, errors={"base": "invalid_credential"}
            )
        try:
            _LOGGER.debug("Validating the discovered Hermes endpoint")
            certificate = await async_fetch_peer_certificate(host, port)
            identity = validate_certificate(
                certificate,
                expected_hostname=data.get(CONF_HOSTNAME),
                expected_serial=self._discovered_serial,
            )
            needs_bluetooth_credential = False
            async with MaticHermesClient(
                host,
                port,
                hostname=identity.hostname,
                serial_number=identity.serial_number,
                certificate_fingerprint=identity.fingerprint,
                credential=credential,
            ) as client:
                info = await client.async_get_info()
                _LOGGER.debug(
                    "Verified endpoint; authentication required: %s",
                    info.requires_auth,
                )
                needs_bluetooth_credential = info.requires_auth and credential is None
            if needs_bluetooth_credential:
                grant = await self._async_request_credential()
                credential = grant.credential
                bluetooth_address = grant.address
                pairing_method = PAIRING_METHOD_BLUETOOTH
            if credential is not None:
                async with MaticHermesClient(
                    host,
                    port,
                    hostname=identity.hostname,
                    serial_number=identity.serial_number,
                    certificate_fingerprint=identity.fingerprint,
                    credential=credential,
                ) as authenticated_client:
                    info = await authenticated_client.async_get_info()
        except AuthenticationRequiredError:
            if credential is not None:
                return self.async_show_form(
                    step_id=error_step_id, errors={"base": "invalid_credential"}
                )
            try:
                grant = await self._async_request_credential()
            except MaticError as err:
                return self._pairing_error_result(err, host, port, identity)
            retry_data = {**data, **bluetooth_credential_data(grant)}
            return await self._async_create_or_error(retry_data)
        except CannotConnectError:
            return self.async_show_form(
                step_id=error_step_id, errors={"base": "cannot_connect"}
            )
        except CertificateMismatchError, InvalidRobotCertificateError:
            return self.async_show_form(
                step_id=error_step_id, errors={"base": "invalid_certificate"}
            )
        except PAIRING_ERRORS as err:
            return self._pairing_error_result(err, host, port, identity)
        except MaticError as err:
            _LOGGER.warning("Matic setup could not verify the robot: %s", err)
            return self.async_show_form(
                step_id=error_step_id, errors={"base": "cannot_connect"}
            )

        if (
            info.serial_number != identity.serial_number
            or info.hostname.rstrip(".") != identity.hostname.rstrip(".")
            or (self._discovered_serial or info.serial_number) != info.serial_number
        ):
            return self.async_show_form(
                step_id=error_step_id, errors={"base": "invalid_certificate"}
            )
        self._raise_if_flow_removed()
        if not self._discovered_serial:
            await self.async_set_unique_id(info.serial_number)
        self._raise_if_flow_removed()
        configured_updates = {CONF_HOST: host, CONF_PORT: port}
        if credential is not None:
            configured_updates[CONF_HERMES_CREDENTIAL] = credential.to_storage()
            configured_updates[CONF_PAIRING_METHOD] = pairing_method
        if bluetooth_address is not None:
            # Saved only after the credential this robot issued authenticated
            # above, so the address is bound to this robot's serial number.
            configured_updates[CONF_BLUETOOTH_ADDRESS] = bluetooth_address
        self._abort_if_configured_with_updates(configured_updates)
        entry_data = {
            CONF_HOST: host,
            CONF_PORT: port,
            CONF_HOSTNAME: info.hostname,
            CONF_SERIAL_NUMBER: info.serial_number,
            CONF_CERTIFICATE_FINGERPRINT: identity.fingerprint,
        }
        if credential is not None:
            entry_data[CONF_HERMES_CREDENTIAL] = credential.to_storage()
            entry_data[CONF_PAIRING_METHOD] = pairing_method
        if bluetooth_address is not None:
            entry_data[CONF_BLUETOOTH_ADDRESS] = bluetooth_address
        return self.async_create_entry(
            title=info.name or fallback_robot_name(info.hostname),
            data=entry_data,
        )

    async def _async_request_credential(
        self,
    ) -> BluetoothCredentialGrant:
        """Request a robot-issued credential for first setup over Bluetooth."""
        _LOGGER.debug("Requesting a robot-issued Bluetooth credential")
        grant = await async_request_bluetooth_credential(
            self.hass,
            self._pairing_user_id,
            self._passkey_exchange,
            stage_callback=self._async_set_pairing_stage,
            excluded_addresses=self._other_bluetooth_addresses(None),
            reset_bond_paths=self._reset_bond_paths,
            reset_bond_path=self._reset_bond_path,
        )
        grant = self._require_selected_grant_address(grant)
        _LOGGER.debug("Received a robot-issued Bluetooth credential")
        return grant

    def _pairing_error_result(
        self,
        err: MaticError,
        host: str,
        port: int,
        identity: PeerIdentity,
    ) -> config_entries.ConfigFlowResult:
        """Map a Bluetooth pairing failure to its recovery form."""
        self._pairing_diagnostic = str(err)
        if isinstance(err, BluetoothBondRecoveryRequiredError):
            self._bond_recovery_candidates = err.candidates
            return self._show_bond_recovery()
        if isinstance(err, BluetoothBondResetFailedError):
            return self._show_pairing_form("pair", {"base": "bond_reset_failed"})
        if isinstance(err, BluetoothPairingUnavailableError):
            _LOGGER.warning("Matic Bluetooth pairing stopped: %s", err)
            error = "bluetooth_unavailable"
        elif isinstance(err, PairingModeRequiredError):
            error = "robot_not_found"
        else:
            error = "pairing_incomplete"
        self._pairing_data = {
            CONF_HOST: host,
            CONF_PORT: port,
            CONF_HOSTNAME: identity.hostname,
        }
        return self._show_pairing_form("pair", {"base": error})

    @callback
    def _async_note_code_outcome(self) -> None:
        """Remember why the last displayed code stopped working."""
        if (exchange := self._passkey_exchange) is None or not exchange.requested:
            return
        self._pairing_retry_note = (
            "pairing_code_rejected" if exchange.submitted else "pairing_code_expired"
        )

    def _other_bluetooth_addresses(self, entry_id: str | None) -> frozenset[str]:
        """Return the Bluetooth addresses recorded by other configured robots."""
        return frozenset(
            entry.data[CONF_BLUETOOTH_ADDRESS]
            for entry in self._async_current_entries(include_ignore=False)
            if entry.entry_id != entry_id and CONF_BLUETOOTH_ADDRESS in entry.data
        )

    def _require_selected_grant_address(
        self, grant: BluetoothCredentialGrant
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

    @abstractmethod
    async def _async_reauth(self) -> None: ...

    @abstractmethod
    async def _async_recover_identity(self) -> None: ...

    @abstractmethod
    async def _async_verify_existing_robot(
        self,
        host: str,
        port: int,
        entry_data: Mapping[str, Any],
        credential: HermesCredential | None,
    ) -> None: ...
