from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from bleak_retry_connector import BleakConnectionError

from custom_components.matic_robot import bluetooth_pairing
from custom_components.matic_robot.bluetooth_pairing import (
    BluetoothBondRecoveryRequiredError,
    BluetoothCredentialGrant,
    BluetoothPasskeyCancelledError,
    BluetoothPasskeyExchange,
    async_request_bluetooth_credential,
)
from custom_components.matic_robot.bluez_agent import MaticPairingAgent
from tests.bluetooth_pairing_fakes import (
    OTHER_ADDRESS,
    OTHER_PATH,
    TARGET_PATH,
    TEST_ADDRESS,
    _candidate,
    _credential_client,
    _install_two_robot_home,
)


async def test_cancelled_passkey_exchange_raises_typed_error() -> None:
    exchange = BluetoothPasskeyExchange()
    request = asyncio.create_task(exchange.async_request_passkey())
    await exchange._requested.wait()

    exchange.cancel()

    assert not exchange.submitted
    with pytest.raises(BluetoothPasskeyCancelledError):
        await request


async def test_successful_passkey_exchange_delivers_the_submitted_code() -> None:
    exchange = BluetoothPasskeyExchange()
    request = asyncio.create_task(exchange.async_request_passkey())
    await exchange._requested.wait()
    assert exchange.requested
    assert not exchange.submitted

    exchange.submit(123456)

    assert exchange.submitted
    assert await request == 123456


async def test_malformed_passkey_is_rejected_without_ending_the_exchange() -> None:
    exchange = BluetoothPasskeyExchange()
    request = asyncio.create_task(exchange.async_request_passkey())
    await exchange._requested.wait()

    with pytest.raises(ValueError, match="six digits"):
        exchange.submit(1000000)
    with pytest.raises(ValueError, match="six digits"):
        exchange.submit(-1)

    assert not exchange.submitted
    exchange.submit(42)
    assert await request == 42


async def test_duplicate_passkey_submission_is_rejected() -> None:
    exchange = BluetoothPasskeyExchange()
    request = asyncio.create_task(exchange.async_request_passkey())
    await exchange._requested.wait()
    exchange.submit(123456)

    with pytest.raises(RuntimeError, match="already submitted"):
        exchange.submit(654321)

    assert await request == 123456


async def test_passkey_facts_belong_to_one_candidate_and_never_replay() -> None:
    exchange = BluetoothPasskeyExchange()
    exchange.begin_candidate()
    request = asyncio.create_task(exchange.async_request_passkey())
    await exchange._requested.wait()
    exchange.submit(123456)
    assert await request == 123456
    assert exchange.candidate_requested and exchange.candidate_submitted
    assert not exchange.candidate_answered
    exchange.note_answered()
    assert exchange.candidate_answered

    exchange.begin_candidate()

    assert not exchange.candidate_requested
    assert not exchange.candidate_submitted
    assert not exchange.candidate_answered
    # The next candidate never receives the code typed for the previous one.
    with pytest.raises(BluetoothPasskeyCancelledError):
        await exchange.async_request_passkey()
    assert not exchange.candidate_requested
    assert exchange.requested and exchange.submitted


async def test_code_typed_before_a_candidate_request_is_not_attributed() -> None:
    exchange = BluetoothPasskeyExchange()
    exchange.begin_candidate()
    exchange.submit(123456)

    assert exchange.submitted
    assert not exchange.candidate_submitted
    # An answer that no request of this candidate asked for is not attributed.
    exchange.note_answered()
    assert not exchange.candidate_answered


