from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from bleak.exc import BleakDBusError, BleakGATTProtocolError

from custom_components.matic_robot import bluetooth_pairing
from custom_components.matic_robot.bluetooth_pairing import (
    HERMES_TOKEN_CHARACTERISTIC,
    BluetoothBondRecoveryRequiredError,
    BluetoothBondResetFailedError,
    BluetoothPairingIncompleteError,
    BluetoothPairingResetError,
    BluetoothPairingUnavailableError,
    async_request_bluetooth_credential,
)
from custom_components.matic_robot.client.proto.hermes_auth_pb2 import (
    BotToken,
    TokenRequest,
)
from tests.bluetooth_pairing_fakes import (
    OTHER_ADDRESS,
    TARGET_PATH,
    TEST_ADDRESS,
    _candidate,
    _credential_client,
    _install_two_robot_home,
)


@pytest.mark.parametrize("code", [0x05, 0x08, 0x0C, 0x0F])
@pytest.mark.parametrize("outcome", ["success", "repeated", "remove_failure", "cancel"])
async def test_stale_bond_recovery_is_scoped_and_bounded(
    monkeypatch, caplog, code, outcome
) -> None:
    path = "/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF"
    user_id = "40dd38c5-0492-49de-b333-41f16f67471e"
    candidate = SimpleNamespace(
        device=SimpleNamespace(address=TEST_ADDRESS, details={"path": path}),
        fresh=True,
    )
    other = SimpleNamespace(device=SimpleNamespace(address=OTHER_ADDRESS))
    discover = AsyncMock(return_value=[candidate, other])
    monkeypatch.setattr(bluetooth_pairing, "_async_matic_discoveries", discover)
    bond_exists = True

    async def has_bond(_device_path):
        return bond_exists

    session = SimpleNamespace(
        reused_existing_bond=True,
        async_require_connection_agent=AsyncMock(),
        async_has_bond=has_bond,
    )

    async def remove(device_path):
        nonlocal bond_exists
        assert device_path == path
        assert not connect.await_count
        if outcome == "remove_failure":
            raise BleakDBusError("org.bluez.Error.Failed", "synthetic")
        if outcome == "cancel":
            raise asyncio.CancelledError
        bond_exists = False

    async def pair(_device_path, **_kwargs):
        session.reused_existing_bond = False

    session.async_pair = AsyncMock(side_effect=pair)
    session.async_remove_bond = AsyncMock(side_effect=remove)
    addresses = []

    @asynccontextmanager
    async def agent(address, exchange):
        addresses.append(address)
        yield session

    monkeypatch.setattr(bluetooth_pairing, "_async_bluez_pairing_agent", agent)
    client = SimpleNamespace(
        is_connected=True,
        services=SimpleNamespace(
            characteristics={
                1: SimpleNamespace(
                    uuid=HERMES_TOKEN_CHARACTERISTIC, properties=["write"]
                )
            }
        ),
        write_gatt_char=AsyncMock(side_effect=BleakGATTProtocolError(code)),
        read_gatt_char=AsyncMock(
            return_value=BotToken(
                hashed_token=b"synthetic-token",
                user=TokenRequest(user_id=user_id).SerializeToString(),
            ).SerializeToString()
        ),
        disconnect=AsyncMock(),
    )
    connect = AsyncMock(return_value=client)
    client.disconnect.side_effect = lambda: setattr(client, "is_connected", False)
    monkeypatch.setattr(bluetooth_pairing, "establish_connection", connect)
    budget = set()
    expected = {
        "remove_failure": BluetoothPairingUnavailableError,
        "cancel": asyncio.CancelledError,
    }.get(outcome, BluetoothPairingResetError)
    if outcome == "remove_failure":
        discover.return_value = [candidate]
    with pytest.raises(expected):
        await async_request_bluetooth_credential(
            object(), user_id, reset_bond_paths=budget, reset_bond_path=path
        )
    assert budget == {path}
    if outcome == "remove_failure":
        assert "selected Bluetooth bond recovery failed" in caplog.text
        assert TEST_ADDRESS not in caplog.text
    assert addresses == [TEST_ADDRESS]
    assert connect.await_count == 0
    client.disconnect.assert_not_awaited()
    client.read_gatt_char.assert_not_awaited()

    discover.return_value = [candidate]
    if outcome == "success":
        client.write_gatt_char.side_effect = None
        grant = await async_request_bluetooth_credential(
            object(), user_id, reset_bond_paths=budget, reset_bond_path=path
        )
        assert grant.credential.app_id == user_id
    elif outcome in {"remove_failure", "cancel"}:
        with pytest.raises(BluetoothBondResetFailedError, match="single reset attempt"):
            await async_request_bluetooth_credential(
                object(), user_id, reset_bond_paths=budget, reset_bond_path=path
            )
    else:
        with pytest.raises(BluetoothPairingIncompleteError, match=f"ATT=0x{code:02x}"):
            await async_request_bluetooth_credential(
                object(), user_id, reset_bond_paths=budget, reset_bond_path=path
            )
    assert discover.await_count == 2
    if outcome in {"remove_failure", "cancel"}:
        assert connect.await_count == 0
        client.disconnect.assert_not_awaited()
    else:
        assert connect.await_count == 1
        client.disconnect.assert_awaited_once()
    session.async_remove_bond.assert_awaited_once_with(path)


