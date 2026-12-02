"""Unload and teardown lifecycle regressions."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from homeassistant.exceptions import HomeAssistantError

from custom_components.matic_robot import async_unload_entry
from custom_components.matic_robot.const import (
    CONF_SERIAL_NUMBER,
    DOMAIN,
)
from custom_components.matic_robot.media_source import DATA_PHOTO_ATTACHMENT_SOURCE
from custom_components.matic_robot.photo_tours import PhotoTours
from custom_components.matic_robot.plans import CleaningPlanManager
from tests.init_fakes import _wifi_survey
from tests.init_fakes import robot_session as _robot_session_fixture  # noqa: F401


@pytest.mark.parametrize("unload_ok", [True, False])
@pytest.mark.parametrize("disabled", [True, False])
@pytest.mark.parametrize("stopping", [True, False])
async def test_unload_closes_client_only_after_all_platforms_unload(
    unload_ok, disabled, stopping
) -> None:
    client = MagicMock()
    client.async_shutdown = AsyncMock()
    slam_map = SimpleNamespace(async_shutdown=AsyncMock())
    slam_history = SimpleNamespace(async_shutdown=AsyncMock())
    run_trails = SimpleNamespace(async_shutdown=AsyncMock())
    plans = SimpleNamespace(
        repository=SimpleNamespace(async_close_metadata_admission_and_wait=AsyncMock()),
        control=SimpleNamespace(
            async_cancel_and_wait=AsyncMock(),
            async_close_command_admission_and_wait=AsyncMock(),
            begin_command_teardown=MagicMock(),
            reopen_metadata_admission=MagicMock(),
            pending_stop_run_id=MagicMock(return_value=None),
        ),
        ledger=SimpleNamespace(),
        recovery=SimpleNamespace(
            async_retire_recovery=AsyncMock(), recovery_run=MagicMock(return_value=None)
        ),
    )
    entry = SimpleNamespace(
        entry_id="entry",
        disabled_by="user" if disabled else None,
        data={CONF_SERIAL_NUMBER: "synthetic-serial"},
        runtime_data=SimpleNamespace(
            session=SimpleNamespace(async_stop=client.async_shutdown),
            slam_map=slam_map,
            slam_history=slam_history,
            run_trails=run_trails,
            wifi_survey=_wifi_survey(),
            photos=SimpleNamespace(async_shutdown=AsyncMock()),
            photo_tours=PhotoTours(),
            cleaning_plans=plans,
        ),
    )
    scene_view = SimpleNamespace(clear_entry=MagicMock())
    floor_layers_view = SimpleNamespace(clear_entry=MagicMock())
    run_thumbnail_view = SimpleNamespace(clear_entry=MagicMock())
    photo_source = SimpleNamespace(
        activate_entry=MagicMock(), async_release_entry=AsyncMock()
    )
    from custom_components.matic_robot.frontend import (
        DATA_FLOOR_LAYERS_VIEW,
        DATA_RUN_THUMBNAIL_VIEW,
        DATA_SLAM_SCENE_VIEW,
    )

    hass = SimpleNamespace(
        is_stopping=stopping,
        config_entries=SimpleNamespace(
            async_unload_platforms=AsyncMock(return_value=unload_ok)
        ),
        data={
            DOMAIN: {DATA_PHOTO_ATTACHMENT_SOURCE: photo_source},
            DATA_SLAM_SCENE_VIEW: scene_view,
            DATA_FLOOR_LAYERS_VIEW: floor_layers_view,
            DATA_RUN_THUMBNAIL_VIEW: run_thumbnail_view,
        },
    )

    assert await async_unload_entry(hass, entry) is unload_ok
    plans.control.async_cancel_and_wait.assert_awaited_once_with(
        "synthetic-serial", preserve_run=not disabled
    )
    plans.control.begin_command_teardown.assert_called_once_with("synthetic-serial")
    plans.control.async_close_command_admission_and_wait.assert_awaited_once_with(
        "synthetic-serial"
    )
    plans.repository.async_close_metadata_admission_and_wait.assert_awaited_once_with(
        "synthetic-serial"
    )
    assert plans.control.reopen_metadata_admission.called is not unload_ok
    # A failed unload leaves the entry loaded, so it takes tours again.
    assert entry.runtime_data.photo_tours._closed is unload_ok
    if disabled:
        plans.recovery.async_retire_recovery.assert_awaited_once_with(
            "synthetic-serial", "config_entry_unload"
        )
    else:
        plans.recovery.async_retire_recovery.assert_not_awaited()
    assert client.async_shutdown.called is unload_ok
    assert entry.runtime_data.photos.async_shutdown.called is unload_ok
    assert scene_view.clear_entry.called is unload_ok
    assert floor_layers_view.clear_entry.called is unload_ok
    assert run_thumbnail_view.clear_entry.called is unload_ok
    if unload_ok:
        photo_source.async_release_entry.assert_awaited_once_with("entry")
    else:
        photo_source.async_release_entry.assert_not_awaited()
    assert slam_map.async_shutdown.await_count == int(unload_ok)
    assert slam_history.async_shutdown.await_count == int(unload_ok)
    assert run_trails.async_shutdown.await_count == int(unload_ok)


async def test_unload_fences_external_command_before_managed_cleanup_wait(
    hass, monkeypatch
) -> None:
    """External dispatch closes synchronously while managed cleanup can settle."""
    from custom_components.matic_robot.frontend import (
        DATA_SLAM_SCENE_VIEW,
    )

    manager = CleaningPlanManager(hass)
    serial = "synthetic-serial"
    token = manager.control.begin_managed_motion(serial)
    cleanup_started = asyncio.Event()
    release_cleanup = asyncio.Event()
    dispatched: list[str] = []

    async def hold_existing_cleanup(_serial: str, *, preserve_run: bool) -> None:
        assert preserve_run
        async with manager.control.managed_command(
            serial, token, teardown_cleanup=True
        ):
            cleanup_started.set()
            await release_cleanup.wait()

    manager.control.async_cancel_and_wait = hold_existing_cleanup
    client = SimpleNamespace(async_shutdown=AsyncMock())
    slam_map = SimpleNamespace(async_shutdown=AsyncMock())
    slam_history = SimpleNamespace(async_shutdown=AsyncMock())
    run_trails = SimpleNamespace(async_shutdown=AsyncMock())
    entry = SimpleNamespace(
        entry_id="entry",
        disabled_by=None,
        data={CONF_SERIAL_NUMBER: serial},
        runtime_data=SimpleNamespace(
            cleaning_plans=manager,
            session=SimpleNamespace(async_stop=client.async_shutdown),
            slam_map=slam_map,
            slam_history=slam_history,
            run_trails=run_trails,
            wifi_survey=_wifi_survey(),
            photos=SimpleNamespace(async_shutdown=AsyncMock()),
            photo_tours=PhotoTours(),
        ),
    )
    scene_view = SimpleNamespace(clear_entry=MagicMock())
    hass.data[DATA_SLAM_SCENE_VIEW] = scene_view
    monkeypatch.setattr(
        hass.config_entries,
        "async_unload_platforms",
        AsyncMock(return_value=True),
    )

    unload = asyncio.create_task(async_unload_entry(hass, entry))
    external: asyncio.Task[None] | None = None
    try:
        await asyncio.wait_for(cleanup_started.wait(), timeout=3)

        async def external_dispatch() -> None:
            async with manager.control.external_command(serial):
                dispatched.append("sent")

        external = asyncio.create_task(external_dispatch())
        await asyncio.sleep(0)
        assert external.done()
        with pytest.raises(HomeAssistantError, match="unavailable during unload"):
            await external
        assert dispatched == []
        release_cleanup.set()
    finally:
        release_cleanup.set()
        await asyncio.gather(unload, return_exceptions=True)
        if external is not None and not external.done():
            external.cancel()
            await asyncio.gather(external, return_exceptions=True)

    client.async_shutdown.assert_awaited_once()
    with pytest.raises(HomeAssistantError, match="unavailable during unload"):
        manager.control.require_command_admission(serial)


async def test_teardown_allows_only_existing_managed_token_cleanup(
    hass, monkeypatch
) -> None:
    """The staged fence preserves cleanup for the current managed owner only."""
    manager = CleaningPlanManager(hass)
    serial = "synthetic-serial"
    token = manager.control.begin_managed_motion(serial)
    persistence_started = asyncio.Event()
    release_persistence = asyncio.Event()
    dispatched: list[str] = []

    async def delay_reconciliation_removal(_serial: str, _removed: bool) -> None:
        persistence_started.set()
        await release_persistence.wait()

    monkeypatch.setattr(
        manager.control,
        "async_persist_reconciliation_removal",
        delay_reconciliation_removal,
    )

    async def managed_cleanup() -> None:
        async with manager.control.managed_command(
            serial, token, teardown_cleanup=True
        ):
            dispatched.append("managed")

    command = asyncio.create_task(managed_cleanup())
    try:
        await asyncio.wait_for(persistence_started.wait(), timeout=3)
        manager.control.begin_command_teardown(serial)
        with pytest.raises(HomeAssistantError, match="unavailable during unload"):
            manager.control.begin_managed_motion(serial)
        release_persistence.set()
        await command
        assert dispatched == ["managed"]
        with pytest.raises(HomeAssistantError, match="unavailable during unload"):
            async with manager.control.managed_command(serial, token):
                dispatched.append("clean")
        assert dispatched == ["managed"]
    finally:
        release_persistence.set()
        if not command.done():
            command.cancel()
            await asyncio.gather(command, return_exceptions=True)


@pytest.mark.parametrize(
    ("recovery_run", "pending_stop_run_id"),
    [({"run_id": "run"}, None), (None, "run")],
    ids=["recovery", "pending_stop_settlement"],
)
async def test_failed_enabled_unload_reschedules_recovery(
    hass, recovery_run, pending_stop_run_id
) -> None:
    """A failed platform unload must not strand a preserved run or its stop."""
    plans = SimpleNamespace(
        repository=SimpleNamespace(async_close_metadata_admission_and_wait=AsyncMock()),
        control=SimpleNamespace(
            async_cancel_and_wait=AsyncMock(),
            async_close_command_admission_and_wait=AsyncMock(),
            begin_command_teardown=MagicMock(),
            reopen_metadata_admission=MagicMock(),
            pending_stop_run_id=MagicMock(return_value=pending_stop_run_id),
        ),
        ledger=SimpleNamespace(),
        recovery=SimpleNamespace(
            recovery_run=MagicMock(return_value=recovery_run),
            async_retire_recovery=AsyncMock(),
        ),
    )
    target_tasks = []

    def capture_task(_hass, target, name):
        target_tasks.append((target, name))
        target.close()

    entry = SimpleNamespace(
        disabled_by=None,
        data={CONF_SERIAL_NUMBER: "serial"},
        entry_id="entry",
        async_create_background_task=MagicMock(side_effect=capture_task),
        runtime_data=SimpleNamespace(cleaning_plans=plans, photo_tours=PhotoTours()),
    )
    hass.config_entries.async_unload_platforms = AsyncMock(return_value=False)
    await async_unload_entry(hass, entry)
    plans.control.reopen_metadata_admission.assert_called_once_with("serial")
    entry.async_create_background_task.assert_called_once()
    assert target_tasks[0][1] == f"{DOMAIN} managed run recovery after unload failure"


async def test_failed_shutdown_unload_does_not_resume_recovery(hass) -> None:
    plans = SimpleNamespace(
        repository=SimpleNamespace(async_close_metadata_admission_and_wait=AsyncMock()),
        control=SimpleNamespace(
            async_cancel_and_wait=AsyncMock(),
            async_close_command_admission_and_wait=AsyncMock(),
            begin_command_teardown=MagicMock(),
            reopen_metadata_admission=MagicMock(),
            pending_stop_run_id=MagicMock(return_value="run"),
        ),
        ledger=SimpleNamespace(),
        recovery=SimpleNamespace(
            recovery_run=MagicMock(return_value={"run_id": "run"}),
            async_retire_recovery=AsyncMock(),
        ),
    )
    entry = SimpleNamespace(
        disabled_by=None,
        data={CONF_SERIAL_NUMBER: "serial"},
        entry_id="entry",
        async_create_background_task=MagicMock(),
        runtime_data=SimpleNamespace(cleaning_plans=plans, photo_tours=PhotoTours()),
    )
    hass.is_stopping = True
    hass.config_entries.async_unload_platforms = AsyncMock(return_value=False)
    await async_unload_entry(hass, entry)
    plans.control.reopen_metadata_admission.assert_called_once_with("serial")
    entry.async_create_background_task.assert_not_called()
