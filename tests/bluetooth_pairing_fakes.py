"""Shared fakes for Bluetooth pairing tests."""

from __future__ import annotations

import sys
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from custom_components.matic_robot import bluetooth_pairing
from custom_components.matic_robot.bluetooth_pairing import (
    HERMES_TOKEN_CHARACTERISTIC,
    BluetoothPairingResetError,
)
from custom_components.matic_robot.client.proto.hermes_auth_pb2 import (
    BotToken,
    TokenRequest,
)

TEST_ADDRESS = ":".join(("AA", "BB", "CC", "DD", "EE", "FF"))

OTHER_ADDRESS = ":".join(("11", "22", "33", "44", "55", "66"))


class _LocalScanner:
    """Minimal directly attached scanner exposed through Home Assistant."""

    def __init__(
        self,
        devices: list[tuple[SimpleNamespace, SimpleNamespace]] | None = None,
        *,
        connectable: bool = True,
        source: str = "local-adapter",
    ) -> None:
        self.connectable = connectable
        self.source = source
        self.devices = {
            device.address: (device, advertisement)
            for device, advertisement in devices or []
        }
        # When this scanner last heard each retained address.
        self.timestamps = dict.fromkeys(self.devices, 10.0)

    @property
    def discovered_device_timestamps(self) -> dict[str, float]:
        return dict(self.timestamps)


class _RemoteScanner(_LocalScanner):
    """Minimal Bluetooth proxy scanner."""


def _advertisement(
    *,
    address: str = TEST_ADDRESS,
    name: str | None = "Matic Robot",
    device_name: str | None = None,
    service_uuids: list[str] | None = None,
    rssi: int = -60,
) -> tuple[SimpleNamespace, SimpleNamespace]:
    device = SimpleNamespace(
        address=address,
        name=name if device_name is None else device_name,
        details={"path": "local"},
    )
    advertisement = SimpleNamespace(
        local_name=name,
        service_uuids=service_uuids or [],
        rssi=rssi,
    )
    return device, advertisement


def _install_bluetooth(monkeypatch, scanners, *, heard=None):
    """Install Bluetooth; ``heard`` holds the (source, address) pairs the scan hears."""
    paths_by_address = {}
    for scanner in scanners:
        for address, (device, advertisement) in scanner.devices.items():
            paths_by_address.setdefault(address, []).append(
                SimpleNamespace(
                    scanner=scanner,
                    ble_device=device,
                    advertisement=advertisement,
                )
            )
    service_infos = []
    for address, paths in paths_by_address.items():
        strongest = max(paths, key=lambda path: path.advertisement.rssi)
        advertisement = strongest.advertisement
        device = strongest.ble_device
        service_infos.append(
            SimpleNamespace(
                address=address,
                name=advertisement.local_name or device.name or address,
                service_uuids=advertisement.service_uuids,
            )
        )
    if heard is None:
        heard = {
            (scanner.source, address)
            for scanner in scanners
            for address in scanner.devices
        }

    async def active_scan(_hass, *, duration):
        del duration
        for scanner in scanners:
            for address in scanner.devices:
                if (scanner.source, address) in heard:
                    scanner.timestamps[address] = (
                        scanner.timestamps.get(address, 10.0) + 1.0
                    )

    scan = AsyncMock(side_effect=active_scan)

    def scanner_devices_by_address(_hass, address, *, connectable):
        del connectable
        return paths_by_address.get(address, [])

    bluetooth = SimpleNamespace(
        BaseHaRemoteScanner=_RemoteScanner,
        async_current_scanners=MagicMock(return_value=scanners),
        async_discovered_service_info=MagicMock(return_value=service_infos),
        async_scanner_devices_by_address=MagicMock(
            side_effect=scanner_devices_by_address
        ),
        async_request_active_scan=scan,
    )
    monkeypatch.setitem(sys.modules, "homeassistant.components.bluetooth", bluetooth)
    return scan


def _credential_client(user_id: str) -> SimpleNamespace:
    return SimpleNamespace(
        is_connected=False,
        services=SimpleNamespace(
            characteristics={
                1: SimpleNamespace(
                    uuid=HERMES_TOKEN_CHARACTERISTIC, properties=["read", "write"]
                )
            }
        ),
        write_gatt_char=AsyncMock(),
        read_gatt_char=AsyncMock(
            return_value=BotToken(
                hashed_token=b"synthetic-token",
                user=TokenRequest(user_id=user_id).SerializeToString(),
            ).SerializeToString()
        ),
    )


TARGET_PATH = "/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF"

OTHER_PATH = "/org/bluez/hci0/dev_11_22_33_44_55_66"


def _candidate(address: str, path: str, *, fresh: bool) -> SimpleNamespace:
    return SimpleNamespace(
        device=SimpleNamespace(address=address, details={"path": path}),
        fresh=fresh,
    )


def _install_two_robot_home(monkeypatch, user_id, discoveries) -> SimpleNamespace:
    """Model BlueZ for a home whose other robot is already paired to the host."""
    home = SimpleNamespace(
        bonded={OTHER_PATH}, contacted=[], removed=[], replace_flags=[]
    )

    async def pair(path, *, replace_existing=False):
        home.replace_flags.append(replace_existing)
        if path in home.bonded and replace_existing:
            home.bonded.discard(path)
            home.removed.append(path)
            raise BluetoothPairingResetError("cleared")
        session.reused_existing_bond = path in home.bonded
        home.bonded.add(path)

    async def has_bond(path):
        return path in home.bonded

    async def remove_bond(path):
        home.bonded.discard(path)
        home.removed.append(path)

    session = SimpleNamespace(
        async_require_connection_agent=AsyncMock(),
        async_pair=pair,
        async_has_bond=has_bond,
        async_remove_bond=remove_bond,
        reused_existing_bond=None,
    )
    home.session = session

    @asynccontextmanager
    async def pairing_agent(address, passkey_exchange=None):
        del passkey_exchange
        yield session

    async def connect(_client_type, device, *_args, **_kwargs):
        home.contacted.append(device.address)
        return _credential_client(user_id)

    monkeypatch.setattr(bluetooth_pairing, "_async_bluez_pairing_agent", pairing_agent)
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_matic_discoveries",
        AsyncMock(return_value=discoveries),
    )
    monkeypatch.setattr(
        bluetooth_pairing, "establish_connection", AsyncMock(side_effect=connect)
    )
    return home


@pytest.fixture(autouse=True)
def mock_bluez_pairing_agent(monkeypatch):
    """Keep credential tests independent from the host's system D-Bus."""

    @asynccontextmanager
    async def pairing_agent(address: str, passkey_exchange=None):
        del address, passkey_exchange
        yield None

    monkeypatch.setattr(bluetooth_pairing, "_async_bluez_pairing_agent", pairing_agent)


def _proxy_heard_while_local_is_stale(monkeypatch) -> None:
    local = _LocalScanner([_advertisement(rssi=-80)], source="local")
    remote = _RemoteScanner([_advertisement(rssi=-30)], source="proxy")
    _install_bluetooth(monkeypatch, [local, remote], heard={("proxy", TEST_ADDRESS)})
