"""Synthetic address helpers shared by config-flow test modules."""

from ipaddress import ip_address
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

from homeassistant.helpers.service_info.zeroconf import ZeroconfServiceInfo

from custom_components.matic_robot.bluetooth_pairing import BluetoothCredentialGrant
from custom_components.matic_robot.client.auth import HermesCredential
from custom_components.matic_robot.client.models import RobotInfo
from custom_components.matic_robot.client.proto.hermes_auth_pb2 import TokenRequest
from custom_components.matic_robot.config_flow import MaticRobotConfigFlow
from custom_components.matic_robot.const import (
    CONF_CERTIFICATE_FINGERPRINT,
    CONF_HERMES_CREDENTIAL,
    CONF_HOSTNAME,
    CONF_SERIAL_NUMBER,
)

TEST_CREDENTIAL = HermesCredential(
    b"synthetic-token",
    TokenRequest(user_id="40dd38c5-0492-49de-b333-41f16f67471e").SerializeToString(),
)
TEST_GRANT = BluetoothCredentialGrant(TEST_CREDENTIAL)
TEST_BLUETOOTH_ADDRESS = ":".join(("02",) * 6)
ENTRY_DATA = {
    "host": "192.0.2.1",
    "port": 16320,
    CONF_HOSTNAME: "robot.invalid",
    CONF_SERIAL_NUMBER: "synthetic",
    CONF_CERTIFICATE_FINGERPRINT: "00" * 32,
    CONF_HERMES_CREDENTIAL: TEST_CREDENTIAL.to_storage(),
}


def _info(*, requires_auth: bool = False, serial: str = "synthetic") -> RobotInfo:
    """Return a synthetic robot identity for config-flow tests."""
    return RobotInfo(
        serial,
        "Test Robot",
        "robot.invalid",
        16320,
        "192.0.2.1",
        "2001:db8::1",
        True,
        requires_auth,
        requires_auth,
        "test-hardware",
    )


class _ClientContext:
    """Client context manager with a stable synthetic info response."""

    def __init__(self, info: RobotInfo) -> None:
        self._client = SimpleNamespace(async_get_info=AsyncMock(return_value=info))
        self.exited = False

    async def __aenter__(self):
        return self._client

    async def __aexit__(self, *args):
        self.exited = True
        return None


def _flow(hass) -> MaticRobotConfigFlow:
    """Return a direct config flow with synthetic Home Assistant callbacks."""
    flow = MaticRobotConfigFlow()
    flow.hass = hass
    flow.context = {}
    flow.async_set_unique_id = AsyncMock()
    flow._abort_if_unique_id_configured = MagicMock()
    flow._abort_if_unique_id_mismatch = MagicMock()
    return flow


def _discovery_info(
    address: str = "192.0.2.1", hostname: str = "robot.local."
) -> ZeroconfServiceInfo:
    return ZeroconfServiceInfo(
        ip_address=ip_address(address),
        ip_addresses=[ip_address(address)],
        port=16320,
        hostname=hostname,
        type="_matic_hermes._tcp.local.",
        name=f"{hostname}_matic_hermes._tcp.local.",
        properties={},
    )


def set_local_adapter(monkeypatch, present: bool) -> None:
    """Patch every config-flow layer that checks host Bluetooth access."""
    from custom_components.matic_robot import (
        config_flow,
        config_flow_pairing,
        config_flow_recovery,
    )

    for module in (
        config_flow,
        config_flow_pairing,
        config_flow_recovery,
    ):
        monkeypatch.setattr(
            module, "async_has_local_bluetooth_adapter", lambda _hass: present
        )
