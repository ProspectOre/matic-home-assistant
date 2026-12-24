"""A robot that serves everything except its discovery identity request."""

from __future__ import annotations

import pytest
from grpclib.const import Status
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.helpers import device_registry as dr
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.matic_robot.client.auth import HermesCredential
from custom_components.matic_robot.client.exceptions import ProtocolError
from custom_components.matic_robot.const import DOMAIN

from .conftest import hermes_client
from .hermes_sim import RunningSimulator, SimulatedRobot
from .plan_run import VACUUM


def _refuse(robot: SimulatedRobot, status: Status = Status.UNAVAILABLE) -> None:
    robot.faults.refuse("bot_info", status)


def _device(hass: HomeAssistant, entry: MockConfigEntry) -> dr.DeviceEntry:
    device = dr.async_get(hass).async_get_device_by_identifier(
        (DOMAIN, str(entry.unique_id)), entry.entry_id
    )
    assert device is not None
    return device


async def test_a_restart_keeps_the_robot_when_it_refuses_its_identity(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    caplog: pytest.LogCaptureFixture,
) -> None:
    before = _device(hass, loaded_entry)
    _refuse(robot)

    assert await hass.config_entries.async_reload(loaded_entry.entry_id)
    await hass.async_block_till_done()

    assert loaded_entry.state is ConfigEntryState.LOADED
    assert hass.states.get(VACUUM).state == "docked"
    after = _device(hass, loaded_entry)
    assert (after.name, after.hw_version) == (before.name, before.hw_version)
    assert "refused its identity request (UNAVAILABLE" in caplog.text


async def test_first_start_without_a_saved_device_still_loads(
    hass: HomeAssistant, config_entry: MockConfigEntry, robot: SimulatedRobot
) -> None:
    _refuse(robot, Status.UNIMPLEMENTED)
    config_entry.add_to_hass(hass)

    assert await hass.config_entries.async_setup(config_entry.entry_id)
    await hass.async_block_till_done()

    assert _device(hass, config_entry).name
    assert await hass.config_entries.async_unload(config_entry.entry_id)


@pytest.mark.parametrize(
    "missing", ["credential", "certificate_fingerprint", "serial_number", "hostname"]
)
async def test_a_refusal_counts_unless_the_connection_proves_the_identity(
    simulator: RunningSimulator,
    credential: HermesCredential,
    robot: SimulatedRobot,
    missing: str,
) -> None:
    _refuse(robot)
    async with hermes_client(simulator, credential) as client:
        info = await client.async_get_info()
        assert not info.answered
        assert info.serial_number == robot.serial_number
        setattr(client._connection, f"_{missing}", None)
        with pytest.raises(ProtocolError, match="service unavailable"):
            await client.async_get_info()


async def test_a_status_that_cannot_be_read_leaves_the_name_empty(
    simulator: RunningSimulator, credential: HermesCredential, robot: SimulatedRobot
) -> None:
    _refuse(robot)
    async with hermes_client(simulator, credential) as client:
        assert (await client.async_get_info()).name == robot.name
        robot.set_property("kabuki_state", b"\x0a\xff")
        assert (await client.async_get_info()).name == ""


async def test_a_standing_refusal_warns_once_until_the_robot_answers_again(
    simulator: RunningSimulator,
    credential: HermesCredential,
    robot: SimulatedRobot,
    caplog: pytest.LogCaptureFixture,
) -> None:
    async with hermes_client(simulator, credential) as client:
        for _ in range(2):
            _refuse(robot)
            for _ in range(3):
                assert not (await client.async_get_info()).answered
            robot.faults.clear()
            assert (await client.async_get_info()).answered
    refusals = [r for r in caplog.records if "refused its identity" in r.message]
    assert [record.levelname for record in refusals] == [
        "WARNING",
        "DEBUG",
        "DEBUG",
    ] * 2
