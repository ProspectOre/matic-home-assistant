"""The simulated robot's Bluetooth pairing mode.

The simulator serves Hermes over TLS, not Bluetooth. This model stands in for
``async_request_bluetooth_credential`` alone: it asks for the code the robot
shows through the flow's real passkey exchange and, for the right code, issues
a credential the simulated robot then accepts over Hermes. Scanning, the BlueZ
agent, bonds and the GATT exchange are not simulated.
"""

from __future__ import annotations

import asyncio
import struct
from base64 import b64encode
from ipaddress import ip_address
from secrets import token_bytes
from typing import Any
from uuid import UUID

from homeassistant.helpers.service_info.zeroconf import ZeroconfServiceInfo

from custom_components.matic_robot.bluetooth_pairing import (
    BluetoothCredentialGrant,
    BluetoothPairingIncompleteError,
    BluetoothPasskeyCancelledError,
    BluetoothPasskeyExchange,
)
from custom_components.matic_robot.client import HermesCredential
from custom_components.matic_robot.client.proto.hermes_auth_pb2 import (
    BotToken,
    TokenRequest,
)
from custom_components.matic_robot.client.proto.hermes_bot_info_pb2 import (
    BotInformation,
)

from .hermes_sim import RunningSimulator, SimulatedRobot

# A synthetic Bluetooth address from the locally administered range.
ADDRESS = ":".join(("02",) * 6)


def discovery_record(simulator: RunningSimulator) -> ZeroconfServiceInfo:
    """Advertise only the simulated robot at its loopback port."""
    robot = simulator.robot
    advertised = BotInformation(
        serial_number=robot.serial_number,
        name=robot.name,
        hostname=robot.hostname,
        port=simulator.port,
    )
    return ZeroconfServiceInfo(
        ip_address=ip_address(simulator.host),
        ip_addresses=[ip_address(simulator.host)],
        port=simulator.port,
        hostname=f"{robot.hostname}.",
        type="_matic_hermes._tcp.local.",
        name=f"{robot.hostname}._matic_hermes._tcp.local.",
        properties={
            "bot_information": b64encode(advertised.SerializeToString()).decode()
        },
    )


def issue_token(
    robot: SimulatedRobot, user_id: str, *, suffix: str = "", name: bytes = b""
) -> bytes:
    """Return the token characteristic's reply and have ``robot`` accept it.

    Firmware in report #607 appends ``suffix``, "-" and eight hex characters,
    to the requested user ID and adds field 3, the user's ``name`` in the
    Matic app. The robot accepts the reply's user and token fields as bearer.
    """
    token = BotToken(
        user=TokenRequest(user_id=user_id + suffix).SerializeToString(),
        hashed_token=token_bytes(32),
    ).SerializeToString()
    robot.credentials.add(f"Bearer: {b64encode(token).decode('ascii')}")
    return token + (b"\x1a" + bytes([len(name)]) + name if name else b"")


def user_data_app_ids(robot: SimulatedRobot) -> list[str]:
    """Return the app UUID each authorized ``user_data`` write carried."""
    app_ids = []
    for command in robot.commands:
        if command.channel != "user_data" or not command.authorized:
            continue
        # 0a 14 | 12 12 | 09 <high> | 11 <low>: field 1 wraps the UUID words.
        payload = command.payload
        if payload[:5] != b"\x0a\x14\x12\x12\x09" or payload[13] != 0x11:
            raise ValueError("user_data does not start with an app UUID")
        high, _, low = struct.unpack_from("<QBQ", payload, 5)
        app_ids.append(str(UUID(int=(high << 64) | low)))
    return app_ids


class PairingWindow:
    """Matic's Pairing mode: the code on its screen and the bonds it took."""

    def __init__(self, robot: SimulatedRobot, code: str) -> None:
        self.robot = robot
        self.code = code
        self.attempts = 0
        # The user ID each attempt asked for, and how the firmware issues it.
        self.user_ids: list[str] = []
        self.issued_user_suffix = ""
        self.issued_user_name = b""
        self.released = asyncio.Event()
        self._exchange: BluetoothPasskeyExchange | None = None

    @property
    def asked(self) -> bool:
        """Return whether the agent's request for the code reached the flow."""
        return self._exchange is not None and self._exchange.requested

    def expire(self) -> None:
        """Time the shown code out, as BlueZ cancels the agent's request."""
        assert self._exchange is not None
        self._exchange.cancel()

    async def request_credential(
        self,
        hass: Any,
        user_id: str,
        exchange: BluetoothPasskeyExchange,
        stage_callback: Any = None,
        **_bond: Any,
    ) -> BluetoothCredentialGrant:
        """Bond for one attempt and issue a credential for the right code."""
        self.attempts += 1
        self.user_ids.append(user_id)
        self._exchange = exchange
        exchange.begin_candidate()
        # BlueZ asks for the code from its own agent task, as here.
        request = asyncio.ensure_future(exchange.async_request_passkey())
        try:
            await asyncio.wait({request})
            passkey = request.result()
        except BluetoothPasskeyCancelledError as err:
            raise BluetoothPairingIncompleteError("the code timed out") from err
        except asyncio.CancelledError:
            # The dialog was closed while the robot waited for its code; the
            # flow cancels the exchange, which ends the agent's request.
            await asyncio.gather(request, return_exceptions=True)
            self.released.set()
            raise
        exchange.note_answered()
        if f"{passkey:06d}" != self.code:
            raise BluetoothPairingIncompleteError("the robot refused the code")
        reply = issue_token(
            self.robot,
            user_id,
            suffix=self.issued_user_suffix,
            name=self.issued_user_name,
        )
        return BluetoothCredentialGrant(
            HermesCredential.from_bytes(reply),
            address=ADDRESS,
            scoped_pairing=True,
            reused_existing_bond=False,
            passkey_requested=True,
            passkey_submitted=True,
            passkey_answered=True,
        )