@pytest.mark.parametrize(
    ("code", "reused", "budget", "native"),
    [
        (0x0E, True, set(), True),
        (0x03, True, set(), True),
        (0x05, False, set(), True),
        (0x05, True, None, True),
        (0x05, True, set(), False),
    ],
)
async def test_unrelated_protocol_errors_do_not_reset_bonds(
    monkeypatch, code, reused, budget, native
) -> None:
    session = SimpleNamespace(
        async_require_connection_agent=AsyncMock(),
        reused_existing_bond=reused,
        async_pair=AsyncMock(),
        async_remove_bond=AsyncMock(),
        async_has_bond=AsyncMock(return_value=False),
    )

    @asynccontextmanager
    async def agent(*args):
        yield session if native else None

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
                    ),
                    fresh=True,
                )
            ]
        ),
    )
    client = SimpleNamespace(
        is_connected=False,
        services=SimpleNamespace(
            characteristics={
                1: SimpleNamespace(
                    uuid=HERMES_TOKEN_CHARACTERISTIC, properties=["write"]
                )
            }
        ),
        write_gatt_char=AsyncMock(side_effect=BleakGATTProtocolError(code)),
    )
    monkeypatch.setattr(
        bluetooth_pairing, "establish_connection", AsyncMock(return_value=client)
    )
    match = (
        "existing Bluetooth bond"
        if reused and native and budget is not None
        else f"ATT=0x{code:02x}"
    )
    with pytest.raises(BluetoothPairingIncompleteError, match=match) as exc:
        await async_request_bluetooth_credential(
            object(), "synthetic-user", reset_bond_paths=budget
        )
    assert not any(
        call.kwargs["replace_existing"] for call in session.async_pair.await_args_list
    )
    session.async_remove_bond.assert_not_awaited()
    if reused and native and budget is not None:
        assert isinstance(exc.value, BluetoothBondRecoveryRequiredError)
        assert len(exc.value.candidates) == 1


@pytest.mark.parametrize("healthy_last", [False, True])
async def test_multiple_robots_require_selection_only_if_all_fail(
    monkeypatch, caplog, healthy_last
) -> None:
    user_id = "40dd38c5-0492-49de-b333-41f16f67471e"
    paths = [
        "/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF",
        "/org/bluez/hci0/dev_11_22_33_44_55_66",
    ]
    discoveries = [
        SimpleNamespace(
            device=SimpleNamespace(
                address=address, name="Synthetic Matic", details={"path": path}
            ),
            fresh=True,
        )
        for address, path in zip([TEST_ADDRESS, OTHER_ADDRESS], paths, strict=True)
    ]
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_matic_discoveries",
        AsyncMock(return_value=discoveries),
    )
    sessions = []

    @asynccontextmanager
    async def agent(*args):
        session = SimpleNamespace(
            async_require_connection_agent=AsyncMock(),
            reused_existing_bond=True,
            async_pair=AsyncMock(),
            async_remove_bond=AsyncMock(),
            async_has_bond=AsyncMock(return_value=False),
        )
        sessions.append(session)
        yield session

    monkeypatch.setattr(bluetooth_pairing, "_async_bluez_pairing_agent", agent)
    clients = [
        SimpleNamespace(
            is_connected=False,
            services=SimpleNamespace(
                characteristics={
                    1: SimpleNamespace(
                        uuid=HERMES_TOKEN_CHARACTERISTIC, properties=["write"]
                    )
                }
            ),
            write_gatt_char=AsyncMock(
                side_effect=None
                if index == 1 and healthy_last
                else BleakGATTProtocolError(0x0E)
            ),
            read_gatt_char=AsyncMock(
                return_value=BotToken(
                    hashed_token=b"synthetic-token",
                    user=TokenRequest(user_id=user_id).SerializeToString(),
                ).SerializeToString()
            ),
        )
        for index in range(2)
    ]
    connect = AsyncMock(side_effect=clients)
    monkeypatch.setattr(bluetooth_pairing, "establish_connection", connect)
    budget = set()
    if healthy_last:
        grant = await async_request_bluetooth_credential(
            object(), user_id, reset_bond_paths=budget
        )
        assert grant.credential.app_id == user_id
    else:
        with pytest.raises(BluetoothBondRecoveryRequiredError) as exc:
            await async_request_bluetooth_credential(
                object(), user_id, reset_bond_paths=budget
            )
        assert set(exc.value.candidates) == set(paths)
        assert "credential request write failed" in caplog.text
        assert TEST_ADDRESS not in caplog.text
        assert OTHER_ADDRESS not in caplog.text
    assert connect.await_count == 2
    assert not budget
    for session in sessions:
        session.async_remove_bond.assert_not_awaited()