@pytest.mark.parametrize("reused", [False, True])
async def test_grant_reports_the_issuing_candidates_passkey_bond(
    monkeypatch, reused
) -> None:
    user_id = "40dd38c5-0492-49de-b333-41f16f67471e"
    exchange = BluetoothPasskeyExchange()

    agent = MaticPairingAgent(TEST_ADDRESS, exchange)

    async def pair(path, **_kwargs):
        request = asyncio.create_task(agent.RequestPasskey.__wrapped__(agent, path))
        await exchange._requested.wait()
        exchange.submit(123456)
        await request
        session.reused_existing_bond = reused

    session = SimpleNamespace(
        async_require_connection_agent=AsyncMock(),
        async_pair=pair,
        async_has_bond=AsyncMock(return_value=False),
        reused_existing_bond=None,
    )

    @asynccontextmanager
    async def pairing_agent(address, passkey_exchange=None):
        del address, passkey_exchange
        yield session

    monkeypatch.setattr(bluetooth_pairing, "_async_bluez_pairing_agent", pairing_agent)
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
    monkeypatch.setattr(
        bluetooth_pairing,
        "establish_connection",
        AsyncMock(return_value=_credential_client(user_id)),
    )

    if reused:
        with pytest.raises(BluetoothBondRecoveryRequiredError):
            await async_request_bluetooth_credential(
                object(), user_id, exchange, replace_existing_bond=True
            )
        return

    grant = await async_request_bluetooth_credential(
        object(), user_id, exchange, replace_existing_bond=True
    )

    assert grant.passkey_requested and grant.passkey_submitted
    assert grant.passkey_answered
    assert grant.fresh_passkey_bond is (reused is False)


def test_a_submitted_code_that_never_reached_bluez_is_not_fresh() -> None:
    grant = BluetoothCredentialGrant(
        object(),
        scoped_pairing=True,
        reused_existing_bond=False,
        passkey_requested=True,
        passkey_submitted=True,
    )

    assert not grant.passkey_answered
    assert not grant.fresh_passkey_bond


async def test_grant_from_a_later_candidate_does_not_inherit_an_earlier_code(
    monkeypatch,
) -> None:
    user_id = "40dd38c5-0492-49de-b333-41f16f67471e"
    exchange = BluetoothPasskeyExchange()
    first_path = "/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF"
    second_path = "/org/bluez/hci0/dev_11_22_33_44_55_66"

    async def pair(path, **_kwargs):
        session.reused_existing_bond = False
        if path == first_path:
            request = asyncio.create_task(exchange.async_request_passkey())
            await exchange._requested.wait()
            exchange.submit(123456)
            await request
            raise BleakConnectionError("first robot rejected the code")

    session = SimpleNamespace(
        async_require_connection_agent=AsyncMock(),
        async_pair=pair,
        reused_existing_bond=None,
    )

    @asynccontextmanager
    async def pairing_agent(address, passkey_exchange=None):
        del address, passkey_exchange
        yield session

    monkeypatch.setattr(bluetooth_pairing, "_async_bluez_pairing_agent", pairing_agent)
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_matic_discoveries",
        AsyncMock(
            return_value=[
                SimpleNamespace(
                    device=SimpleNamespace(address=TEST_ADDRESS, details={"path": p})
                )
                for p in (first_path, second_path)
            ]
        ),
    )
    monkeypatch.setattr(
        bluetooth_pairing,
        "establish_connection",
        AsyncMock(return_value=_credential_client(user_id)),
    )

    grant = await async_request_bluetooth_credential(object(), user_id, exchange)

    assert exchange.requested and exchange.submitted
    assert not grant.passkey_requested
    assert not grant.passkey_submitted
    assert not grant.passkey_answered
    assert not grant.fresh_passkey_bond


@pytest.mark.parametrize(
    ("other_fresh", "kwargs"),
    [
        # The other robot is recorded by its own entry: never contacted.
        (
            True,
            {
                "replace_existing_bond": True,
                "excluded_addresses": {OTHER_ADDRESS.lower()},
            },
        ),
        # Its retained entry is not advertising, so it is not in Pairing mode.
        (False, {"replace_existing_bond": True}),
        # Both advertise, but this entry recorded its own robot's address.
        (True, {"replace_existing_bond": True, "bond_address": TEST_ADDRESS}),
        # First setup never contacts a robot another entry recorded.
        (True, {"excluded_addresses": {OTHER_ADDRESS}}),
    ],
)
async def test_a_stronger_paired_robot_is_never_contacted_or_unpaired(
    monkeypatch, other_fresh, kwargs
) -> None:
    user_id = "40dd38c5-0492-49de-b333-41f16f67471e"
    home = _install_two_robot_home(
        monkeypatch,
        user_id,
        [
            _candidate(OTHER_ADDRESS, OTHER_PATH, fresh=other_fresh),
            _candidate(TEST_ADDRESS, TARGET_PATH, fresh=True),
        ],
    )

    grant = await async_request_bluetooth_credential(object(), user_id, **kwargs)

    assert grant.address == TEST_ADDRESS
    assert home.contacted == [TEST_ADDRESS]
    assert home.removed == []
    assert OTHER_PATH in home.bonded
