"""Home Assistant goes down right after a Stop, before its plans are saved."""

from __future__ import annotations

import asyncio
from copy import deepcopy
from typing import Any
from unittest.mock import patch

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.helpers.storage import Store
from homeassistant.util.file import WriteError

from custom_components.matic_robot.const import DATA_PLAN_MANAGER, DOMAIN
from custom_components.matic_robot.plan_storage import STORAGE_KEY
from custom_components.matic_robot.plans import CleaningPlanManager

from .hermes_sim import DOCK_PAYLOAD, STOP_PAYLOAD, SimulatedRobot
from .plan_run import VACUUM, PlanRun, expect_finished
from .test_stop_before_save import held_saves, stop_received

NOTES = f"{DOMAIN}.stops"


async def _crash_after(
    hass: HomeAssistant,
    plan: PlanRun,
    robot: SimulatedRobot,
    storage: dict[str, Any],
    service: tuple[str, str],
) -> None:
    """Send the command, then start again from the disk as it was right after."""
    since = len(robot.received())
    with held_saves() as saves:
        command = hass.async_create_task(
            hass.services.async_call(*service, {"entity_id": VACUUM}, blocking=True)
        )
        await stop_received(robot, since)
        async with asyncio.timeout(5):
            while NOTES not in storage:  # noqa: ASYNC110
                await asyncio.sleep(0.01)
        disk = deepcopy({key: storage[key] for key in (STORAGE_KEY, NOTES)})
        saves.error = WriteError("the power went")
        saves.release.set()
        await asyncio.gather(command, return_exceptions=True)
        await hass.config_entries.async_unload(plan.entry.entry_id)
    plan.finished.clear()
    storage.update(disk)
    manager = CleaningPlanManager(hass)
    await manager.async_load()
    hass.data[DOMAIN][DATA_PLAN_MANAGER] = manager


@pytest.mark.parametrize(
    "service",
    [
        ("vacuum", "stop"),
        ("vacuum", "return_to_base"),
        (DOMAIN, "stop_intelligent_cleaning"),
    ],
)
async def test_the_next_start_knows_that_the_run_was_stopped(
    hass: HomeAssistant,
    plan: PlanRun,
    robot: SimulatedRobot,
    hass_storage: dict[str, Any],
    service: tuple[str, str],
) -> None:
    await plan.start("Kitchen", "Study")
    await _crash_after(hass, plan, robot, hass_storage, service)
    sent = len(robot.received())

    assert await hass.config_entries.async_setup(plan.entry.entry_id)
    finished = await plan.wait_for_finished()
    expect_finished(finished, "cancelled", "managed_stop", 0, "idle", "docked")
    assert STOP_PAYLOAD not in robot.received()[sent:]
    # The robot still gets its way home once the stopped clean has ended.
    async with asyncio.timeout(20):
        while DOCK_PAYLOAD not in robot.received()[sent:]:
            await plan.poll()
    assert len(plan.coverage_commands()) == 1


async def test_a_note_goes_with_its_robot_and_a_full_disk_does_not_hide_the_stop(
    plan: PlanRun, robot: SimulatedRobot, hass_storage: dict[str, Any]
) -> None:
    notes = plan.entry.runtime_data.cleaning_plans.stop_notes
    await notes.async_note("one", "run-1")
    await notes.async_note("two", "run-2")
    await notes.async_remove("one")
    await notes.async_remove("one")
    assert list(hass_storage[NOTES]["data"]) == ["two"]

    await plan.start("Kitchen")
    write = Store._async_write_data

    async def full(store: Store[Any], *args: Any) -> None:
        if store.key == NOTES:
            raise WriteError("disk full")
        await write(store, *args)

    with patch.object(Store, "_async_write_data", full):
        await plan.call("vacuum", "stop")
    assert STOP_PAYLOAD in robot.received()
    finished = await plan.outcome()
    assert finished["reason_code"] == "managed_stop"
