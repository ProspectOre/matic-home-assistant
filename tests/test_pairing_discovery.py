from __future__ import annotations

import asyncio
import errno
import sys
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from custom_components.matic_robot import bluetooth_pairing
from custom_components.matic_robot.bluetooth_pairing import (
    HERMES_TOKEN_CHARACTERISTIC,
    MATIC_BLE_SERVICE_UUID,
    BluetoothAdapterUnavailableError,
    BluetoothPairingIncompleteError,
    BluetoothProxyOnlyError,
    _async_matic_discoveries,
    _is_matic_advertisement,
    async_request_bluetooth_credential,
)
from custom_components.matic_robot.client.exceptions import (
    PairingModeRequiredError,
)
from custom_components.matic_robot.client.proto.hermes_auth_pb2 import (
    BotToken,
    TokenRequest,
)
from tests.bluetooth_pairing_fakes import (
    OTHER_ADDRESS,
    TEST_ADDRESS,
    _advertisement,
    _install_bluetooth,
    _LocalScanner,
    _proxy_heard_while_local_is_stale,
    _RemoteScanner,
)
from tests.bluetooth_pairing_fakes import (
    mock_bluez_pairing_agent as mock_bluez_pairing_agent,
)


async def test_requires_a_local_matic_cache_entry(monkeypatch) -> None:
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_matic_discoveries",
        AsyncMock(return_value=[]),
    )

    with pytest.raises(PairingModeRequiredError):
        await async_request_bluetooth_credential(
            object(), "40dd38c5-0492-49de-b333-41f16f67471e"
        )


async def test_discovery_accepts_an_unchanged_local_cache_entry(monkeypatch) -> None:
    hass = object()
    cached = _advertisement()
    unrelated = _advertisement(
        address=OTHER_ADDRESS,
        name="Other Robot",
        service_uuids=["0000180f-0000-1000-8000-00805f9b34fb"],
    )
    scanner = _LocalScanner([cached, unrelated])
    scan = _install_bluetooth(monkeypatch, [scanner], heard=set())

    result = await _async_matic_discoveries(hass)

    scan.assert_awaited_once_with(
        hass, duration=bluetooth_pairing.BLUETOOTH_ACTIVE_SCAN_SECONDS
    )
    assert [discovery.device.address for discovery in result] == [TEST_ADDRESS]
    assert result[0].fresh is False


async def test_discovery_marks_robots_heard_during_the_scan(monkeypatch) -> None:
    scanner = _LocalScanner(
        [_advertisement(), _advertisement(address=OTHER_ADDRESS, rssi=-30)]
    )
    _install_bluetooth(monkeypatch, [scanner], heard={("local-adapter", TEST_ADDRESS)})

    result = await _async_matic_discoveries(object())

    assert {d.device.address: d.fresh for d in result} == {
        OTHER_ADDRESS: False,
        TEST_ADDRESS: True,
    }


async def test_discovery_marks_a_newly_heard_local_robot_fresh(monkeypatch) -> None:
    scanner = _LocalScanner([_advertisement()])
    del scanner.timestamps[TEST_ADDRESS]
    _install_bluetooth(monkeypatch, [scanner])

    result = await _async_matic_discoveries(object())

    assert [d.fresh for d in result] == [True]


async def test_a_proxy_hearing_matic_does_not_refresh_a_local_entry(
    monkeypatch,
) -> None:
    _proxy_heard_while_local_is_stale(monkeypatch)

    result = await _async_matic_discoveries(object())

    assert [(d.source, d.fresh) for d in result] == [("local", False)]


async def test_replacement_never_unpairs_a_robot_only_a_proxy_heard(
    monkeypatch,
) -> None:
    _proxy_heard_while_local_is_stale(monkeypatch)
    pairing_agent = MagicMock()
    connect = AsyncMock()
    monkeypatch.setattr(bluetooth_pairing, "_async_bluez_pairing_agent", pairing_agent)
    monkeypatch.setattr(bluetooth_pairing, "establish_connection", connect)

    with pytest.raises(PairingModeRequiredError):
        await async_request_bluetooth_credential(
            object(),
            "40dd38c5-0492-49de-b333-41f16f67471e",
            replace_existing_bond=True,
        )

    pairing_agent.assert_not_called()
    connect.assert_not_awaited()