async def test_missing_selected_robot_never_falls_back_to_another(monkeypatch) -> None:
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_matic_discoveries",
        AsyncMock(
            return_value=[
                SimpleNamespace(device=SimpleNamespace(address=OTHER_ADDRESS))
            ]
        ),
    )
    connect = AsyncMock()
    monkeypatch.setattr(bluetooth_pairing, "establish_connection", connect)
    with pytest.raises(BluetoothPairingIncompleteError):
        await async_request_bluetooth_credential(
            object(),
            "synthetic-user",
            reset_bond_paths=set(),
            reset_bond_path="/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF",
        )
    connect.assert_not_awaited()


async def test_changed_selected_path_never_removes_or_contacts_other_candidate(
    monkeypatch,
) -> None:
    selected_path = "/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF"
    replacement = SimpleNamespace(
        device=SimpleNamespace(
            address=TEST_ADDRESS,
            details={"path": "/org/bluez/hci1/dev_AA_BB_CC_DD_EE_FF"},
        ),
        fresh=True,
    )
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_matic_discoveries",
        AsyncMock(return_value=[replacement]),
    )
    pairing_agent = MagicMock()
    connect = AsyncMock()
    monkeypatch.setattr(bluetooth_pairing, "_async_bluez_pairing_agent", pairing_agent)
    monkeypatch.setattr(bluetooth_pairing, "establish_connection", connect)

    with pytest.raises(BluetoothPairingIncompleteError):
        await async_request_bluetooth_credential(
            object(),
            "synthetic-user",
            reset_bond_paths=set(),
            reset_bond_path=selected_path,
        )

    pairing_agent.assert_not_called()
    connect.assert_not_awaited()


async def test_selected_path_address_mismatch_is_rejected_inside_agent(
    monkeypatch,
) -> None:
    assert bluetooth_pairing._bluez_path_address("/org/bluez/hci0/dev_invalid") is None
    path = TARGET_PATH
    discovery = _candidate(OTHER_ADDRESS, path, fresh=True)
    session = SimpleNamespace(
        async_require_connection_agent=AsyncMock(),
        async_has_bond=AsyncMock(return_value=False),
        async_remove_bond=AsyncMock(),
    )

    @asynccontextmanager
    async def agent(*_args):
        yield session

    connect = AsyncMock()
    monkeypatch.setattr(bluetooth_pairing, "_async_bluez_pairing_agent", agent)
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_matic_discoveries",
        AsyncMock(return_value=[discovery]),
    )
    monkeypatch.setattr(bluetooth_pairing, "establish_connection", connect)

    with pytest.raises(BluetoothPairingIncompleteError):
        await async_request_bluetooth_credential(
            object(),
            "synthetic-user",
            reset_bond_paths=set(),
            reset_bond_path=path,
        )

    connect.assert_not_awaited()
    session.async_remove_bond.assert_not_awaited()


