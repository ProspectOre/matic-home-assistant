"""Schedule writes and cleanup around a saved plan's deletion."""

import asyncio
from unittest.mock import AsyncMock, patch

from custom_components.matic_robot.plan_repository import PlanRepository
from custom_components.matic_robot.plan_schedules import LastStart
from tests.test_plan_schedules import NINE, Robot
from tests.test_plan_schedules import robot as robot
from tests.test_plan_schedules import utc as utc


async def test_old_result_and_claim_cannot_restore_a_replaced_row(robot: Robot) -> None:
    schedules = robot.schedules
    (old,) = schedules.all
    await schedules.async_set_enabled(old, False)
    (new,) = schedules.all
    await schedules.async_put(old, last=LastStart(NINE, "started"))
    assert schedules.all == (new,) and not new.enabled
    await schedules.async_delete(old.schedule_id)
    assert await schedules.async_claim(old, NINE) is None
    assert schedules.all == ()


async def test_cleanup_does_not_remove_a_later_plans_schedule(robot: Robot) -> None:
    schedules = robot.schedules
    pending = []
    with patch.object(
        type(robot.entry),
        "async_create_task",
        side_effect=lambda _hass, task: pending.append(task),
    ):
        del robot.plans["morning"]
        robot.plans_changed()
        robot.plans["later"] = {"name": "Later", "enabled": True}
        await schedules.async_save("later", ("monday",), 540)
    await asyncio.gather(*pending)
    await schedules.async_load()
    assert [row.plan_id for row in schedules.all] == ["later"]


async def test_unloading_an_old_entry_keeps_the_live_schedule_store(hass) -> None:
    repository = PlanRepository(hass)
    old, current = AsyncMock(), AsyncMock()
    unload_old = repository.async_bind_schedule_cleanup("robot", old)
    unload_current = repository.async_bind_schedule_cleanup("robot", current)
    unload_old()
    await repository.async_prepare_plan_id("robot", "morning")
    current.assert_awaited_once_with("morning")
    assert "robot" not in repository.data["robots"]
    old.assert_not_awaited()
    unload_current()
    await repository.async_prepare_plan_id("robot", "morning")
    current.assert_awaited_once()
