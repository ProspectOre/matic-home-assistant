"""How a robot that is already set up follows a new address."""

from __future__ import annotations

import asyncio
from base64 import b64encode
from ipaddress import ip_address
from unittest.mock import AsyncMock

import pytest
from homeassistant import config_entries
from homeassistant.const import CONF_PORT
from homeassistant.core import HomeAssistant
from homeassistant.helpers.service_info.zeroconf import ZeroconfServiceInfo
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.matic_robot import config_flow_discovery
from custom_components.matic_robot.client import CannotConnectError
from custom_components.matic_robot.client.proto.hermes_bot_info_pb2 import (
    BotInformation,
)
from custom_components.matic_robot.const import DOMAIN

from .hermes_sim import RunningSimulator, SimulatedRobot

pytestmark = pytest.mark.usefixtures("fast_empty_reads")


async def _announce(
    hass: HomeAssistant, robot: SimulatedRobot, host: str, port: int
) -> str:
    """Announce an address and wait out the reload it may cause."""
    reason = await _start(hass, robot, host, port)
    await hass.async_block_till_done()
    return reason


async def _start(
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


async def test_a_robot_that_answers_late_is_followed(
    monkeypatch: pytest.MonkeyPatch,
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    simulator: RunningSimulator,
    unused_tcp_port: int,
) -> None:
    monkeypatch.setattr(config_flow_discovery, "PROOF_RETRY_SECONDS", 0)
    configured = dict(loaded_entry.data)
    hass.config_entries.async_update_entry(
        loaded_entry, data={**configured, CONF_PORT: unused_tcp_port}
    )
    await hass.async_block_till_done()
    fetch = config_flow_discovery.async_fetch_peer_certificate
    attempts = 0

    async def fetch_once_started(host: str, port: int) -> bytes:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise CannotConnectError("still starting")
        return await fetch(host, port)

    monkeypatch.setattr(
        config_flow_discovery, "async_fetch_peer_certificate", fetch_once_started
    )
    await _announce(hass, robot, simulator.host, simulator.port)

    assert dict(loaded_entry.data) == configured


async def test_a_newer_announcement_does_not_wait_for_an_older_one(
    monkeypatch: pytest.MonkeyPatch,
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    simulator: RunningSimulator,
    unused_tcp_port: int,
) -> None:
    configured = dict(loaded_entry.data)
    hass.config_entries.async_update_entry(
        loaded_entry, data={**configured, CONF_PORT: unused_tcp_port}
    )
    await hass.async_block_till_done()
    fetch = config_flow_discovery.async_fetch_peer_certificate
    asked, release = asyncio.Event(), asyncio.Event()

    async def fetch_held(host: str, port: int) -> bytes:
        if port == unused_tcp_port:
            asked.set()
            await release.wait()
            raise CannotConnectError("gone")
        return await fetch(host, port)

    monkeypatch.setattr(
        config_flow_discovery, "async_fetch_peer_certificate", fetch_held
    )
    monkeypatch.setattr(config_flow_discovery, "PROOF_ATTEMPTS", 1)
    older = asyncio.create_task(_announce(hass, robot, simulator.host, unused_tcp_port))
    await asked.wait()

    newer = await _start(hass, robot, simulator.host, simulator.port)

    assert newer == "already_configured"
    assert dict(loaded_entry.data) == configured
    release.set()
    assert await older == "already_configured"
    assert dict(loaded_entry.data) == configured


async def test_an_ignored_robot_is_not_treated_as_set_up(
    monkeypatch: pytest.MonkeyPatch,
    hass: HomeAssistant,
    robot: SimulatedRobot,
    simulator: RunningSimulator,
) -> None:
    MockConfigEntry(
        domain=DOMAIN,
        unique_id=robot.serial_number,
        source=config_entries.SOURCE_IGNORE,
    ).add_to_hass(hass)
    fetch = AsyncMock()
    monkeypatch.setattr(config_flow_discovery, "async_fetch_peer_certificate", fetch)

    reason = await _announce(hass, robot, simulator.host, simulator.port)

    assert reason == "already_configured"
    fetch.assert_not_awaited()
