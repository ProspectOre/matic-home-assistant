"""Deleting a plan while its new schedule is being saved must not revive it."""

import asyncio
import json
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.http import KEY_HASS
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from homeassistant.util.file import WriteError

from custom_components.matic_robot import plan_schedule_view, plan_schedules
from custom_components.matic_robot.const import DOMAIN
from tests.test_schedule_edit_view import Request

from .test_plan_schedules import Clock
from .test_plan_schedules import clock as clock


async def test_deleted_plan_cannot_leave_a_schedule_for_its_replacement(
    clock: Clock, hass, plan, robot
) -> None:
    async def save_plan(room: str) -> None:
        await plan.call(
            DOMAIN,
            "save_plan",
            name="Evening",
            create_only=True,
            run_behavior="ordered",
            rooms=[{"room": room, "cleaning_mode": "vacuum"}],
        )

    await save_plan("Study")
    at = dt_util.now().replace(second=0, microsecond=0) + timedelta(minutes=5)
    schedules = plan.entry.runtime_data.plan_schedules
    store = schedules._store
    write = store._async_write_data
    entered, release = asyncio.Event(), asyncio.Event()

    async def hold_first_write(data: dict) -> None:
        if not entered.is_set():
            entered.set()
            await release.wait()
        await write(data)

    request = Request(hass_user=SimpleNamespace(is_admin=True))
    request.app = {KEY_HASS: hass}
    request.body = {
        "plan_id": "evening",
        "weekdays": list(plan_schedules.WEEKDAY_NUMBERS),
        "minute": at.hour * 60 + at.minute,
    }
    api = plan_schedule_view.MaticPlanSchedulesView()
    with patch.object(store, "_async_write_data", hold_first_write):
        saving = asyncio.create_task(api.post(request, plan.entry.entry_id))
        await asyncio.wait_for(entered.wait(), 5)
        try:
            await asyncio.wait_for(plan.call(DOMAIN, "delete_plan", plan="evening"), 5)
        finally:
            release.set()
        response = await asyncio.wait_for(saving, 5)
        assert response.status == 204
    await hass.async_block_till_done()
    remaining = len(schedules.all)  # The API also hides rows for missing plans.
    listed = await api.get(request, plan.entry.entry_id)
    visible = json.loads(listed.body)["schedules"]

    await save_plan("Kitchen")  # Reuses the old plan's ID.
    await hass.async_block_till_done()
    (strike,) = clock
    strike(at)
    tasks = [
        task
        for task in asyncio.all_tasks()
        if task.get_name() == f"{DOMAIN} scheduled plans"
    ]
    if tasks:
        await asyncio.wait_for(asyncio.gather(*tasks), 10)
    assert (remaining, visible, robot.session is None, len(schedules.all)) == (
        0,
        [],
        True,
        0,
    )


async def test_reusing_an_id_waits_for_failed_schedule_cleanup(
    hass, plan, robot, caplog
) -> None:
    runtime = plan.entry.runtime_data
    schedules = runtime.plan_schedules

    async def create() -> None:
        await plan.call(
            DOMAIN,
            "save_plan",
            name="Evening",
            create_only=True,
            run_behavior="ordered",
            rooms=[{"room": "Kitchen", "cleaning_mode": "vacuum"}],
        )

    await create()
    await schedules.async_save("evening", ("monday",), 540)
    write = Store._async_write_data

    async def fail_schedule_write(store, data):
        if store is schedules._store:
            raise WriteError("full")
        await write(store, data)

    with patch.object(Store, "_async_write_data", fail_schedule_write):
        await plan.call(DOMAIN, "delete_plan", plan="evening")
        await hass.async_block_till_done()
        assert "Could not match the schedules to the saved plans" in caplog.text
        with pytest.raises(HomeAssistantError):
            await create()
    assert "evening" not in runtime.cleaning_plans.catalog.plans(robot.serial_number)
    assert len(schedules.all) == 1
    await create()
    await schedules.async_load()
    assert not schedules.all
    assert "evening" in runtime.cleaning_plans.catalog.plans(robot.serial_number)


async def test_unrelated_plan_can_be_created_while_schedule_cleanup_fails(
    hass, plan, robot
) -> None:
    runtime = plan.entry.runtime_data
    schedules = runtime.plan_schedules
    await schedules.async_save("deleted", ("monday",), 540)
    with patch.object(
        schedules._store, "_async_write_data", side_effect=HomeAssistantError
    ):
        await plan.call(
            DOMAIN,
            "save_plan",
            name="Morning",
            create_only=True,
            run_behavior="ordered",
            rooms=[{"room": "Study", "cleaning_mode": "vacuum"}],
        )
        await hass.async_block_till_done()
    assert "morning" in runtime.cleaning_plans.catalog.plans(robot.serial_number)
    assert [item.plan_id for item in schedules.all] == ["deleted"]
