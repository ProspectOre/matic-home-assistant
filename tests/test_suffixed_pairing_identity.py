"""Pairing with robots that issue suffixed user IDs (report #607).

Those robots return the requested UUIDv4 followed by "-" and eight hex
characters, and add field 3, the user's name in the Matic app.
"""

from __future__ import annotations

from base64 import b64encode
from unittest.mock import AsyncMock

import pytest
from homeassistant.data_entry_flow import FlowResultType

from custom_components.matic_robot import bluetooth_pairing
from custom_components.matic_robot.bluetooth_pairing import (
    BluetoothPairingIncompleteError,
    async_request_bluetooth_credential,
)
from custom_components.matic_robot.client.auth import HermesCredential
from custom_components.matic_robot.client.proto.hermes_auth_pb2 import (
    BotToken,
    TokenRequest,
)
from custom_components.matic_robot.const import (
    CONF_HERMES_CREDENTIAL,
    CONF_PAIRING_METHOD,
)
from tests.bluetooth_pairing_fakes import (
    TARGET_PATH,
    TEST_ADDRESS,
    _candidate,
    _credential_client,
    _install_two_robot_home,
)
from tests.config_flow_support import _flow, set_local_adapter
from tests.test_config_flow_import import (
    HOST,
    PORT,
    _drive_setup_import,
    _mock_robot,
)

USER_ID = "40dd38c5-0492-49de-b333-41f16f67471e"
SUFFIXED_USER_ID = f"{USER_ID}-1a2b3c4d"
NAME = b"brave-otter"
OTHER_USER_ID = "dc3b5409-6291-4828-a4dd-34e707ac08ba"


def _issued(user_id: str, *, name: bytes = b"") -> tuple[bytes, bytes]:
    """Return the stored token and the robot's reply, with field 3 if named."""
    token = BotToken(
        hashed_token=b"synthetic-token",
        user=TokenRequest(user_id=user_id).SerializeToString(),
    ).SerializeToString()
    return token, token + (b"\x1a" + bytes([len(name)]) + name if name else b"")


def _robot_replying(monkeypatch, requested: str, reply: bytes) -> None:
    _install_two_robot_home(
        monkeypatch, requested, [_candidate(TEST_ADDRESS, TARGET_PATH, fresh=True)]
    )
    client = _credential_client(requested)
    client.read_gatt_char = AsyncMock(return_value=reply)
    monkeypatch.setattr(
        bluetooth_pairing, "establish_connection", AsyncMock(return_value=client)
    )


async def test_bluetooth_grants_a_suffixed_user(monkeypatch) -> None:
    token, reply = _issued(SUFFIXED_USER_ID, name=NAME)
    _robot_replying(monkeypatch, USER_ID, reply)

    grant = await async_request_bluetooth_credential(object(), USER_ID)

    assert grant.credential.app_id == USER_ID
    assert grant.credential.issued_user_id == SUFFIXED_USER_ID
    # The name field is dropped; the issued user bytes are kept as they came.
    assert grant.credential == HermesCredential.from_bytes(token)


@pytest.mark.parametrize("suffix", ["", "-1a2b3c4d"])
async def test_bluetooth_refuses_a_credential_for_another_app_uuid(
    monkeypatch, suffix: str
) -> None:
    _token, reply = _issued(USER_ID + suffix, name=NAME)
    _robot_replying(monkeypatch, OTHER_USER_ID, reply)

    with pytest.raises(
        BluetoothPairingIncompleteError, match="credential validation failed"
    ):
        await async_request_bluetooth_credential(object(), OTHER_USER_ID)


async def test_import_accepts_a_pasted_reply_with_a_suffixed_user(
    hass, monkeypatch
) -> None:
    set_local_adapter(monkeypatch, False)
    recorder = _mock_robot(monkeypatch)
    flow = _flow(hass)
    flow._pairing_data = {"host": HOST, "port": PORT}
    token, reply = _issued(SUFFIXED_USER_ID, name=NAME)
    stored = b64encode(token).decode("ascii")

    result = await _drive_setup_import(flow, b64encode(reply).decode("ascii"))

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"][CONF_HERMES_CREDENTIAL] == stored
    assert result["data"][CONF_PAIRING_METHOD] == "import"
    # Both live checks authenticate with the user exactly as issued.
    credential = HermesCredential.from_storage(stored)
    assert credential.issued_user_id == SUFFIXED_USER_ID
    assert len(recorder.calls) == 2
    assert all(call["kwargs"]["credential"] == credential for call in recorder.calls)
