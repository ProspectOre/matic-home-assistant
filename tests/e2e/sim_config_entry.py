"""Config entry data for a robot paired to the local simulator."""

from __future__ import annotations

from homeassistant.const import CONF_HOST, CONF_PORT

from custom_components.matic_robot.client.auth import HermesCredential
from custom_components.matic_robot.const import (
    CONF_CERTIFICATE_FINGERPRINT,
    CONF_HERMES_CREDENTIAL,
    CONF_HOSTNAME,
    CONF_PAIRING_METHOD,
    CONF_SERIAL_NUMBER,
    PAIRING_METHOD_BLUETOOTH,
)

from .hermes_sim import RunningSimulator


def entry_data(
    simulator: RunningSimulator, credential: HermesCredential
) -> dict[str, object]:
    """Return the config entry data produced by a completed pairing."""
    return {
        CONF_HOST: simulator.host,
        CONF_PORT: simulator.port,
        CONF_HOSTNAME: simulator.robot.hostname,
        CONF_SERIAL_NUMBER: simulator.robot.serial_number,
        CONF_CERTIFICATE_FINGERPRINT: simulator.certificate.fingerprint,
        CONF_HERMES_CREDENTIAL: credential.to_storage(),
        CONF_PAIRING_METHOD: PAIRING_METHOD_BLUETOOTH,
    }
