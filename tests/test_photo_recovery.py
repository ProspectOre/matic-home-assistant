"""Photo recovery across failed writes, deletion and interrupted loads."""

from __future__ import annotations

import errno
from dataclasses import replace
from datetime import timedelta
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.storage import Store
from homeassistant.util.file import WriteError

from custom_components.matic_robot import photo_library
from custom_components.matic_robot.client.exceptions import CannotConnectError
from custom_components.matic_robot.photo_library import PhotoLibrary
from tests.test_photo_library import (
    ISSUE_ID,
    NOW,
    PREVIEW,
    STORAGE_KEY,
    WEBP,
    _frozen,  # noqa: F401
    _id,
    _library,
    _snap,
    folder_fixture,  # noqa: F401
)


async def test_missing_preview_keeps_original(hass, folder):
    library = _library(hass, _snap(1))
    await library.async_read()
    await library.async_set_starred(_id(1), True)
    await library.async_shutdown()
    (folder / f"{_id(1)}.preview.webp").unlink()
    loaded = _library(hass)
    await loaded.async_load()
    assert loaded.photo(_id(1)).starred
    assert not loaded.photo(_id(1)).has_preview
    assert await loaded.async_image(_id(1)) == WEBP
    await loaded.async_shutdown()


async def test_unreadable_stat_keeps_original(hass, folder):
    library = _library(hass, _snap(1))
    await library.async_read()
    await library.async_shutdown()
    original_stat = Path.stat

    def stat(path, *args, **kwargs):
        if path == folder / f"{_id(1)}.webp":
            raise PermissionError(errno.EACCES, "denied")
        return original_stat(path, *args, **kwargs)

    loaded = _library(hass)
    with patch.object(Path, "stat", stat):
        await loaded.async_load()
    assert loaded.photo(_id(1)) is not None
    assert await loaded.async_image(_id(1)) == WEBP
    await loaded.async_shutdown()


async def test_unrecorded_finished_photo_survives_load_until_robot_read(
    hass, folder, hass_storage
):
    library = _library(hass, _snap(1), _snap(2))
    await library.async_read()
    await library.async_shutdown()
    # Simulate a crash before the second image record was saved.
    hass_storage[STORAGE_KEY]["data"]["photos"] = [
        record
        for record in hass_storage[STORAGE_KEY]["data"]["photos"]
        if record["photo_id"] != _id(2)
    ]
    loaded = _library(hass, _snap(1), _snap(2))
    await loaded.async_load()
    assert (folder / f"{_id(2)}.webp").read_bytes() == WEBP
    await loaded.async_read()
    assert loaded.photo(_id(2)) is not None
    await loaded.async_shutdown()


@pytest.mark.parametrize("value", [None, 7, {}])
async def test_malformed_photo_list(hass, hass_storage, value):
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {"photos": value},
    }
    library = _library(hass)
    await library.async_load()
    assert library.photo_count == 0
    await library.async_shutdown()


@pytest.mark.parametrize("blocked_suffix", [".webp", ".preview.webp"])
async def test_delete_failure_is_recovered_on_load(hass, folder, blocked_suffix):
    library = _library(hass, _snap(1))
    await library.async_read()
    library._client.async_delete_photo = AsyncMock()
    original_unlink = Path.unlink

    def unlink(path, *args, **kwargs):
        if path == folder / f"{_id(1)}{blocked_suffix}":
            raise PermissionError(errno.EACCES, "denied")
        return original_unlink(path, *args, **kwargs)

    with patch.object(Path, "unlink", unlink), pytest.raises(OSError):
        await library.async_delete(_id(1))
    assert library.photo(_id(1)) is not None
    await library.async_shutdown()
    loaded = _library(hass)
    await loaded.async_load()
    assert loaded.photo(_id(1)) is None
    assert not (folder / f"{_id(1)}.webp").exists()
    assert not (folder / f"{_id(1)}.preview.webp").exists()
    await loaded.async_shutdown()


async def test_failed_record_write_rolls_back_star(hass, folder):
    library = _library(hass, _snap(1))
    await library.async_read()
    assert library.photo(_id(1)) is not None

    async def fail_write(_store, _data):
        raise WriteError("full")

    with (
        patch.object(Store, "_async_write_data", fail_write),
        pytest.raises(HomeAssistantError),
    ):
        await library.async_set_starred(_id(1), True)
    assert not library.photo(_id(1)).starred
    await library.async_shutdown()


async def test_photo_storage_failure_retries_collection(hass, folder):
    library = _library(hass, _snap(1))
    callbacks = []

    def later(_hass, _delay, action):
        callbacks.append(action)
        return lambda: None

    with (
        patch.object(photo_library, "async_call_later", later, create=True),
        patch.object(PhotoLibrary, "_write", side_effect=OSError(errno.ENOSPC, "full")),
    ):
        await library.async_read()
    assert callbacks
    callbacks.pop()(NOW)
    await hass.async_block_till_done()
    assert library.photo(_id(1)) is not None
    await library.async_shutdown()


