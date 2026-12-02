from __future__ import annotations

import errno
import sys
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from bleak.exc import BleakDBusError
from bleak_retry_connector import BleakConnectionError

from custom_components.matic_robot import bluetooth_pairing
from custom_components.matic_robot.bluetooth_pairing import (
    BluetoothBondRecoveryRequiredError,
    BluetoothCandidateAmbiguousError,
    BluetoothPairingResetError,
    _has_adapter_access_error,
    async_has_local_bluetooth_adapter,
    async_request_bluetooth_credential,
)
from custom_components.matic_robot.client.exceptions import (
    PairingModeRequiredError,
)
from tests.bluetooth_pairing_fakes import (
    OTHER_ADDRESS,
    OTHER_PATH,
    TARGET_PATH,
    TEST_ADDRESS,
    _candidate,
    _install_two_robot_home,
)


@pytest.mark.parametrize(
    ("fresh", "bond_address"),
    [
        ((True, True), None),
        # The recorded robot is not advertising and two others are.
        ((True, True), ":".join(("02",) * 6)),
    ],
)
async def test_replacement_refuses_to_guess_between_robots(
    monkeypatch, fresh, bond_address
) -> None:
    user_id = "40dd38c5-0492-49de-b333-41f16f67471e"
    home = _install_two_robot_home(
        monkeypatch,
        user_id,
        [
            _candidate(OTHER_ADDRESS, OTHER_PATH, fresh=fresh[0]),
            _candidate(TEST_ADDRESS, TARGET_PATH, fresh=fresh[1]),
        ],
    )

    with pytest.raises(BluetoothCandidateAmbiguousError):
        await async_request_bluetooth_credential(
            object(), user_id, replace_existing_bond=True, bond_address=bond_address
        )

    assert home.contacted == []
    assert home.bonded == {OTHER_PATH}


@pytest.mark.parametrize(
    ("fresh", "bond_address"),
    [
        # An entry paired by an earlier version: the robot is advertising.
        (True, None),
        # The recorded robot, even while its advertisement is only cached.
        (False, TEST_ADDRESS),
    ],
)
async def test_replacement_with_one_robot_still_pairs_it(
    monkeypatch, fresh, bond_address
) -> None:
    user_id = "40dd38c5-0492-49de-b333-41f16f67471e"
    home = _install_two_robot_home(
        monkeypatch, user_id, [_candidate(TEST_ADDRESS, TARGET_PATH, fresh=fresh)]
    )

    grant = await async_request_bluetooth_credential(
        object(), user_id, replace_existing_bond=True, bond_address=bond_address
    )

    assert grant.address == TEST_ADDRESS
    assert grant.reused_existing_bond is False
    assert home.contacted == [TEST_ADDRESS]
    assert home.replace_flags == [bond_address is not None]


async def test_legacy_unbound_replacement_does_not_delete_other_fresh_bond(
    monkeypatch,
) -> None:
    user_id = "40dd38c5-0492-49de-b333-41f16f67471e"
    candidate = _candidate(OTHER_ADDRESS, OTHER_PATH, fresh=True)
    newly_seen = _candidate(TEST_ADDRESS, TARGET_PATH, fresh=True)
    home = _install_two_robot_home(monkeypatch, user_id, [candidate])
    monkeypatch.setattr(
        bluetooth_pairing,
        "_async_matic_discoveries",
        AsyncMock(
            side_effect=[[candidate], [candidate, newly_seen], [candidate, newly_seen]]
        ),
    )

    with pytest.raises(BluetoothBondRecoveryRequiredError) as exc:
        await async_request_bluetooth_credential(
            object(), user_id, replace_existing_bond=True
        )

    assert exc.value.candidates == {OTHER_PATH: f"Matic ({OTHER_ADDRESS})"}
    assert home.contacted == []
    assert home.replace_flags == []
    assert home.removed == []
    assert OTHER_PATH in home.bonded

    budget = set()
    with pytest.raises(BluetoothPairingResetError):
        await async_request_bluetooth_credential(
            object(),
            user_id,
            replace_existing_bond=True,
            reset_bond_paths=budget,
            reset_bond_path=OTHER_PATH,
        )
    assert budget == {OTHER_PATH}
    assert home.removed == [OTHER_PATH]
    assert home.contacted == []

    grant = await async_request_bluetooth_credential(
        object(),
        user_id,
        replace_existing_bond=True,
        reset_bond_paths=budget,
        reset_bond_path=OTHER_PATH,
    )
    assert grant.address == OTHER_ADDRESS
    assert home.contacted == [OTHER_ADDRESS]
    assert home.removed == [OTHER_PATH]


