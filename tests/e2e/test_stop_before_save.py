"""Stop reaches the robot while Home Assistant is still saving."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Iterator
from contextlib import contextmanager
from typing import Any
from unittest.mock import patch

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.storage import Store
from homeassistant.util.file import WriteError

from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.plan_storage import STORAGE_KEY

from .hermes_sim import STOP_PAYLOAD, SimulatedRobot
from .plan_run import VACUUM, PlanRun


class _HeldSaves:
    """Plan saves that wait until the test lets the disk go on."""

    def __init__(self) -> None:
        self.release = asyncio.Event()
        self.waiting = asyncio.Event()
        self.error: Exception | None = None


@contextmanager
def _held_saves() -> Iterator[_HeldSaves]:
    held = _HeldSaves()
    write = Store._async_write_data

    async def slow(store: Store[Any], *args: Any) -> None:
        if store.key == STORAGE_KEY:
            held.waiting.set()
            await held.release.wait()
            if held.error is not None:
                raise held.error
        await write(store, *args)

    with patch.object(Store, "_async_write_data", slow):
        try:
            yield held
        finally:
            held.release.set()


@pytest.fixture
async def held(plan: PlanRun) -> AsyncIterator[_HeldSaves]:
    await plan.start("Kitchen")
    with _held_saves() as saves:
        yield saves


async def _stop_received(robot: SimulatedRobot, since: int) -> None:
    async with asyncio.timeout(5):
        # The simulator has no event for one received command.
        while STOP_PAYLOAD not in robot.received()[since:]:  # noqa: ASYNC110
            await asyncio.sleep(0.01)


STOPS = pytest.mark.parametrize(
    "service", [("vacuum", "stop"), (DOMAIN, "stop_intelligent_cleaning")]
)


@STOPS
async def test_stop_is_sent_while_its_save_waits(
    hass: HomeAssistant,
    plan: PlanRun,
    robot: SimulatedRobot,
    held: _HeldSaves,
    service: tuple[str, str],
) -> None:
    since = len(robot.received())
    stop = hass.async_create_task(
        hass.services.async_call(*service, {"entity_id": VACUUM}, blocking=True)
    )
    await _stop_received(robot, since)
    assert held.waiting.is_set()
    assert not stop.done()

    held.release.set()
    await stop
    finished = await plan.outcome()
    assert finished["reason_code"] == "managed_stop"
    assert robot.received()[since:].count(STOP_PAYLOAD) == 1


@STOPS
async def test_stop_reports_a_save_that_fails_after_it_was_sent(
    hass: HomeAssistant,
    plan: PlanRun,
    robot: SimulatedRobot,
    held: _HeldSaves,
    service: tuple[str, str],
) -> None:
    since = len(robot.received())
    held.error = WriteError("disk full")
    stop = hass.async_create_task(
        hass.services.async_call(*service, {"entity_id": VACUUM}, blocking=True)
    )
    await _stop_received(robot, since)
    held.release.set()
    with pytest.raises(HomeAssistantError):
        await stop
