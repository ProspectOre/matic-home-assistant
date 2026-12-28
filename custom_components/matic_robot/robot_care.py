"""Software updates, a restart, holiday music and the robot's brush roll questions."""

from __future__ import annotations

from collections.abc import Awaitable
from functools import partial
from typing import TYPE_CHECKING

from homeassistant.exceptions import HomeAssistantError

from .client import MaticError, RobotBusyError
from .const import DOMAIN

if TYPE_CHECKING:
    from . import MaticConfigEntry


async def async_install_update(entry: MaticConfigEntry) -> None:
    """Install the robot's waiting software update unless it is busy."""
    await _async_when_idle(entry, install=True)


async def async_restart_robot(entry: MaticConfigEntry) -> None:
    """Restart the robot unless it is busy."""
    await _async_when_idle(entry, install=False)


def trip_running(entry: MaticConfigEntry) -> bool:
    """Say whether a plan or photo trip runs, whose robot is idle between its stops."""
    runtime = entry.runtime_data
    return (
        runtime.photo_tours.running
        or runtime.cleaning_plans.control.has_managed_task(
            runtime.session.info.serial_number
        )
    )


def require_no_trip(entry: MaticConfigEntry) -> None:
    """Refuse while a plan or photo trip runs."""
    if trip_running(entry):
        raise RobotBusyError("A plan or photo trip is running")


async def _async_when_idle(entry: MaticConfigEntry, *, install: bool) -> None:
    """Send a command that takes the robot away from whatever it does.

    The command lock keeps a start from slipping in before the command.
    """
    runtime = entry.runtime_data
    control = runtime.cleaning_plans.control
    serial_number = runtime.session.info.serial_number

    async with control.external_command(serial_number):
        care = runtime.client.care
        command = care.async_install_update if install else care.async_restart
        await async_confirmed(command(partial(require_no_trip, entry)))


async def async_confirmed(command: Awaitable[None]) -> None:
    """Wait for a command, and say in Home Assistant's words why it failed."""
    try:
        await command
    except RobotBusyError as err:
        raise busy_error() from err
    except MaticError as err:
        raise HomeAssistantError(
            translation_domain=DOMAIN, translation_key="robot_command_unconfirmed"
        ) from err


def busy_error() -> HomeAssistantError:
    """Create the error for a robot whose work a command would interrupt."""
    return HomeAssistantError(translation_domain=DOMAIN, translation_key="robot_busy")
