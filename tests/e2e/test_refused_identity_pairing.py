"""Pairing a robot that refuses to identify itself."""

from __future__ import annotations

import pytest
from grpclib.const import Status
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType

from custom_components.matic_robot.client import (
    HermesCredential,
    IdentityRefusedError,
    MaticHermesClient,
)
from custom_components.matic_robot.client.exceptions import ProtocolError
from custom_components.matic_robot.config_flow_discovery import fallback_robot_name
from custom_components.matic_robot.const import (
    CONF_CERTIFICATE_FINGERPRINT,
    CONF_HERMES_CREDENTIAL,
    CONF_HOSTNAME,
    CONF_SERIAL_NUMBER,
    DOMAIN,
)

from .hermes_sim import RunningSimulator, SimulatedRobot
from .sim_pairing import PairingWindow
from .test_pairing import CODE, _answer, _code_form, _unload, window  # noqa: F401

pytestmark = pytest.mark.usefixtures("fast_empty_reads")

REFUSALS = [Status.UNAVAILABLE, Status.UNIMPLEMENTED]


@pytest.mark.parametrize("status", REFUSALS)
async def test_the_code_pairs_a_robot_that_refuses_its_identity(
    hass: HomeAssistant,
    simulator: RunningSimulator,
    robot: SimulatedRobot,
    window: PairingWindow,  # noqa: F811
    status: Status,
) -> None:
    robot.faults.refuse("bot_info", status)
    flow_id = await _code_form(hass, simulator, window)

    created = await _answer(hass, flow_id, {"passkey": CODE})

    assert created["type"] is FlowResultType.CREATE_ENTRY
    # Its own name comes only with the refused answer.
    assert created["title"] == fallback_robot_name(robot.hostname)
    (entry,) = hass.config_entries.async_entries(DOMAIN)
    credential = HermesCredential.from_storage(entry.data[CONF_HERMES_CREDENTIAL])
    assert robot.credentials == {credential.bearer_header()}
    assert entry.data[CONF_SERIAL_NUMBER] == robot.serial_number
    assert entry.data[CONF_HOSTNAME].rstrip(".") == robot.hostname.rstrip(".")
    assert entry.data[CONF_CERTIFICATE_FINGERPRINT] == simulator.certificate.fingerprint
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.LOADED
    assert window.attempts == 1
    await _unload(hass)


@pytest.mark.parametrize("status", REFUSALS)
async def test_a_refusal_before_sign_in_proves_nothing(
    simulator: RunningSimulator, robot: SimulatedRobot, status: Status
) -> None:
    robot.faults.refuse("bot_info", status)
    async with MaticHermesClient(
        simulator.host,
        simulator.port,
        hostname=robot.hostname,
        serial_number=robot.serial_number,
        certificate_fingerprint=simulator.certificate.fingerprint,
    ) as client:
        with pytest.raises(IdentityRefusedError):
            await client.async_get_info()


async def test_an_oversized_answer_is_not_a_refusal(
    simulator: RunningSimulator, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        "custom_components.matic_robot.client.transport.MAX_HERMES_MESSAGE_BYTES", 8
    )
    async with MaticHermesClient(simulator.host, simulator.port) as client:
        with pytest.raises(ProtocolError, match="message byte limit") as failure:
            await client.async_get_info()
    assert not isinstance(failure.value, IdentityRefusedError)
