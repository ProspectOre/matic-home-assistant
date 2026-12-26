"""A confirmed robot deletion leaves only local work, even when offline."""

import asyncio
import errno
from unittest.mock import AsyncMock, patch

import pytest
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.storage import Store
from homeassistant.util.file import WriteError

from custom_components.matic_robot import photo_library
from custom_components.matic_robot.client.exceptions import CannotConnectError
from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.photo_library import PhotoLibrary
from tests.test_photo_library import (
    ENTRY_ID,
    ISSUE_ID,
    NOW,
    _frozen,  # noqa: F401
    _id,
    _library,
    _snap,
    folder_fixture,  # noqa: F401
)

DELETE_ISSUE = f"photo_delete_failed_{ENTRY_ID}"


async def _failed_deletion(library, failure):
    library._client.async_delete_photo = AsyncMock()
    if failure == "unlink":
        with (
            patch.object(
                PhotoLibrary,
                "_delete_files_strict",
                side_effect=PermissionError(errno.EACCES, "denied"),
            ),
            pytest.raises(PermissionError),
        ):
            await library.async_delete(_id(1))
        return
    write = Store._async_write_data
    calls = 0

    async def fail_once(store, data):
        nonlocal calls
        calls += 1
        if calls == (1 if failure == "intent" else 2):
            raise WriteError("full")
        await write(store, data)

    with (
        patch.object(Store, "_async_write_data", fail_once),
        pytest.raises(HomeAssistantError),
    ):
        await library.async_delete(_id(1))


@pytest.mark.parametrize("failure", ["unlink", "intent", "index"])
async def test_failed_local_deletion_has_its_own_repair(hass, folder, failure):
    library = _library(hass, _snap(1))
    await library.async_read()
    try:
        await _failed_deletion(library, failure)
        registry = ir.async_get(hass)
        assert registry.async_get_issue(DOMAIN, ISSUE_ID) is None
        issue = registry.async_get_issue(DOMAIN, DELETE_ISSUE)
        assert issue is not None and issue.translation_key == "photo_delete_failed"
        assert issue.translation_placeholders == {"folder": str(folder)}
        assert await library.async_delete(_id(1))
        library._client.async_delete_photo.assert_awaited_once_with(_id(1))
        assert registry.async_get_issue(DOMAIN, DELETE_ISSUE) is None
        assert (await library._store.async_load())["photos"] == []
    finally:
        await library.async_shutdown()


@pytest.mark.parametrize("failure", ["unlink", "intent", "index", "check"])
async def test_storage_timer_finishes_local_work_offline(hass, folder, failure):
    library = _library(hass, _snap(1))
    await library.async_read()
    callbacks = []

    def later(_hass, delay, callback):
        assert delay == 60
        callbacks.append(callback)
        return lambda: None

    async def failed_write(store, data):
        raise WriteError("full")

    with patch.object(photo_library, "async_call_later", later):
        if failure == "check":
            with patch.object(Store, "_async_write_data", failed_write):
                await library.async_file_check(
                    _id(1), photo_library.CheckShot("Stop", 1)
                )
        else:
            await _failed_deletion(library, failure)
        library._client.async_get_tracked_collection_entries.side_effect = (
            CannotConnectError()
        )
        assert len(callbacks) == 1
        callbacks.pop()(NOW)
        await hass.async_block_till_done()
        try:
            data = await library._store.async_load()
            if failure == "check":
                assert data["photos"][0].get("check") is not None
            else:
                assert data["photos"] == []
                assert not (folder / f"{_id(1)}.webp").exists()
                assert not (folder / f"{_id(1)}.preview.webp").exists()
                library._client.async_delete_photo.assert_awaited_once_with(_id(1))
            assert not callbacks
            assert ir.async_get(hass).async_get_issue(DOMAIN, DELETE_ISSUE) is None
        finally:
            await library.async_shutdown()


