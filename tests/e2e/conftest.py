"""Fixtures that run the real integration against a simulated robot."""

from __future__ import annotations

import asyncio
import socket
from collections.abc import AsyncIterator
from functools import partialmethod
from importlib.util import find_spec
from pathlib import Path
from uuid import uuid4

import pytest
from homeassistant import config_entries
from homeassistant.components import frontend as ha_frontend
from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import ATTR_RESTORED
from homeassistant.core import Event, EventStateChangedData, HomeAssistant, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.event import async_track_state_change_event
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import (
    MockConfigEntry,
    MockModule,
    mock_integration,
)

from custom_components.matic_robot.client import tls
from custom_components.matic_robot.client.api import MaticHermesClient
from custom_components.matic_robot.client.auth import HermesCredential
from custom_components.matic_robot.config_flow import MaticRobotConfigFlow
from custom_components.matic_robot.const import DOMAIN

from .hermes_sim import (
    RunningSimulator,
    SimulatedRobot,
    start_simulator,
)
from .plan_run import PlanRun
from .sim_config_entry import entry_data
from .sim_mission import SimFloor, two_room_floor

_QUEUE_PROGRESS = "custom_components.matic_robot.client.queue_progress"
_HISTORY_READS = "custom_components.matic_robot.client.hermes_reads"


@pytest.fixture
def floor() -> SimFloor | None:
    """The floor the robot has mapped; a module returns None for no map."""
    return two_room_floor()


@pytest.fixture
def robot(floor: SimFloor | None) -> SimulatedRobot:
    robot = SimulatedRobot()
    if floor is not None:
        robot.set_floor(floor)
    return robot