@pytest.mark.parametrize("session_mode", ["missing", "still_bonded"])
async def test_selected_bond_reset_requires_a_live_one_time_bluez_session(
    monkeypatch, session_mode
) -> None:
    path = TARGET_PATH
    discovery = _candidate(TEST_ADDRESS, path, fresh=True)
    session = SimpleNamespace(
        async_require_connection_agent=AsyncMock(),
        async_has_bond=AsyncMock(return_value=False),
        async_remove_bond=AsyncMock(),
        async_pair=AsyncMock(),
        reused_existing_bond=True,
    )

    @asynccontextmanager
    async def agent(*_args):
        yield None if session_mode == "missing" else session

    client = SimpleNamespace(is_connected=True, disconnect=AsyncMock())
    connect = AsyncMock(return_value=client)
    monkeypatch.setattr(bluetooth_pairing, "_async_bluez_pairing_agent", agent)
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_matic_discoveries",
        AsyncMock(return_value=[discovery]),
    )
    monkeypatch.setattr(bluetooth_pairing, "establish_connection", connect)
    budget = {path}

    with pytest.raises(BluetoothBondResetFailedError):
        await async_request_bluetooth_credential(
            object(),
            "synthetic-user",
            replace_existing_bond=True,
            reset_bond_paths=budget,
            reset_bond_path=path,
        )

    if session_mode == "missing":
        connect.assert_not_awaited()
    else:
        connect.assert_awaited_once()
        assert session.async_pair.await_count == 1
    assert budget == {path}


@pytest.mark.parametrize("bond_address", [None, TEST_ADDRESS])
async def test_consumed_reset_budget_never_removes_or_contacts_a_paired_device(
    monkeypatch, bond_address
) -> None:
    path = TARGET_PATH
    discovery = _candidate(TEST_ADDRESS, path, fresh=True)
    session = SimpleNamespace(
        async_require_connection_agent=AsyncMock(),
        async_has_bond=AsyncMock(return_value=True),
        async_remove_bond=AsyncMock(),
    )

    @asynccontextmanager
    async def agent(*_args):
        yield session

    connect = AsyncMock()
    monkeypatch.setattr(bluetooth_pairing, "_async_bluez_pairing_agent", agent)
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_matic_discoveries",
        AsyncMock(return_value=[discovery]),
    )
    monkeypatch.setattr(bluetooth_pairing, "establish_connection", connect)

    with pytest.raises(BluetoothBondResetFailedError, match="single reset attempt"):
        await async_request_bluetooth_credential(
            object(),
            "synthetic-user",
            replace_existing_bond=True,
            bond_address=bond_address,
            reset_bond_paths={path},
            reset_bond_path=path,
        )

    session.async_has_bond.assert_awaited_once_with(path)
    session.async_remove_bond.assert_not_awaited()
    connect.assert_not_awaited()


async def test_selected_saved_address_rejects_a_bond_reused_after_preflight(
    monkeypatch,
) -> None:
    user_id = "40dd38c5-0492-49de-b333-41f16f67471e"
    discovery = _candidate(TEST_ADDRESS, TARGET_PATH, fresh=True)
    home = _install_two_robot_home(monkeypatch, user_id, [discovery])

    async def reuse_bond(_path, *, replace_existing=False):
        assert not replace_existing
        home.session.reused_existing_bond = True

    home.session.async_pair = reuse_bond
    client = _credential_client(user_id)
    monkeypatch.setattr(
        bluetooth_pairing, "establish_connection", AsyncMock(return_value=client)
    )

    with pytest.raises(BluetoothBondResetFailedError, match="single reset attempt"):
        await async_request_bluetooth_credential(
            object(),
            user_id,
            replace_existing_bond=True,
            bond_address=TEST_ADDRESS,
            reset_bond_paths=set(),
            reset_bond_path=TARGET_PATH,
        )

    assert home.removed == []
    client.write_gatt_char.assert_not_awaited()