async def test_retry_after_reload_only_removes_local_files(hass, folder):
    library = _library(hass, _snap(1))
    await library.async_read()
    await _failed_deletion(library, "unlink")
    await library.async_shutdown()

    loaded = _library(hass)
    loaded._client.async_delete_photo = AsyncMock()
    with patch.object(
        PhotoLibrary,
        "_delete_files_strict",
        side_effect=PermissionError(errno.EACCES, "denied"),
    ):
        await loaded.async_load()
    try:
        assert await loaded.async_delete(_id(1))
        loaded._client.async_delete_photo.assert_not_awaited()
        assert loaded.photo(_id(1)) is None
        assert ir.async_get(hass).async_get_issue(DOMAIN, DELETE_ISSUE) is None
    finally:
        await loaded.async_shutdown()


async def test_collection_response_after_shutdown_does_not_write(hass, folder):
    library = _library(hass)

    async def read(*args, **kwargs):
        await library.async_shutdown()
        return [_snap(1)]

    library._client.async_get_tracked_collection_entries.side_effect = read
    assert not await library.async_read()
    assert library.photo_count == 0
    assert not folder.exists()


@pytest.mark.parametrize("failure", ["unlink", "index", "unload", "network"])
async def test_delete_route_reports_which_copy_is_unconfirmed(hass, folder, failure):
    from types import SimpleNamespace

    from tests.test_photo_delete import _delete

    library = _library(hass, _snap(1))
    await library.async_read()

    shutdown = None

    async def remove(photo_id):
        nonlocal shutdown
        if failure == "network":
            raise TimeoutError()
        if failure == "unload":
            shutdown = asyncio.create_task(library.async_shutdown())
            await asyncio.sleep(0)

    async def index_error(store, data):
        raise WriteError("full")

    library._client.async_delete_photo = AsyncMock(side_effect=remove)
    runtime = SimpleNamespace(photos=library)
    try:
        if failure == "unlink":
            with patch.object(
                PhotoLibrary,
                "_delete_files_strict",
                side_effect=PermissionError(errno.EACCES, "denied"),
            ):
                result = await _delete(runtime)
        elif failure == "index":
            with patch.object(Store, "_async_write_data", index_error):
                result = await _delete(runtime)
        else:
            result = await _delete(runtime)
        if failure == "network":
            assert result == (409, {"error": "unconfirmed"})
            assert not library.photo(_id(1)).pending_delete
        else:
            assert result == (503, {"error": "local_cleanup_failed"})
            assert library.photo(_id(1)).pending_delete
        library._client.async_delete_photo.assert_awaited_once_with(_id(1))
    finally:
        if shutdown is not None:
            await shutdown
        await library.async_shutdown()


async def test_reload_waits_for_confirmed_deletion_before_opening_new_index(
    hass, folder
):
    library = _library(hass, _snap(1))
    await library.async_read()
    sent = asyncio.Event()
    release = asyncio.Event()

    async def confirm(photo_id):
        sent.set()
        await release.wait()

    library._client.async_delete_photo = AsyncMock(side_effect=confirm)
    deletion = asyncio.create_task(library.async_delete(_id(1)))
    await sent.wait()
    shutdown = asyncio.create_task(library.async_shutdown())
    await asyncio.sleep(0)
    closed_early = shutdown.done()
    release.set()
    assert not await deletion
    await shutdown
    assert not closed_early
    replacement = _library(hass, _snap(2))
    await replacement.async_load()
    try:
        await replacement.async_read()
        assert replacement.photo(_id(1)) is None
        assert replacement.photo(_id(2)) is not None
        assert not (folder / f"{_id(1)}.webp").exists()
    finally:
        await replacement.async_shutdown()


async def test_old_view_cannot_delete_from_a_reloaded_library(hass, folder):
    from types import SimpleNamespace

    from tests.test_photo_delete import _delete

    old = _library(hass, _snap(1))
    await old.async_read()
    await old.async_shutdown()
    old._client.async_delete_photo = AsyncMock()
    current = _library(hass, _snap(2))
    await current.async_load()
    try:
        await current.async_read()
        result = await _delete(SimpleNamespace(photos=old))
        data = await current._store.async_load()
        assert {photo["photo_id"] for photo in data["photos"]} == {_id(1), _id(2)}
        assert result == (409, {"error": "unconfirmed"})
        old._client.async_delete_photo.assert_not_awaited()
    finally:
        await current.async_shutdown()