@pytest.fixture
async def simulator(
    robot: SimulatedRobot,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    socket_enabled: None,
) -> AsyncIterator[RunningSimulator]:
    """Start the simulator on loopback and trust its CA in place of Matic's."""
    running = await start_simulator(robot, tmp_path)
    monkeypatch.setattr(tls, "MATIC_INTERMEDIATE_CA", running.ca_path)
    # The simulator never names a neighboring room while it cleans.
    # The upgrade drill also runs this with 0.5, which has no such wait.
    if find_spec(_QUEUE_PROGRESS):
        monkeypatch.setattr(f"{_QUEUE_PROGRESS}.SETTLED_SECONDS", 0)
        # It answers on loopback, so its history never needs the robot's gaps.
        monkeypatch.setattr(f"{_HISTORY_READS}.HISTORY_GAP_SECONDS", 0.25)
    # The client dials the robot's mDNS name first; answer it with loopback.
    resolve = socket.getaddrinfo

    def getaddrinfo(host: object, *args: object, **kwargs: object) -> object:
        if host == robot.hostname.rstrip("."):
            host = running.host
        return resolve(host, *args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(socket, "getaddrinfo", getaddrinfo)
    try:
        yield running
    finally:
        await running.close()


@pytest.fixture
def credential(robot: SimulatedRobot) -> HermesCredential:
    return robot.add_credential(str(uuid4()))


def hermes_client(
    simulator: RunningSimulator,
    credential: HermesCredential | None,
    **overrides: object,
) -> MaticHermesClient:
    """The real client, pinned to the simulated robot unless overridden."""
    options: dict[str, object] = {
        "hostname": simulator.robot.hostname,
        "serial_number": simulator.robot.serial_number,
        "certificate_fingerprint": simulator.certificate.fingerprint,
        "credential": credential,
    }
    options.update(overrides)
    return MaticHermesClient(simulator.host, simulator.port, **options)  # type: ignore[arg-type]


@pytest.fixture
async def client(
    simulator: RunningSimulator, credential: HermesCredential
) -> AsyncIterator[MaticHermesClient]:
    async with hermes_client(simulator, credential) as client:
        yield client


@pytest.fixture
def config_entry(
    simulator: RunningSimulator, credential: HermesCredential
) -> MockConfigEntry:
    return MockConfigEntry(
        domain=DOMAIN,
        title=simulator.robot.name,
        unique_id=simulator.robot.serial_number,
        data=entry_data(simulator, credential),
        version=1,
        minor_version=MaticRobotConfigFlow.MINOR_VERSION,
    )


@pytest.fixture
def fast_empty_reads(monkeypatch: pytest.MonkeyPatch) -> None:
    """Take a collection for empty after 0.2 s without an entry, not 3 s.

    An empty collection sends nothing, so a read of it waits out the
    first-entry timeout. The simulator answers on loopback within milliseconds.
    """
    # Imported here: the upgrade drill runs this harness on 0.5 code, which
    # does not have the module.
    from custom_components.matic_robot.client.hermes_collections import (
        HermesCollections,
    )

    for read in (
        "async_get_collection_entries",
        "async_get_tracked_collection_entries",
    ):
        monkeypatch.setattr(
            HermesCollections,
            read,
            partialmethod(getattr(HermesCollections, read), first_timeout=0.2),
        )


@pytest.fixture
def fast_tour_polls(monkeypatch: pytest.MonkeyPatch, fast_empty_reads: None) -> None:
    """Keep photo tour polling deterministic without waiting minutes."""
    # Imported here: the upgrade drill runs this harness on 0.5 code, which
    # does not have the module.
    from custom_components.matic_robot import photo_tours

    monkeypatch.setattr(photo_tours, "POLL_SECONDS", 0.01)
    monkeypatch.setattr(photo_tours, "LEAVE_TIMEOUT_SECONDS", 0.3)
    monkeypatch.setattr(photo_tours, "ARRIVAL_TIMEOUT_SECONDS", 0.3)
    monkeypatch.setattr(photo_tours, "PHOTO_TIMEOUT_SECONDS", 1.0)
    monkeypatch.setattr(photo_tours, "SETTLE_SECONDS", 0)


@pytest.fixture
def fast_keepalive(monkeypatch: pytest.MonkeyPatch) -> None:
    """Ping every 0.2 s, not every minute, and wait 0.2 s for the answer."""
    # Imported here: the upgrade drill runs this harness on 0.5 code, which
    # has neither module.
    from custom_components.matic_robot.client import supervisor, transport

    monkeypatch.setattr(supervisor, "KEEPALIVE_SECONDS", 0.2)
    monkeypatch.setattr(transport, "KEEPALIVE_TIMEOUT_SECONDS", 0.2)


@pytest.fixture
async def frontend(hass: HomeAssistant) -> None:
    """Matic Map's views are served only beside the frontend.

    The frontend package is not a test dependency, so a stand-in is loaded
    with the module list Matic Map registers into.
    """
    mock_integration(hass, MockModule("frontend"))
    assert await async_setup_component(hass, "frontend", {})
    hass.data[ha_frontend.DATA_EXTRA_MODULE_URL] = set()


@pytest.fixture
async def loaded_entry(
    hass: HomeAssistant, config_entry: MockConfigEntry
) -> AsyncIterator[MockConfigEntry]:
    config_entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(config_entry.entry_id)
    await hass.async_block_till_done()
    assert config_entry.state is ConfigEntryState.LOADED
    yield config_entry
    if config_entry.state is ConfigEntryState.LOADED:
        assert await hass.config_entries.async_unload(config_entry.entry_id)
        await hass.async_block_till_done()


@pytest.fixture
async def plan(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    monkeypatch: pytest.MonkeyPatch,
) -> PlanRun:
    """Enable the timing entity this harness uses to confirm a room start."""
    registry = er.async_get(hass)
    unique_id = f"{robot.serial_number}_current_room_active_time"
    entity_id = registry.async_get_entity_id("sensor", DOMAIN, unique_id)
    assert entity_id is not None, "Current-room timing sensor was not registered"
    entity = registry.async_get(entity_id)
    assert entity is not None
    if entity.disabled_by is not None:
        # Enabling an entity schedules a config-entry reload. Let that reload
        # finish here so it cannot interrupt the run 30 seconds later.
        enabled = asyncio.Event()

        @callback
        def sensor_changed(event: Event[EventStateChangedData]) -> None:
            state = event.data["new_state"]
            # Newer releases first write a placeholder state, before the reload.
            if state is not None and not state.attributes.get(ATTR_RESTORED):
                enabled.set()

        unsubscribe = async_track_state_change_event(hass, entity_id, sensor_changed)
        try:
            with monkeypatch.context() as patch:
                patch.setattr(config_entries, "RELOAD_AFTER_UPDATE_DELAY", 0)
                registry.async_update_entity(entity_id, disabled_by=None)
                await asyncio.wait_for(enabled.wait(), timeout=10)
                await hass.async_block_till_done()
                assert loaded_entry.state is ConfigEntryState.LOADED
        finally:
            unsubscribe()
    return PlanRun(hass, loaded_entry, robot)
