from __future__ import annotations

import errno
import sys
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from bleak.exc import BleakDBusError
from bleak_retry_connector import BleakConnectionError

from custom_components.matic_robot import bluetooth_pairing
from custom_components.matic_robot.bluetooth_pairing import (
    HERMES_TOKEN_CHARACTERISTIC,
    MATIC_BLE_SERVICE_UUID,
    BluetoothAdapterUnavailableError,
    BluetoothPairingIncompleteError,
    BluetoothPasskeyExchange,
    _async_bluez_pairing_agent,
    async_request_bluetooth_credential,
)
from custom_components.matic_robot.client.exceptions import (
    PairingModeRequiredError,
)
from custom_components.matic_robot.client.proto.hermes_auth_pb2 import (
    BotToken,
    TokenRequest,
)
from tests.bluetooth_pairing_fakes import TEST_ADDRESS
from tests.bluetooth_pairing_fakes import (
    mock_bluez_pairing_agent as mock_bluez_pairing_agent,
)


async def test_pairing_agent_is_skipped_off_linux(monkeypatch) -> None:
    monkeypatch.setattr(bluetooth_pairing.sys, "platform", "darwin")

    async with _async_bluez_pairing_agent(TEST_ADDRESS) as session:
        assert session is None


async def test_pairing_agent_reports_missing_bluez_support(monkeypatch) -> None:
    monkeypatch.setattr(bluetooth_pairing.sys, "platform", "linux")
    monkeypatch.setitem(sys.modules, "custom_components.matic_robot.bluez_agent", None)

    with pytest.raises(BluetoothAdapterUnavailableError, match="support"):
        async with _async_bluez_pairing_agent(TEST_ADDRESS):
            pass


async def test_pairing_agent_reports_rejected_registration(monkeypatch) -> None:
    monkeypatch.setattr(bluetooth_pairing.sys, "platform", "linux")

    @asynccontextmanager
    async def bluez_agent(address, passkey_exchange=None):
        del address, passkey_exchange
        yield None

    monkeypatch.setitem(
        sys.modules,
        "custom_components.matic_robot.bluez_agent",
        SimpleNamespace(async_bluez_pairing_agent=bluez_agent),
    )

    with pytest.raises(BluetoothAdapterUnavailableError, match="rejected"):
        async with _async_bluez_pairing_agent(TEST_ADDRESS):
            pass


async def test_pairing_agent_scopes_bluez_to_the_matic_address(monkeypatch) -> None:
    monkeypatch.setattr(bluetooth_pairing.sys, "platform", "linux")
    calls = []
    bluez_session = object()

    @asynccontextmanager
    async def bluez_agent(address, passkey_exchange=None):
        calls.append((address, passkey_exchange))
        yield bluez_session

    monkeypatch.setitem(
        sys.modules,
        "custom_components.matic_robot.bluez_agent",
        SimpleNamespace(async_bluez_pairing_agent=bluez_agent),
    )
    exchange = BluetoothPasskeyExchange()

    async with _async_bluez_pairing_agent(TEST_ADDRESS, exchange) as session:
        assert session is bluez_session

    assert calls == [(TEST_ADDRESS, exchange)]
    exchange.cancel()


async def test_requests_and_validates_bluetooth_credential(monkeypatch) -> None:
    hass = object()
    user_id = "40dd38c5-0492-49de-b333-41f16f67471e"
    pairing_agent_addresses = []
    pairing_events = []
    pairing_session = SimpleNamespace(
        async_require_connection_agent=AsyncMock(),
        async_pair=AsyncMock(
            side_effect=lambda _path, **_kwargs: pairing_events.append("pair")
        ),
        reused_existing_bond=False,
    )
    monkeypatch.setattr(bluetooth_pairing.sys, "platform", "linux")

    @asynccontextmanager
    async def pairing_agent(address: str, passkey_exchange=None):
        del passkey_exchange
        pairing_agent_addresses.append(address)
        yield pairing_session

    discovery = SimpleNamespace(
        device=SimpleNamespace(
            address=TEST_ADDRESS,
            details={"path": "/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF"},
        ),
        name="",
        service_uuids=[MATIC_BLE_SERVICE_UUID],
    )
    characteristic = SimpleNamespace(
        uuid=HERMES_TOKEN_CHARACTERISTIC,
        properties=["read", "write"],
    )
    client = SimpleNamespace(
        is_connected=True,
        services=SimpleNamespace(characteristics={1: characteristic}),
        unpair=AsyncMock(),
        write_gatt_char=AsyncMock(),
        read_gatt_char=AsyncMock(
            return_value=BotToken(
                hashed_token=b"synthetic-token",
                user=TokenRequest(user_id=user_id).SerializeToString(),
            ).SerializeToString()
        ),
        disconnect=AsyncMock(),
    )
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_matic_discoveries",
        AsyncMock(return_value=[discovery]),
    )
    monkeypatch.setattr(
        bluetooth_pairing,
        "establish_connection",
        AsyncMock(
            side_effect=lambda *_args, **_kwargs: (
                pairing_events.append("connect") or client
            )
        ),
    )
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_bluez_pairing_agent",
        pairing_agent,
    )
    grant = await async_request_bluetooth_credential(hass, user_id)

    assert grant.credential.app_id == user_id
    assert grant.scoped_pairing is True
    assert grant.reused_existing_bond is False
    # No passkey exchange was attached, so the bond is not confirmed fresh.
    assert not grant.fresh_passkey_bond
    assert pairing_agent_addresses == [TEST_ADDRESS]
    assert [
        call.kwargs["pair"]
        for call in bluetooth_pairing.establish_connection.await_args_list
    ] == [False]
    client.unpair.assert_not_awaited()
    pairing_session.async_pair.assert_awaited_once_with(
        "/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF",
        replace_existing=False,
    )
    assert pairing_events == ["connect", "pair"]
    client.write_gatt_char.assert_awaited_once_with(
        HERMES_TOKEN_CHARACTERISTIC,
        TokenRequest(user_id=user_id).SerializeToString(),
        response=True,
    )
    client.disconnect.assert_awaited_once()


