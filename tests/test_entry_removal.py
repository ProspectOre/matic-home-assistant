"""Removing the entry waits for the plans to load."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from custom_components.matic_robot import async_remove_entry
from custom_components.matic_robot.const import (
    CONF_SERIAL_NUMBER,
    DATA_PLAN_MANAGER,
    DOMAIN,
)
from tests.test_init import _wifi_survey


async def test_remove_entry_waits_for_published_plan_manager_load(hass) -> None:
    manager = SimpleNamespace(async_remove_robot=AsyncMock())
    load_started = asyncio.Event()
    finish_load = asyncio.Event()

    async def get_manager(_hass):
        load_started.set()
        await finish_load.wait()
        return manager

    hass.data.setdefault(DOMAIN, {})[DATA_PLAN_MANAGER] = manager
    entry = SimpleNamespace(entry_id="entry", data={CONF_SERIAL_NUMBER: "serial"})
    slam_map = SimpleNamespace(async_remove=AsyncMock())
    slam_history = SimpleNamespace(async_remove=AsyncMock())
    with (
        patch(
            "custom_components.matic_robot.async_get_plan_manager",
            side_effect=get_manager,
        ),
        patch("custom_components.matic_robot.clear_slam_scene_cache"),
        patch("custom_components.matic_robot.async_delete_custom_area_issue"),
        patch("custom_components.matic_robot.async_delete_robot_alert_issues"),
        patch("custom_components.matic_robot.SlamMapStore", return_value=slam_map),
        patch("custom_components.matic_robot.RunTrails", autospec=True),
        patch("custom_components.matic_robot.async_remove_photos"),
        patch(
            "custom_components.matic_robot.SlamHistoryStore",
            return_value=slam_history,
        ),
        patch(
            "custom_components.matic_robot.WifiSurveyStore", return_value=_wifi_survey()
        ),
    ):
        removing = asyncio.create_task(async_remove_entry(hass, entry))
        await load_started.wait()
        manager.async_remove_robot.assert_not_awaited()
        finish_load.set()
        await removing

    manager.async_remove_robot.assert_awaited_once_with("serial")