@pytest.mark.parametrize("selected", [False, True])
async def test_uncertain_pair_result_stops_before_gatt(monkeypatch, selected) -> None:
    path = TARGET_PATH
    discovery = _candidate(TEST_ADDRESS, path, fresh=True)
    session = SimpleNamespace(
        async_require_connection_agent=AsyncMock(),
        async_has_bond=AsyncMock(return_value=False),
        async_remove_bond=AsyncMock(),
        async_pair=AsyncMock(),
        reused_existing_bond=None,
    )

    @asynccontextmanager
    async def agent(*_args):
        yield session

    class Client:
        is_connected = False

        def __init__(self) -> None:
            self.write_gatt_char = AsyncMock()
            self.read_gatt_char = AsyncMock()

        @property
        def services(self):
            raise AssertionError(
                "uncertain Pair result must stop before service discovery"
            )

    client = Client()
    monkeypatch.setattr(bluetooth_pairing, "_async_bluez_pairing_agent", agent)
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_matic_discoveries",
        AsyncMock(return_value=[discovery]),
    )
    connect = AsyncMock(return_value=client)
    monkeypatch.setattr(bluetooth_pairing, "establish_connection", connect)
    error = (
        BluetoothBondResetFailedError if selected else BluetoothPairingIncompleteError
    )

    with pytest.raises(error):
        await async_request_bluetooth_credential(
            object(),
            "synthetic-user",
            replace_existing_bond=True,
            bond_address=TEST_ADDRESS,
            reset_bond_paths=set(),
            reset_bond_path=path if selected else None,
        )

    connect.assert_awaited_once()
    client.write_gatt_char.assert_not_awaited()
    client.read_gatt_char.assert_not_awaited()


async def test_selected_device_address_change_before_grant_is_rejected(
    monkeypatch,
) -> None:
    user_id = "40dd38c5-0492-49de-b333-41f16f67471e"
    path = TARGET_PATH

    class ChangingDevice:
        def __init__(self) -> None:
            self.details = {"path": path}
            self.reads = 0

        @property
        def address(self) -> str:
            self.reads += 1
            return TEST_ADDRESS if self.reads <= 3 else OTHER_ADDRESS

    discovery = SimpleNamespace(device=ChangingDevice(), fresh=True)
    session = SimpleNamespace(
        async_require_connection_agent=AsyncMock(),
        async_has_bond=AsyncMock(return_value=False),
        async_remove_bond=AsyncMock(),
        async_pair=AsyncMock(),
        reused_existing_bond=False,
    )

    @asynccontextmanager
    async def agent(*_args):
        yield session

    client = _credential_client(user_id)
    monkeypatch.setattr(bluetooth_pairing, "_async_bluez_pairing_agent", agent)
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_matic_discoveries",
        AsyncMock(return_value=[discovery]),
    )
    monkeypatch.setattr(
        bluetooth_pairing, "establish_connection", AsyncMock(return_value=client)
    )

    with pytest.raises(BluetoothPairingIncompleteError, match="address changed"):
        await async_request_bluetooth_credential(
            object(),
            user_id,
            replace_existing_bond=True,
            reset_bond_paths={path},
            reset_bond_path=path,
        )

    client.write_gatt_char.assert_awaited_once()
    client.read_gatt_char.assert_awaited_once()


async def test_legacy_bond_race_requires_choice_before_gatt_write(monkeypatch) -> None:
    path = "/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF"
    discovery = SimpleNamespace(
        device=SimpleNamespace(
            address=TEST_ADDRESS,
            name="Robot\n" + ("x" * 100),
            details={"path": path},
        ),
        fresh=True,
    )
    session = SimpleNamespace(
        async_require_connection_agent=AsyncMock(),
        async_has_bond=AsyncMock(return_value=False),
        async_remove_bond=AsyncMock(),
        async_pair=AsyncMock(),
        reused_existing_bond=True,
    )

    @asynccontextmanager
    async def agent(*_args):
        yield session

    client = SimpleNamespace(
        is_connected=True,
        services=SimpleNamespace(
            characteristics={
                1: SimpleNamespace(
                    uuid=HERMES_TOKEN_CHARACTERISTIC, properties=["write"]
                )
            }
        ),
        write_gatt_char=AsyncMock(),
        disconnect=AsyncMock(),
    )
    monkeypatch.setattr(bluetooth_pairing, "_async_bluez_pairing_agent", agent)
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_matic_discoveries",
        AsyncMock(return_value=[discovery]),
    )
    monkeypatch.setattr(
        bluetooth_pairing, "establish_connection", AsyncMock(return_value=client)
    )

    with pytest.raises(BluetoothBondRecoveryRequiredError) as exc:
        await async_request_bluetooth_credential(
            object(),
            "synthetic-user",
            replace_existing_bond=True,
            reset_bond_paths=set(),
        )

    [label] = exc.value.candidates.values()
    assert label == f"Robot{'x' * 43} ({TEST_ADDRESS})"
    session.async_has_bond.assert_awaited_once_with(path)
    session.async_remove_bond.assert_not_awaited()
    client.write_gatt_char.assert_not_awaited()
    client.disconnect.assert_awaited_once()