async def test_empty_read_does_not_clear_photo_write_repair(hass, folder):
    library = _library(hass, _snap(1))
    issues = ir.async_get(hass)
    try:
        with patch.object(
            PhotoLibrary, "_write", side_effect=PermissionError(errno.EACCES, "denied")
        ):
            await library.async_read()
        assert issues.async_get_issue(photo_library.DOMAIN, ISSUE_ID) is not None

        library._client.async_get_tracked_collection_entries.return_value = ()
        await library.async_read()
        assert issues.async_get_issue(photo_library.DOMAIN, ISSUE_ID) is not None

        library._client.async_get_tracked_collection_entries.return_value = (_snap(2),)
        await library.async_read()
        assert library.photo(_id(2)) is not None
        assert issues.async_get_issue(photo_library.DOMAIN, ISSUE_ID) is None
    finally:
        await library.async_shutdown()


async def test_snap_chooses_closest_and_rejects_earlier_photo(hass, folder):
    library = _library(
        hass,
        _snap(1, age=timedelta(seconds=30)),
        _snap(2, age=timedelta(seconds=-10)),
        _snap(3, age=timedelta(seconds=-1)),
    )
    library.async_expect_photo("trip")
    await library.async_read()
    assert library.photo(_id(1)).album == photo_library.MANUAL_ALBUM
    assert library.photo(_id(2)).album == photo_library.MANUAL_ALBUM
    assert library.photo(_id(3)).album == "trip"
    await library.async_shutdown()


async def test_unloaded_or_failed_local_delete_reports_local_cleanup():
    from types import SimpleNamespace

    from tests.test_photo_delete import _delete

    runtime = SimpleNamespace(
        photos=SimpleNamespace(
            async_delete=AsyncMock(side_effect=[False, OSError(errno.EACCES, "denied")])
        )
    )
    assert await _delete(runtime) == (503, {"error": "local_cleanup_failed"})
    assert await _delete(runtime) == (503, {"error": "local_cleanup_failed"})


async def test_failed_pending_delete_can_be_retried_without_second_robot_command(
    hass, folder
):
    library = _library(hass, _snap(1))
    await library.async_read()
    library._client.async_delete_photo = AsyncMock()
    original = Path.unlink

    def blocked(path, *args, **kwargs):
        if path == folder / f"{_id(1)}.webp":
            raise PermissionError(errno.EACCES, "private path")
        return original(path, *args, **kwargs)

    with patch.object(Path, "unlink", blocked):
        with pytest.raises(PermissionError):
            await library.async_delete(_id(1))
    assert library.photo(_id(1)).pending_delete
    assert await library.async_delete(_id(1))
    library._client.async_delete_photo.assert_awaited_once()
    await library.async_shutdown()


async def test_pending_delete_retries_after_read_and_failed_load(hass, folder):
    library = _library(hass, _snap(1))
    await library.async_read()
    library._client.async_delete_photo = AsyncMock()
    original = Path.unlink

    def blocked(path, *args, **kwargs):
        if path == folder / f"{_id(1)}.webp":
            raise PermissionError(errno.EACCES, "denied")
        return original(path, *args, **kwargs)

    with patch.object(Path, "unlink", blocked):
        with pytest.raises(PermissionError):
            await library.async_delete(_id(1))
        await library.async_read()
        await library.async_shutdown()
        loaded = _library(hass, _snap(1))
        await loaded.async_load()
        await loaded.async_read()
        assert loaded.photo(_id(1)).pending_delete
    await loaded.async_read()
    assert loaded.photo(_id(1)) is None
    await loaded.async_shutdown()


@pytest.mark.parametrize(
    "failure", ["missing", "unreadable", "digest", "size", "preview_stat"]
)
async def test_load_checks_original_and_preview_independently(hass, folder, failure):
    library = _library(hass, _snap(1, preview=None if failure == "size" else PREVIEW))
    await library.async_read()
    await library.async_shutdown()
    original = folder / f"{_id(1)}.webp"
    if failure == "missing":
        original.unlink()
    elif failure == "digest":
        original.write_bytes(b"x" * len(WEBP))
    elif failure == "size":
        record = library.photo(_id(1))
        library._records[_id(1)] = replace(record, sha256="00", size=1)
        await library._store.async_save(library._data())
    real_read, real_stat = Path.read_bytes, Path.stat

    def read(path):
        if failure == "unreadable" and path == original:
            raise PermissionError(errno.EACCES, "denied")
        return real_read(path)

    def stat(path, *args, **kwargs):
        if failure == "preview_stat" and path == folder / f"{_id(1)}.preview.webp":
            raise PermissionError(errno.EACCES, "denied")
        return real_stat(path, *args, **kwargs)

    loaded = _library(hass)
    with patch.object(Path, "read_bytes", read), patch.object(Path, "stat", stat):
        await loaded.async_load()
    if failure in {"missing", "digest", "size"}:
        assert loaded.photo(_id(1)) is None
    else:
        assert loaded.photo(_id(1)) is not None
    await loaded.async_shutdown()