async def test_uses_write_without_response_when_characteristic_requires_it(
    monkeypatch,
) -> None:
    user_id = "40dd38c5-0492-49de-b333-41f16f67471e"
    characteristic = SimpleNamespace(
        uuid=HERMES_TOKEN_CHARACTERISTIC,
        properties=["read", "write-without-response"],
    )
    client = SimpleNamespace(
        is_connected=False,
        services=SimpleNamespace(characteristics={1: characteristic}),
        write_gatt_char=AsyncMock(),
        read_gatt_char=AsyncMock(
            return_value=BotToken(
                hashed_token=b"synthetic-token",
                user=TokenRequest(user_id=user_id).SerializeToString(),
            ).SerializeToString()
        ),
    )
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_matic_discoveries",
        AsyncMock(
            return_value=[SimpleNamespace(device=SimpleNamespace(address=TEST_ADDRESS))]
        ),
    )
    monkeypatch.setattr(
        bluetooth_pairing,
        "establish_connection",
        AsyncMock(return_value=client),
    )

    await async_request_bluetooth_credential(object(), user_id)

    client.write_gatt_char.assert_awaited_once_with(
        HERMES_TOKEN_CHARACTERISTIC,
        TokenRequest(user_id=user_id).SerializeToString(),
        response=False,
    )


@pytest.mark.parametrize(
    "disconnect_error",
    [
        BleakConnectionError("link closed"),
        PermissionError("Bluetooth disconnect denied"),
    ],
)
async def test_disconnect_failure_does_not_discard_a_valid_credential(
    monkeypatch, disconnect_error
) -> None:
    user_id = "40dd38c5-0492-49de-b333-41f16f67471e"
    characteristic = SimpleNamespace(
        uuid=HERMES_TOKEN_CHARACTERISTIC,
        properties=["read", "write"],
    )
    client = SimpleNamespace(
        is_connected=True,
        services=SimpleNamespace(characteristics={1: characteristic}),
        write_gatt_char=AsyncMock(),
        read_gatt_char=AsyncMock(
            return_value=BotToken(
                hashed_token=b"synthetic-token",
                user=TokenRequest(user_id=user_id).SerializeToString(),
            ).SerializeToString()
        ),
        disconnect=AsyncMock(side_effect=disconnect_error),
    )
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_matic_discoveries",
        AsyncMock(
            return_value=[SimpleNamespace(device=SimpleNamespace(address=TEST_ADDRESS))]
        ),
    )
    monkeypatch.setattr(
        bluetooth_pairing,
        "establish_connection",
        AsyncMock(return_value=client),
    )

    grant = await async_request_bluetooth_credential(object(), user_id)

    assert grant.credential.app_id == user_id
    client.disconnect.assert_awaited_once_with()


async def test_uses_os_pairing_for_identified_matic(monkeypatch) -> None:
    user_id = "40dd38c5-0492-49de-b333-41f16f67471e"
    characteristic = SimpleNamespace(
        uuid=HERMES_TOKEN_CHARACTERISTIC,
        properties=["read", "write"],
    )
    client = SimpleNamespace(
        is_connected=False,
        services=SimpleNamespace(characteristics={1: characteristic}),
        write_gatt_char=AsyncMock(),
        read_gatt_char=AsyncMock(
            return_value=BotToken(
                hashed_token=b"synthetic-token",
                user=TokenRequest(user_id=user_id).SerializeToString(),
            ).SerializeToString()
        ),
    )
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_matic_discoveries",
        AsyncMock(
            return_value=[
                SimpleNamespace(
                    device=SimpleNamespace(address=TEST_ADDRESS),
                    name="Matic",
                )
            ]
        ),
    )
    monkeypatch.setattr(
        bluetooth_pairing,
        "establish_connection",
        AsyncMock(return_value=client),
    )

    grant = await async_request_bluetooth_credential(object(), user_id)

    assert grant.credential.app_id == user_id
    assert [
        call.kwargs["pair"]
        for call in bluetooth_pairing.establish_connection.await_args_list
    ] == [True]


