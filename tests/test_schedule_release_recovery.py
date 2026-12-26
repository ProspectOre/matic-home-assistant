"""Recover failed writes for released claims and final results."""

import asyncio
from unittest.mock import patch

import pytest
from homeassistant.exceptions import HomeAssistantError

from custom_components.matic_robot.scheduled_start import (
    ScheduledStartDeferred,
    ScheduledStartUnconfirmed,
)
from tests.test_plan_schedules import MINUTE, NINE, Robot, _schedule
from tests.test_plan_schedules import robot as robot
from tests.test_plan_schedules import utc as utc


async def test_failed_cancelled_claim_release_is_retried(robot: Robot) -> None:
    store = robot.schedules
    await store.async_put(_schedule(schedule_id="other", weekdays=("monday",)))
    save = store._store.async_save
    edits = []
    writes = 0

    async def write(data):
        nonlocal writes
        writes += 1
        if writes == 1:
            edits.append(asyncio.create_task(store.async_delete("s-1")))
            await asyncio.sleep(0)
        if writes == 3:
            raise HomeAssistantError
        await save(data)

    with patch.object(store._store, "async_save", write):
        await robot.at(NINE)
        await asyncio.gather(*edits)
        assert not robot.calls
        assert store.get("other").last.result == "starting"
        await robot.at(NINE + MINUTE)
    assert [call.data["plan"] for call in robot.calls] == ["morning"]
    assert store.get("other").last.result == "started"


async def test_failed_deferred_claim_release_is_retried(robot: Robot) -> None:
    store = robot.schedules
    save = store._store.async_save

    async def write(data):
        if any(row["waiting_reason"] for row in data["schedules"]):
            raise HomeAssistantError
        await save(data)

    robot.refusal = ScheduledStartDeferred("robot_busy")
    with patch.object(store._store, "async_save", write):
        await robot.at(NINE)
        assert store.get("s-1").last.result == "starting"
    robot.refusal = None
    await robot.at(NINE + MINUTE)
    assert len(robot.calls) == 2
    assert store.get("s-1").last.result == "started"


@pytest.mark.parametrize("change", ["edit", "delete"])
async def test_pending_release_leaves_changed_rows_alone(
    robot: Robot, change: str
) -> None:
    store = robot.schedules
    save = store._store.async_save

    async def write(data):
        if any(row["waiting_reason"] for row in data["schedules"]):
            raise HomeAssistantError
        await save(data)

    robot.refusal = ScheduledStartDeferred("robot_busy")
    with patch.object(store._store, "async_save", write):
        await robot.at(NINE)
    if change == "edit":
        await store.async_set_enabled(store.get("s-1"), False)
    else:
        await store.async_delete("s-1")
    robot.refusal = None
    await robot.at(NINE + MINUTE)
    assert len(robot.calls) == 1
    assert not store.has_pending_results
    if change == "edit":
        assert not store.get("s-1").enabled
    else:
        assert store.get("s-1") is None


async def test_a_failed_release_retry_waits_for_another_tick(robot: Robot) -> None:
    store = robot.schedules
    save = store._store.async_save

    async def write(data):
        if any(row["waiting_reason"] for row in data["schedules"]):
            raise HomeAssistantError
        await save(data)

    robot.refusal = ScheduledStartDeferred("robot_busy")
    with patch.object(store._store, "async_save", write):
        await robot.at(NINE)
        robot.refusal = None
        await robot.at(NINE + MINUTE)
        assert store.has_pending_results
        assert len(robot.calls) == 1
    await robot.at(NINE + 2 * MINUTE)
    assert len(robot.calls) == 2
    assert not store.has_pending_results


@pytest.mark.parametrize("uncertain", [True, False])
async def test_failed_result_write_is_retried_without_another_start(
    robot: Robot, uncertain: bool
) -> None:
    store = robot.schedules
    save = store._store.async_save

    async def write(data):
        if robot.calls:
            raise HomeAssistantError
        await save(data)

    if uncertain:
        robot.refusal = ScheduledStartUnconfirmed()
    with patch.object(store._store, "async_save", write):
        await robot.at(NINE)
        await robot.at(NINE + MINUTE)
        assert store.get("s-1").last.result == "starting"
    await robot.at(NINE + 2 * MINUTE)
    assert len(robot.calls) == 1
    await store.async_load()
    last = store.get("s-1").last
    assert last.result == ("skipped" if uncertain else "started")
    assert last.reason == ("unconfirmed" if uncertain else None)