async def test_discovery_uses_bluez_cached_device_name(monkeypatch) -> None:
    scanner = _LocalScanner(
        [_advertisement(name=None, device_name="Robot Matic", service_uuids=[])]
    )
    _install_bluetooth(monkeypatch, [scanner], heard=set())

    result = await _async_matic_discoveries(object())

    assert [discovery.name for discovery in result] == ["Robot Matic"]


async def test_discovery_identifies_service_uuid_without_a_local_name(
    monkeypatch,
) -> None:
    hass = object()
    scanner = _LocalScanner(
        [
            _advertisement(
                name=None,
                service_uuids=[MATIC_BLE_SERVICE_UUID.upper()],
            ),
            _advertisement(
                address=OTHER_ADDRESS,
                name=None,
                service_uuids=["0000180f-0000-1000-8000-00805f9b34fb"],
            ),
        ]
    )
    _install_bluetooth(monkeypatch, [scanner])

    result = await _async_matic_discoveries(hass)

    assert [discovery.device.address for discovery in result] == [TEST_ADDRESS]


async def test_discovery_prefers_service_uuid_then_signal_strength(monkeypatch) -> None:
    scanner = _LocalScanner(
        [
            _advertisement(address=OTHER_ADDRESS, rssi=-30),
            _advertisement(
                address=TEST_ADDRESS,
                name=None,
                service_uuids=[MATIC_BLE_SERVICE_UUID],
                rssi=-80,
            ),
        ]
    )
    _install_bluetooth(monkeypatch, [scanner])

    result = await _async_matic_discoveries(object())

    assert [discovery.device.address for discovery in result] == [
        TEST_ADDRESS,
        OTHER_ADDRESS,
    ]


async def test_discovery_uses_local_path_when_proxy_signal_is_stronger(
    monkeypatch,
) -> None:
    local = _LocalScanner([_advertisement(rssi=-80)], source="local")
    remote = _RemoteScanner([_advertisement(rssi=-30)], source="proxy")
    _install_bluetooth(monkeypatch, [local, remote])

    result = await _async_matic_discoveries(object())

    assert len(result) == 1
    assert result[0].source == "local"


async def test_discovery_does_not_share_identity_between_scanner_paths(
    monkeypatch,
) -> None:
    local = _LocalScanner(
        [
            _advertisement(
                name="Other Robot",
                service_uuids=["0000180f-0000-1000-8000-00805f9b34fb"],
                rssi=-80,
            )
        ],
        source="local",
    )
    remote = _RemoteScanner([_advertisement(rssi=-30)], source="proxy")
    _install_bluetooth(monkeypatch, [local, remote])

    with pytest.raises(BluetoothProxyOnlyError):
        await _async_matic_discoveries(object())


async def test_discovery_reports_proxy_only_visibility(monkeypatch) -> None:
    local = _LocalScanner([])
    remote = _RemoteScanner([_advertisement()], source="proxy")
    _install_bluetooth(monkeypatch, [local, remote])

    with pytest.raises(BluetoothProxyOnlyError):
        await _async_matic_discoveries(object())


async def test_discovery_ignores_stale_proxy_cache_entry(monkeypatch) -> None:
    local = _LocalScanner([])
    remote = _RemoteScanner([_advertisement()], source="proxy")
    _install_bluetooth(monkeypatch, [local, remote], heard=set())

    assert await _async_matic_discoveries(object()) == []


async def test_discovery_ignores_nonconnectable_local_scanners(monkeypatch) -> None:
    local = _LocalScanner([])
    passive = _LocalScanner(
        [_advertisement()], connectable=False, source="passive-local"
    )
    _install_bluetooth(monkeypatch, [local, passive])

    assert await _async_matic_discoveries(object()) == []


async def test_discovery_requires_a_direct_connectable_adapter(monkeypatch) -> None:
    remote = _RemoteScanner([_advertisement()], source="proxy")
    _install_bluetooth(monkeypatch, [remote])

    with pytest.raises(BluetoothAdapterUnavailableError, match="directly attached"):
        await _async_matic_discoveries(object())