async def test_reports_an_unusable_bluetooth_adapter(monkeypatch) -> None:
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_matic_discoveries",
        AsyncMock(
            return_value=[
                SimpleNamespace(
                    device=SimpleNamespace(address=TEST_ADDRESS),
                    name="Matic",
                )
            ]
        ),
    )
    monkeypatch.setattr(
        bluetooth_pairing,
        "establish_connection",
        AsyncMock(
            side_effect=BleakDBusError(
                "org.bluez.Error.NotReady", ["Resource Not Ready"]
            )
        ),
    )

    with pytest.raises(BluetoothAdapterUnavailableError):
        await async_request_bluetooth_credential(
            object(), "40dd38c5-0492-49de-b333-41f16f67471e"
        )


@pytest.mark.parametrize(
    "adapter_error",
    [
        PermissionError("Bluetooth access denied"),
        OSError(errno.ENODEV, "Bluetooth adapter unavailable"),
    ],
)
async def test_reports_direct_adapter_os_errors(monkeypatch, adapter_error) -> None:
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_matic_discoveries",
        AsyncMock(
            return_value=[
                SimpleNamespace(
                    device=SimpleNamespace(address=TEST_ADDRESS),
                    name="Matic",
                )
            ]
        ),
    )
    monkeypatch.setattr(
        bluetooth_pairing,
        "establish_connection",
        AsyncMock(side_effect=adapter_error),
    )

    with pytest.raises(BluetoothAdapterUnavailableError):
        await async_request_bluetooth_credential(
            object(), "40dd38c5-0492-49de-b333-41f16f67471e"
        )


async def test_reports_pairing_agent_permission_error(monkeypatch) -> None:
    @asynccontextmanager
    async def pairing_agent(address: str, passkey_exchange=None):
        del address, passkey_exchange
        raise PermissionError("System D-Bus access denied")
        yield None  # pragma: no cover

    monkeypatch.setattr(bluetooth_pairing, "_async_bluez_pairing_agent", pairing_agent)
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_matic_discoveries",
        AsyncMock(
            return_value=[SimpleNamespace(device=SimpleNamespace(address=TEST_ADDRESS))]
        ),
    )

    with pytest.raises(BluetoothAdapterUnavailableError):
        await async_request_bluetooth_credential(
            object(), "40dd38c5-0492-49de-b333-41f16f67471e"
        )


async def test_reports_adapter_scan_permission_error(monkeypatch) -> None:
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_matic_discoveries",
        AsyncMock(side_effect=PermissionError("Bluetooth access denied")),
    )

    with pytest.raises(BluetoothAdapterUnavailableError, match="cannot scan"):
        await async_request_bluetooth_credential(
            object(), "40dd38c5-0492-49de-b333-41f16f67471e"
        )


async def test_generic_scan_os_error_remains_retryable(monkeypatch) -> None:
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_matic_discoveries",
        AsyncMock(side_effect=OSError(errno.EIO, "temporary scan failure")),
    )

    with pytest.raises(PairingModeRequiredError, match="discovery failed"):
        await async_request_bluetooth_credential(
            object(), "40dd38c5-0492-49de-b333-41f16f67471e"
        )


@pytest.mark.parametrize(
    "connection_error",
    [
        BleakConnectionError("[org.bluez.Error.Failed] Input/output error"),
        OSError(errno.EIO, "temporary Bluetooth connection failure"),
    ],
)
async def test_generic_connection_failure_remains_retryable(
    monkeypatch, connection_error
) -> None:
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_matic_discoveries",
        AsyncMock(
            return_value=[
                SimpleNamespace(
                    device=SimpleNamespace(address=TEST_ADDRESS),
                    name="Matic",
                )
            ]
        ),
    )
    monkeypatch.setattr(
        bluetooth_pairing,
        "establish_connection",
        AsyncMock(side_effect=connection_error),
    )

    with pytest.raises(BluetoothPairingIncompleteError) as exc_info:
        await async_request_bluetooth_credential(
            object(), "40dd38c5-0492-49de-b333-41f16f67471e"
        )

    assert "Bluetooth connection failed" in str(exc_info.value)
    assert TEST_ADDRESS not in str(exc_info.value)