async def test_missing_saved_address_never_replaces_a_fresh_candidate(
    monkeypatch,
) -> None:
    user_id = "40dd38c5-0492-49de-b333-41f16f67471e"
    home = _install_two_robot_home(
        monkeypatch, user_id, [_candidate(OTHER_ADDRESS, OTHER_PATH, fresh=True)]
    )

    with pytest.raises(PairingModeRequiredError, match="saved Bluetooth"):
        await async_request_bluetooth_credential(
            object(),
            user_id,
            replace_existing_bond=True,
            bond_address=TEST_ADDRESS,
        )

    assert home.contacted == []
    assert home.removed == []
    assert home.bonded == {OTHER_PATH}


@pytest.mark.parametrize(
    "cached",
    [
        # An entry paired by an earlier version recorded no address, and the
        # only cached robot is another one outside Pairing mode.
        [_candidate(OTHER_ADDRESS, OTHER_PATH, fresh=False)],
        [
            _candidate(OTHER_ADDRESS, OTHER_PATH, fresh=False),
            _candidate(TEST_ADDRESS, TARGET_PATH, fresh=False),
        ],
    ],
)
async def test_replacement_never_unpairs_a_robot_outside_pairing_mode(
    monkeypatch, cached
) -> None:
    user_id = "40dd38c5-0492-49de-b333-41f16f67471e"
    home = _install_two_robot_home(monkeypatch, user_id, cached)

    with pytest.raises(PairingModeRequiredError):
        await async_request_bluetooth_credential(
            object(), user_id, replace_existing_bond=True
        )

    assert home.contacted == []
    assert home.removed == []
    assert home.bonded == {OTHER_PATH}


async def test_first_setup_still_pairs_a_cached_robot(monkeypatch) -> None:
    user_id = "40dd38c5-0492-49de-b333-41f16f67471e"
    home = _install_two_robot_home(
        monkeypatch, user_id, [_candidate(TEST_ADDRESS, TARGET_PATH, fresh=False)]
    )

    grant = await async_request_bluetooth_credential(object(), user_id)

    assert grant.address == TEST_ADDRESS
    assert home.contacted == [TEST_ADDRESS]


async def test_only_robots_of_other_entries_means_none_found(monkeypatch) -> None:
    user_id = "40dd38c5-0492-49de-b333-41f16f67471e"
    home = _install_two_robot_home(
        monkeypatch, user_id, [_candidate(OTHER_ADDRESS, OTHER_PATH, fresh=True)]
    )

    with pytest.raises(PairingModeRequiredError):
        await async_request_bluetooth_credential(
            object(),
            user_id,
            replace_existing_bond=True,
            excluded_addresses={OTHER_ADDRESS},
        )

    assert home.contacted == []
    assert home.bonded == {OTHER_PATH}


def test_local_adapter_check_ignores_proxies_and_missing_bluetooth(
    monkeypatch,
) -> None:
    class RemoteScanner:
        connectable = True

    def install(scanners):
        def current(_hass):
            if scanners is None:
                raise RuntimeError("bluetooth not set up")
            return scanners

        monkeypatch.setitem(
            sys.modules,
            "homeassistant.components.bluetooth",
            SimpleNamespace(
                async_current_scanners=current, BaseHaRemoteScanner=RemoteScanner
            ),
        )

    install(None)
    assert not async_has_local_bluetooth_adapter(object())
    install([RemoteScanner(), SimpleNamespace(connectable=False)])
    assert not async_has_local_bluetooth_adapter(object())
    install([SimpleNamespace(connectable=True)])
    assert async_has_local_bluetooth_adapter(object())


def test_not_paired_is_not_misclassified_as_adapter_failure() -> None:
    assert not _has_adapter_access_error(
        BleakConnectionError("[org.bluez.Error.NotPermitted] Not paired")
    )
    assert not _has_adapter_access_error(
        BleakConnectionError("[org.bluez.Error.Failed] Input/output error")
    )
    wrapped = BleakConnectionError("connection failed")
    wrapped.__cause__ = BleakDBusError(
        "org.bluez.Error.NotReady", ["Resource Not Ready"]
    )
    assert _has_adapter_access_error(wrapped)
    assert _has_adapter_access_error(PermissionError(errno.EACCES, "denied"))