async def test_check_metadata_survives_failed_write_and_retries(hass, folder):
    library = _library(hass, _snap(1))
    await library.async_read()

    async def fail_write(_store, _data):
        raise WriteError("full")

    with patch.object(Store, "_async_write_data", fail_write):
        await library.async_file_check(_id(1), photo_library.CheckShot("Stop", 1))
    assert library.photo(_id(1)).check == photo_library.CheckShot("Stop", 1)
    assert library._unsaved
    await library.async_read()
    await library.async_shutdown()
    loaded = _library(hass)
    await loaded.async_load()
    assert loaded.photo(_id(1)).check == photo_library.CheckShot("Stop", 1)
    await loaded.async_shutdown()


async def test_failed_photo_metadata_write_retries_without_new_photo(hass, folder):
    library = _library(hass, _snap(1))

    async def fail_write(_store, _data):
        raise WriteError("full")

    with patch.object(Store, "_async_write_data", fail_write):
        await library.async_read()
        assert library._unsaved
        await library.async_read()
        assert library._unsaved
    await library.async_read()
    assert not library._unsaved
    await library.async_shutdown()


async def test_photo_retry_survives_robot_unavailability(hass, folder):
    library = _library(hass, _snap(1))
    with patch.object(
        PhotoLibrary, "_write", side_effect=OSError(errno.ENOSPC, "full")
    ):
        await library.async_read()
    library._client.async_get_tracked_collection_entries.side_effect = (
        CannotConnectError()
    )
    assert not await library.async_refresh()
    assert library._cancel_retry is not None
    await library.async_shutdown()


async def test_pending_delete_metadata_failure_is_retried(hass, folder):
    library = _library(hass, _snap(1))
    await library.async_read()
    library._client.async_delete_photo = AsyncMock()
    original = Path.unlink

    def blocked(path, *args, **kwargs):
        if path == folder / f"{_id(1)}.webp":
            raise PermissionError(errno.EACCES, "denied")
        return original(path, *args, **kwargs)

    async def fail_write(_store, _data):
        raise WriteError("full")

    with patch.object(Path, "unlink", blocked):
        with pytest.raises(PermissionError):
            await library.async_delete(_id(1))
    with patch.object(Store, "_async_write_data", fail_write):
        await library.async_read()
    assert library._unsaved
    await library.async_read()
    assert not library._unsaved
    assert library.photo(_id(1)) is None
    await library.async_shutdown()


async def test_original_disappears_between_stat_and_read(hass, folder):
    library = _library(hass, _snap(1))
    await library.async_read()
    await library.async_shutdown()
    original = Path.read_bytes

    def disappeared(path):
        if path == folder / f"{_id(1)}.webp":
            raise FileNotFoundError()
        return original(path)

    loaded = _library(hass)
    with patch.object(Path, "read_bytes", disappeared):
        await loaded.async_load()
    assert loaded.photo(_id(1)) is None
    await loaded.async_shutdown()


async def test_old_photo_does_not_answer_an_open_request(hass, folder):
    library = _library(hass, _snap(1, age=timedelta(minutes=1)))
    library.async_expect_photo("trip")
    await library.async_read()
    assert library.photo(_id(1)).album == photo_library.MANUAL_ALBUM
    await library.async_shutdown()


async def test_loading_a_repaired_preview_survives_failed_metadata_save(hass, folder):
    library = _library(hass, _snap(1))
    await library.async_read()
    await library.async_shutdown()
    (folder / f"{_id(1)}.preview.webp").unlink()

    async def fail_write(_store, _data):
        raise WriteError("full")

    loaded = _library(hass)
    with patch.object(Store, "_async_write_data", fail_write):
        await loaded.async_load()
    assert loaded.photo(_id(1)) is not None
    assert not loaded.photo(_id(1)).has_preview
    assert loaded._unsaved
    await loaded.async_shutdown()


async def test_prune_keeps_unsaved_state_when_metadata_write_fails(hass, folder):
    library = _library(hass, _snap(1))
    await library.async_read()
    record = library.photo(_id(1))
    library._records[_id(1)] = replace(
        record, captured_at=NOW - photo_library.MAX_PHOTO_AGE - timedelta(seconds=1)
    )

    async def fail_write(_store, _data):
        raise WriteError("full")

    with patch.object(Store, "_async_write_data", fail_write):
        await library.async_prune()
    assert library.photo(_id(1)) is None
    assert library._unsaved
    await library.async_shutdown()


async def test_photo_storage_warnings_do_not_include_private_paths(
    hass, folder, caplog
):
    library = _library(hass)
    failure = PermissionError(errno.EACCES, "denied", "/private/secret-photo.webp")
    library._async_storage_failed(failure)
    with patch.object(Path, "unlink", side_effect=failure):
        await hass.async_add_executor_job(library._delete_files, [_id(1)])
    await hass.async_add_executor_job(folder.mkdir, 0o700, True, True)

    def failed_removal(_path, *, onexc):
        onexc(None, "/private/secret-photo.webp", failure)

    with patch.object(photo_library.shutil, "rmtree", failed_removal):
        await hass.async_add_executor_job(photo_library._erase_folder, folder)
    assert "secret-photo.webp" not in caplog.text
    assert str(folder) not in caplog.text
    assert "EACCES" in caplog.text
    await library.async_shutdown()
