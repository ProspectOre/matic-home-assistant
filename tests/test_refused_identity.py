"""A robot that refuses its identity request can still be set up and paired."""

from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock

import pytest
from grpclib import GRPCError
from grpclib.const import Status
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import device_registry as dr
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.matic_robot.client.api import MaticHermesClient
from custom_components.matic_robot.client.exceptions import (
    CannotConnectError,
    IdentityRefusedError,
)
from custom_components.matic_robot.client.tls import PeerIdentity
from custom_components.matic_robot.config_flow import fallback_robot_name
from custom_components.matic_robot.const import DOMAIN

from .test_config_flow_paths import (
    TEST_CREDENTIAL,
    TEST_GRANT,
    _ClientContext,
    _flow,
    _info,
)
from .test_coordinator import _client, _coordinator

REFUSALS = [Status.UNAVAILABLE, Status.UNIMPLEMENTED]
PINNED = {
    "hostname": "robot.invalid",
    "serial_number": "synthetic",
    "certificate_fingerprint": "00" * 32,
    "credential": TEST_CREDENTIAL,
}


def _answer_with(monkeypatch: pytest.MonkeyPatch, error: Exception) -> None:
    monkeypatch.setattr(
        "custom_components.matic_robot.client.api.HermesDiscoveryRPCStub",
        lambda channel: MagicMock(GetBotInfo=AsyncMock(side_effect=error)),
    )


def _open_client(**identity) -> MaticHermesClient:
    client = MaticHermesClient("192.0.2.1", 16320, **identity)
    client._channel = MagicMock()
    return client


@pytest.mark.parametrize("status", REFUSALS)
async def test_a_signed_in_pinned_client_continues(monkeypatch, status) -> None:
    _answer_with(monkeypatch, GRPCError(status, "service unavailable"))

    info = await _open_client(**PINNED).async_get_info()

    assert not info.answered
    assert info.serial_number == "synthetic"
    assert info.hostname == "robot.invalid"


@pytest.mark.parametrize("status", REFUSALS)
@pytest.mark.parametrize("missing", list(PINNED))
async def test_a_refusal_counts_unless_the_identity_is_proven(
    monkeypatch, status, missing
) -> None:
    _answer_with(monkeypatch, GRPCError(status, "service unavailable"))
    identity = {key: value for key, value in PINNED.items() if key != missing}

    with pytest.raises(IdentityRefusedError):
        await _open_client(**identity).async_get_info()


async def test_a_broken_link_is_not_a_refusal(monkeypatch) -> None:
    _answer_with(monkeypatch, ConnectionResetError())

    with pytest.raises(CannotConnectError) as failure:
        await _open_client(**PINNED).async_get_info()

    assert not isinstance(failure.value, IdentityRefusedError)


async def test_the_coordinator_keeps_the_saved_name_and_hardware(
    hass, monkeypatch
) -> None:
    entry = MockConfigEntry(domain=DOMAIN, entry_id="entry")
    entry.add_to_hass(hass)
    _answer_with(monkeypatch, GRPCError(Status.UNAVAILABLE, "service unavailable"))
    refused = await _open_client(**PINNED).async_get_info()
    client = _client()
    client.async_get_info.return_value = refused

    assert await _coordinator(hass, client)._async_info() == refused

    dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={(DOMAIN, "synthetic")},
        name="Test",
        hw_version="test",
    )
    info = await _coordinator(hass, client)._async_info()
    assert (info.name, info.hardware_revision) == ("Test", "test")


async def test_a_new_robot_that_refuses_is_paired(hass, monkeypatch) -> None:
    refusing = _ClientContext(_info())
    refusing._client.async_get_info.side_effect = IdentityRefusedError("refused")
    _answer_with(monkeypatch, GRPCError(Status.UNAVAILABLE, "service unavailable"))
    signed_in = _ClientContext(await _open_client(**PINNED).async_get_info())
    flow = "custom_components.matic_robot.config_flow"
    monkeypatch.setattr(
        f"{flow}.async_fetch_peer_certificate", AsyncMock(return_value=b"certificate")
    )
    monkeypatch.setattr(
        f"{flow}.validate_certificate",
        lambda *args, **kwargs: PeerIdentity(
            "00" * 32, "robot.invalid", "synthetic", "robot_server"
        ),
    )
    monkeypatch.setattr(
        f"{flow}.MaticHermesClient",
        lambda *args, credential=None, **kwargs: signed_in if credential else refusing,
    )
    request = AsyncMock(return_value=TEST_GRANT)
    monkeypatch.setattr(f"{flow}.async_request_bluetooth_credential", request)

    result = await _flow(hass)._async_create_or_error(
        {"host": "192.0.2.1", "port": 16320}
    )

    request.assert_awaited_once()
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["title"] == fallback_robot_name("robot.invalid")