@pytest.mark.parametrize(
    "name",
    ["Matic", "Matic Robot", "matic-abc123def", "MATIC 5", "matic.local"],
)
def test_matic_names_are_recognized(name) -> None:
    assert _is_matic_advertisement(SimpleNamespace(name=name, service_uuids=[]))


@pytest.mark.parametrize(
    "name",
    ["Automatic Blinds", "Prismatic Lamp", "Systematic Hub", "Headphones", ""],
)
def test_names_that_merely_embed_matic_are_rejected(name) -> None:
    assert not _is_matic_advertisement(SimpleNamespace(name=name, service_uuids=[]))


def test_service_uuid_recognizes_a_matic_even_with_an_embedded_name() -> None:
    assert _is_matic_advertisement(
        SimpleNamespace(name="Automatic Blinds", service_uuids=[MATIC_BLE_SERVICE_UUID])
    )


async def test_discovery_reports_unavailable_bluetooth_integration(
    monkeypatch,
) -> None:
    hass = object()

    def not_set_up(_hass):
        raise RuntimeError("BluetoothManager has not been set")

    bluetooth = SimpleNamespace(
        BaseHaRemoteScanner=_RemoteScanner,
        async_current_scanners=not_set_up,
    )
    monkeypatch.setitem(sys.modules, "homeassistant.components.bluetooth", bluetooth)

    with pytest.raises(BluetoothAdapterUnavailableError):
        await _async_matic_discoveries(hass)


@pytest.mark.parametrize("fail_on", ["scan", "timestamps", "read", "devices"])
async def test_discovery_reports_bluetooth_unloading_during_the_scan(
    monkeypatch, fail_on
) -> None:
    scan = _install_bluetooth(monkeypatch, [_LocalScanner([_advertisement()])])
    bluetooth = sys.modules["homeassistant.components.bluetooth"]
    unloaded = RuntimeError("BluetoothManager has not been set")
    if fail_on == "scan":
        scan.side_effect = unloaded
    elif fail_on == "timestamps":
        scanners = bluetooth.async_current_scanners.return_value
        bluetooth.async_current_scanners.side_effect = [scanners, scanners, unloaded]
    elif fail_on == "read":
        bluetooth.async_discovered_service_info.side_effect = unloaded
    else:
        bluetooth.async_scanner_devices_by_address.side_effect = unloaded

    with pytest.raises(BluetoothAdapterUnavailableError) as raised:
        await _async_matic_discoveries(object())

    assert raised.value.__cause__ is unloaded


async def test_discovery_never_probes_arbitrary_unnamed_devices(monkeypatch) -> None:
    scanner = _LocalScanner(
        [
            _advertisement(
                address=OTHER_ADDRESS,
                name=None,
                service_uuids=[],
            )
        ]
    )
    _install_bluetooth(monkeypatch, [scanner])

    assert await _async_matic_discoveries(object()) == []


async def test_rejects_credential_for_a_different_user(monkeypatch) -> None:
    requested = "40dd38c5-0492-49de-b333-41f16f67471e"
    returned = "dc3b5409-6291-4828-a4dd-34e707ac08ba"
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
                hashed_token=b"synthetic",
                user=TokenRequest(user_id=returned).SerializeToString(),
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
        bluetooth_pairing, "establish_connection", AsyncMock(return_value=client)
    )

    with pytest.raises(BluetoothPairingIncompleteError, match="request failed"):
        await async_request_bluetooth_credential(object(), requested)

    client.read_gatt_char.assert_awaited_once()


async def test_skips_candidate_without_the_token_characteristic(monkeypatch) -> None:
    client = SimpleNamespace(
        is_connected=False,
        services=SimpleNamespace(characteristics={}),
        write_gatt_char=AsyncMock(),
        read_gatt_char=AsyncMock(),
    )
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_matic_discoveries",
        AsyncMock(
            return_value=[SimpleNamespace(device=SimpleNamespace(address=TEST_ADDRESS))]
        ),
    )
    monkeypatch.setattr(
        bluetooth_pairing, "establish_connection", AsyncMock(return_value=client)
    )

    with pytest.raises(BluetoothPairingIncompleteError, match="request failed"):
        await async_request_bluetooth_credential(
            object(), "40dd38c5-0492-49de-b333-41f16f67471e"
        )

    client.write_gatt_char.assert_not_awaited()
    client.read_gatt_char.assert_not_awaited()


