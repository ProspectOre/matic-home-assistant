"""Shared values and identity validation for native config flows."""

from __future__ import annotations

import logging
import ssl
from collections.abc import Mapping
from typing import Any

from .bluetooth_pairing import (
    BluetoothCredentialGrant,
    BluetoothPairingIncompleteError,
    BluetoothPairingResetError,
    BluetoothPairingUnavailableError,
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
from .const import (
    CONF_BLUETOOTH_ADDRESS,
    CONF_HERMES_CREDENTIAL,
    CONF_HOSTNAME,
    CONF_PAIRING_METHOD,
    CONF_SERIAL_NUMBER,
    PAIRING_METHOD_BLUETOOTH,
    PAIRING_METHOD_IMPORT,
)

PAIRING_RETRY_SECONDS = 2
PAIRING_TIMEOUT_SECONDS = 300
PAIRING_ATTEMPTS = PAIRING_TIMEOUT_SECONDS // PAIRING_RETRY_SECONDS
CANNOT_CONNECT_ATTEMPTS = 3
CONF_PASSKEY = "passkey"
CONF_ROBOT_ADDRESS = "robot_address"
CONF_RECOVER_IDENTITY = "recover_identity"
CONF_IMPORT_CREDENTIAL = "import_credential"
IMPORT_HELP_URL = (
    "https://github.com/ProspectOre/matic-home-assistant/"
    "blob/main/docs/hermes-pairing.md#pair-on-another-device"
)
PAIRING_ERRORS = (
    BluetoothPairingIncompleteError,
    BluetoothPairingResetError,
    BluetoothPairingUnavailableError,
    PairingModeRequiredError,
)
RECOVERY_ADDRESS_ERRORS = frozenset({"recover_cannot_connect", "different_robot"})
_LOGGER = logging.getLogger(__name__)


class DifferentRobotError(MaticError):
    """A Matic-CA robot with another serial answered at the recovery address."""


def existing_robot_error(err: MaticError) -> str:
    """Return the form error for a failed check of the robot an entry pins.

    A timeout or a lost connection is a ``CannotConnectError``. Any other
    failure, such as an endpoint that does not implement Handshake, means the
    robot could not be verified, so nothing changes and the user can retry.
    """
    if isinstance(err, AuthenticationRequiredError):
        return "invalid_credential"
    if isinstance(err, CertificateMismatchError):
        return "certificate_changed"
    if isinstance(err, InvalidRobotCertificateError):
        return "invalid_certificate"
    if not isinstance(err, CannotConnectError):
        _LOGGER.warning("Matic could not verify the robot: %s", err)
    return "cannot_connect"


def recovery_error(err: MaticError) -> str:
    """Return the recovery form error for a failed check of a reset robot.

    A changed certificate is what recovery expects, so only one that fails
    the Matic CA or names another hostname is reported, as invalid.
    """
    if isinstance(err, AuthenticationRequiredError):
        return "recover_credential_rejected"
    if isinstance(err, DifferentRobotError):
        return "different_robot"
    if isinstance(err, CertificateMismatchError | InvalidRobotCertificateError):
        return "invalid_certificate"
    if not isinstance(err, CannotConnectError):
        _LOGGER.warning("Matic identity recovery could not verify the robot: %s", err)
    return "recover_cannot_connect"


async def fetch_recovery_certificate(host: str, port: int) -> bytes:
    """Fetch a certificate for identity recovery, naming a failed Matic-CA check.

    The shared fetch reports every OSError as unreachable. Only recovery tells
    the user that a reachable endpoint failed the Matic CA, so the runtime and
    every other flow keep the shared behaviour unchanged.
    """
    try:
        return await async_fetch_peer_certificate(host, port)
    except CannotConnectError as err:
        if isinstance(err.__cause__, ssl.SSLCertVerificationError):
            raise InvalidRobotCertificateError(
                "endpoint certificate is not issued by the Matic CA"
            ) from err
        raise


async def recovery_identity(
    host: str, port: int, entry_data: Mapping[str, Any]
) -> PeerIdentity:
    """Return the endpoint identity bound to the entry's stored serial and hostname.

    No fingerprint is compared: its mismatch is the reason for recovery. The
    serial is compared here, before any expectation, so a different robot is
    named as such; the second validation can then fail only on the hostname.
    """
    certificate = await fetch_recovery_certificate(host, port)
    presented = validate_certificate(certificate)
    if presented.serial_number != entry_data[CONF_SERIAL_NUMBER]:
        raise DifferentRobotError("a robot with another serial number answered")
    return validate_certificate(
        certificate,
        expected_hostname=entry_data[CONF_HOSTNAME],
        expected_serial=entry_data[CONF_SERIAL_NUMBER],
    )


def bluetooth_address_data(grant: BluetoothCredentialGrant) -> dict[str, str]:
    """Return the entry update recording the robot that issued a credential."""
    return {} if grant.address is None else {CONF_BLUETOOTH_ADDRESS: grant.address}


def bluetooth_credential_data(grant: BluetoothCredentialGrant) -> dict[str, str]:
    """Return the entry update saving a credential paired here over Bluetooth."""
    return {
        CONF_HERMES_CREDENTIAL: grant.credential.to_storage(),
        CONF_PAIRING_METHOD: PAIRING_METHOD_BLUETOOTH,
        **bluetooth_address_data(grant),
    }


def imported_credential_data(credential: HermesCredential) -> dict[str, str]:
    """Return the entry update saving a credential paired on another device.

    The import never learns which Bluetooth address issued the credential, so
    any saved address is left as it was; reauth only uses it to prefer a bond.
    """
    return {
        CONF_HERMES_CREDENTIAL: credential.to_storage(),
        CONF_PAIRING_METHOD: PAIRING_METHOD_IMPORT,
    }


async def verify_recovered_robot(
    host: str,
    port: int,
    entry_data: Mapping[str, Any],
    credential: HermesCredential,
) -> str:
    """Return the new pin once the new credential authenticates the stored serial.

    The client is pinned to the certificate fetched here, so its authenticated
    Handshake runs on that exact endpoint; a bare unauthenticated read never
    re-pins.
    """
    identity = await recovery_identity(host, port, entry_data)
    async with MaticHermesClient(
        host,
        port,
        hostname=entry_data[CONF_HOSTNAME],
        serial_number=entry_data[CONF_SERIAL_NUMBER],
        certificate_fingerprint=identity.fingerprint,
        credential=credential,
    ) as client:
        info = await client.async_get_info()
    if info.serial_number != entry_data[CONF_SERIAL_NUMBER]:
        raise InvalidRobotCertificateError("robot serial number changed")
    return identity.fingerprint
