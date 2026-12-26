"""Storage failures must not strand connections or kill map history collection."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from homeassistant.exceptions import HomeAssistantError

from custom_components.matic_robot import async_setup_entry, async_unload_entry
from custom_components.matic_robot import slam_history_collector as collector
from custom_components.matic_robot.const import (
    CONF_SERIAL_NUMBER,
    DATA_FIRMWARE_TRACKER,
    DATA_PLAN_MANAGER,
    DOMAIN,
)
from custom_components.matic_robot.plan_model import AreaBindingUpgradeResult
from custom_components.matic_robot.workspace_socket import DATA_WORKSPACE_SOCKET
from tests.session_fakes import stub_viewpoints as stub_viewpoints
from tests.test_init import _entry, _wifi_survey
from tests.test_init import robot_session as robot_session
from tests.test_slam_history import _floor_plan, _identity


async def test_failed_setup_cleanup_preserves_original_error_and_stops_session() -> (
    None
):
    plans = MagicMock()
    plans.ledger.async_set_native_cleanings_enabled = AsyncMock()
    plans.catalog.async_upgrade_area_bindings = AsyncMock(
        return_value=AreaBindingUpgradeResult(0, False)
    )
    plans.ledger.async_process_native_history = AsyncMock(return_value=False)
    hass = SimpleNamespace(
        config=SimpleNamespace(time_zone="UTC"),
        config_entries=SimpleNamespace(
            async_forward_entry_setups=AsyncMock(
                side_effect=RuntimeError("setup failed")
            )
        ),
        data={
            DOMAIN: {
                DATA_PLAN_MANAGER: plans,
                DATA_FIRMWARE_TRACKER: MagicMock(),
                DATA_WORKSPACE_SOCKET: MagicMock(),
            }
        },
    )
    client = MagicMock(async_shutdown=AsyncMock())
    client.async_get_cleaning_session_snapshot = AsyncMock(
        return_value=((), "revision")
    )
    slam_map = MagicMock(
        async_load=AsyncMock(), async_prime=AsyncMock(), async_shutdown=AsyncMock()
    )
    history = SimpleNamespace(
        async_load=AsyncMock(),
        async_expire_trash_until_closed=AsyncMock(),
        async_shutdown=AsyncMock(side_effect=HomeAssistantError("private")),
    )
    wifi = _wifi_survey()
    photos = MagicMock()
    photos.return_value.async_load = AsyncMock()
    photos.return_value.async_shutdown = AsyncMock(
        side_effect=HomeAssistantError("private")
    )
    with (
        patch("custom_components.matic_robot.MaticHermesClient", return_value=client),
        patch("custom_components.matic_robot.HermesCredential.from_storage"),
        patch("custom_components.matic_robot.async_upgrade_default_entities"),
        patch("custom_components.matic_robot.SlamMapStore", return_value=slam_map),
        patch("custom_components.matic_robot.RunTrails", autospec=True),
        patch("custom_components.matic_robot.PhotoLibrary", photos),
        patch("custom_components.matic_robot.SlamHistoryStore", return_value=history),
        patch("custom_components.matic_robot.WifiSurveyStore", return_value=wifi),
        pytest.raises(RuntimeError, match="setup failed"),
    ):
        await async_setup_entry(hass, _entry())
    history.async_shutdown.assert_awaited_once()
    slam_map.async_shutdown.assert_awaited_once()
    client.async_shutdown.assert_awaited_once()


@pytest.mark.parametrize("map_changed", [False, True])
async def test_history_collector_retries_after_write_failure(
    map_changed: bool, caplog
) -> None:
    floor = _floor_plan()
    listeners = []
    slam_map = SimpleNamespace(
        revision=4,
        topology_changed_at=1.0,
        map_complete=True,
        mission_identity=_identity(),
        async_add_listener=MagicMock(
            side_effect=lambda listener: listeners.append(listener) or (lambda: None)
        ),
    )
    done = asyncio.Event()
    calls = 0
    attempts = []
    loop = asyncio.get_running_loop()

    async def add(*_args, **_kwargs):
        nonlocal calls
        calls += 1
        attempts.append(loop.time())
        if calls == 1:
            if map_changed:
                listeners[0]()
            raise HomeAssistantError("private")
        done.set()

    history = SimpleNamespace(async_add=add)
    with (
        patch.object(collector, "MAP_SETTLE_SECONDS", 0),
        patch.object(collector, "MIN_HISTORY_INTERVAL_SECONDS", 0.05),
        patch.object(
            collector, "_async_history_scene", AsyncMock(return_value=b"scene")
        ),
    ):
        task = asyncio.create_task(
            collector.async_collect_slam_history(None, slam_map, history, lambda: floor)
        )
        try:
            await asyncio.wait_for(done.wait(), 1)
        finally:
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
    assert calls == 2
    assert attempts[1] - attempts[0] >= 0.05
    assert "Could not save map history" in caplog.text
    assert "private" not in caplog.text


async def test_unload_finishes_when_final_saves_fail() -> None:
    plans = SimpleNamespace(
        control=SimpleNamespace(
            begin_command_teardown=MagicMock(),
            async_cancel_and_wait=AsyncMock(),
            async_close_command_admission_and_wait=AsyncMock(),
        ),
        repository=SimpleNamespace(async_close_metadata_admission_and_wait=AsyncMock()),
    )
    data = SimpleNamespace(
        cleaning_plans=plans,
        photo_tours=SimpleNamespace(async_shutdown=AsyncMock()),
        room_catalog=SimpleNamespace(async_flush=AsyncMock()),
        run_trails=SimpleNamespace(async_shutdown=AsyncMock()),
        wifi_survey=SimpleNamespace(async_shutdown=AsyncMock()),
        photos=SimpleNamespace(
            async_shutdown=AsyncMock(side_effect=HomeAssistantError("private"))
        ),
        slam_history=SimpleNamespace(
            async_shutdown=AsyncMock(side_effect=HomeAssistantError("private"))
        ),
        slam_map=SimpleNamespace(async_shutdown=AsyncMock()),
        session=SimpleNamespace(async_stop=AsyncMock()),
    )
    entry = SimpleNamespace(
        entry_id="entry",
        disabled_by=None,
        data={CONF_SERIAL_NUMBER: "synthetic"},
        runtime_data=data,
    )
    hass = SimpleNamespace(
        config_entries=SimpleNamespace(
            async_unload_platforms=AsyncMock(return_value=True)
        )
    )
    with (
        patch(
            "custom_components.matic_robot.existing_photo_attachment_source",
            return_value=None,
        ),
        patch("custom_components.matic_robot.clear_slam_scene_cache") as clear,
    ):
        assert await async_unload_entry(hass, entry)
    data.slam_map.async_shutdown.assert_awaited_once()
    data.session.async_stop.assert_awaited_once()
    clear.assert_called_once()


async def test_history_retry_wait_is_cancellable() -> None:
    failed = asyncio.Event()
    remove = MagicMock()
    slam_map = SimpleNamespace(
        revision=4,
        topology_changed_at=1.0,
        map_complete=True,
        mission_identity=_identity(),
        async_add_listener=MagicMock(return_value=remove),
    )

    async def fail(*_args, **_kwargs):
        failed.set()
        raise HomeAssistantError

    with (
        patch.object(collector, "MAP_SETTLE_SECONDS", 0),
        patch.object(collector, "MIN_HISTORY_INTERVAL_SECONDS", 60),
        patch.object(
            collector, "_async_history_scene", AsyncMock(return_value=b"scene")
        ),
    ):
        task = asyncio.create_task(
            collector.async_collect_slam_history(
                None, slam_map, SimpleNamespace(async_add=fail), _floor_plan
            )
        )
        await asyncio.wait_for(failed.wait(), 1)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    remove.assert_called_once()