async def test_bounds_a_stalled_bluetooth_connection(monkeypatch) -> None:
    async def stall(*args, **kwargs):
        await asyncio.Event().wait()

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
    monkeypatch.setattr(bluetooth_pairing, "establish_connection", stall)
    monkeypatch.setattr(bluetooth_pairing, "BLUETOOTH_PAIRING_TIMEOUT_SECONDS", 0.001)

    with pytest.raises(BluetoothPairingIncompleteError, match="request failed"):
        await async_request_bluetooth_credential(
            object(), "40dd38c5-0492-49de-b333-41f16f67471e"
        )


async def test_bounds_a_stalled_bluetooth_token_read(monkeypatch) -> None:
    async def stall(*args, **kwargs):
        await asyncio.Event().wait()

    characteristic = SimpleNamespace(
        uuid=HERMES_TOKEN_CHARACTERISTIC,
        properties=["read", "write"],
    )
    client = SimpleNamespace(
        is_connected=False,
        services=SimpleNamespace(characteristics={1: characteristic}),
        write_gatt_char=AsyncMock(),
        read_gatt_char=stall,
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
        bluetooth_pairing, "establish_connection", AsyncMock(return_value=client)
    )
    monkeypatch.setattr(bluetooth_pairing, "BLUETOOTH_PAIRING_TIMEOUT_SECONDS", 0.001)

    with pytest.raises(BluetoothPairingIncompleteError, match="request failed"):
        await async_request_bluetooth_credential(
            object(), "40dd38c5-0492-49de-b333-41f16f67471e"
        )


async def test_stage_callback_narrates_search_and_connection(monkeypatch) -> None:
    stages = []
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
        AsyncMock(side_effect=OSError(errno.EIO, "temporary failure")),
    )

    with pytest.raises(BluetoothPairingIncompleteError):
        await async_request_bluetooth_credential(
            object(),
            "40dd38c5-0492-49de-b333-41f16f67471e",
            stage_callback=stages.append,
        )

    assert stages == ["searching", "connecting"]


async def test_missing_token_characteristic_clears_stale_service_cache(
    monkeypatch,
) -> None:
    client = SimpleNamespace(
        is_connected=False,
        services=SimpleNamespace(characteristics={}),
        write_gatt_char=AsyncMock(),
        read_gatt_char=AsyncMock(),
        clear_cache=AsyncMock(),
    )
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_matic_discoveries",
        AsyncMock(
            return_value=[SimpleNamespace(device=SimpleNamespace(address=TEST_ADDRESS))]
        ),
    )
    monkeypatch.setattr(
        bluetooth_pairing, "establish_connection", AsyncMock(return_value=client)
    )

    with pytest.raises(BluetoothPairingIncompleteError, match="request failed"):
        await async_request_bluetooth_credential(
            object(), "40dd38c5-0492-49de-b333-41f16f67471e"
        )

    client.clear_cache.assert_awaited_once()


async def test_missing_connection_agent_blocks_gatt_connection(monkeypatch):
    guard = AsyncMock(
        side_effect=BluetoothAdapterUnavailableError("scoped agent unavailable")
    )
    session = SimpleNamespace(async_require_connection_agent=guard)

    @asynccontextmanager
    async def agent(*args):
        yield session

    monkeypatch.setattr(bluetooth_pairing, "_async_bluez_pairing_agent", agent)
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_matic_discoveries",
        AsyncMock(
            return_value=[
                SimpleNamespace(
                    device=SimpleNamespace(
                        address=TEST_ADDRESS,
                        details={"path": "/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF"},
                    )
                )
            ]
        ),
    )
    connection = AsyncMock()
    monkeypatch.setattr(bluetooth_pairing, "establish_connection", connection)
    with pytest.raises(BluetoothAdapterUnavailableError, match="scoped"):
        await async_request_bluetooth_credential(
            object(), "40dd38c5-0492-49de-b333-41f16f67471e"
        )
    connection.assert_not_awaited()
