"""How a robot that is already set up follows a new address."""

from __future__ import annotations

from base64 import b64encode
from ipaddress import ip_address

import pytest
from homeassistant import config_entries
from homeassistant.const import CONF_PORT
from homeassistant.core import HomeAssistant
from homeassistant.helpers.service_info.zeroconf import ZeroconfServiceInfo
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.matic_robot import config_flow_discovery
from custom_components.matic_robot.client.proto.hermes_bot_info_pb2 import (
    BotInformation,
)
from custom_components.matic_robot.const import DOMAIN

from .hermes_sim import RunningSimulator, SimulatedRobot

pytestmark = pytest.mark.usefixtures("fast_empty_reads")


async def _announce(
    hass: HomeAssistant, robot: SimulatedRobot, host: str, port: int
) -> str:
    """Hand Home Assistant an mDNS record that names this robot at an address."""
    advertised = BotInformation(
        serial_number=robot.serial_number,
        name=robot.name,
        hostname=robot.hostname,
        port=port,
    )
    result = await hass.config_entries.flow.async_init(
        DOMAIN,
        context={"source": config_entries.SOURCE_ZEROCONF},
        data=ZeroconfServiceInfo(
            ip_address=ip_address(host),
            ip_addresses=[ip_address(host)],
            port=port,
            hostname=f"{robot.hostname}.",
            type="_matic_hermes._tcp.local.",
            name=f"{robot.hostname}._matic_hermes._tcp.local.",
            properties={
                "bot_information": b64encode(advertised.SerializeToString()).decode()
            },
        ),
    )
    await hass.async_block_till_done()
    return str(result.get("reason"))


async def test_a_configured_robot_follows_its_new_address(
    monkeypatch: pytest.MonkeyPatch,
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    simulator: RunningSimulator,
    unused_tcp_port: int,
) -> None:
    monkeypatch.setattr(config_flow_discovery, "PROOF_RETRY_SECONDS", 0)
    configured = dict(loaded_entry.data)
    client = loaded_entry.runtime_data.client

    reason = await _announce(hass, robot, simulator.host, unused_tcp_port)

    assert reason == "already_configured"
    assert dict(loaded_entry.data) == configured
    # Nothing changed, so the entry was not reloaded.
    assert loaded_entry.runtime_data.client is client

    # An address the robot answers on is taken up, as after a router change.
    hass.config_entries.async_update_entry(
        loaded_entry, data={**configured, CONF_PORT: unused_tcp_port}
    )
    await hass.async_block_till_done()
    assert await _announce(hass, robot, simulator.host, simulator.port) == (
        "already_configured"
    )
    assert dict(loaded_entry.data) == configured
