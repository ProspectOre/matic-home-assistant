"""Preserve uncertain photos and finish deletion without a library record."""

import errno
from dataclasses import replace
from datetime import timedelta
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from homeassistant.helpers.storage import Store

from custom_components.matic_robot import photo_library, photo_tours
from tests import test_photo_tours
from tests.test_photo_library import (
    WEBP,
    _frozen,  # noqa: F401
    _id,
    _library,
    _snap,
    folder_fixture,  # noqa: F401
)
from tests.test_photo_tours import DOCKED, _entry, _hass, _photo_events, _run_rooms

clock = test_photo_tours.clock
robot_commands = test_photo_tours.robot_commands


async def test_unknown_old_photo_is_not_pruned_on_load(hass, folder):
    library = _library(hass, _snap(1))
    await library.async_read()
    record = library.photo(_id(1))
    library._records[_id(1)] = replace(
        record,
        captured_at=record.captured_at
        - photo_library.MAX_PHOTO_AGE
        - timedelta(days=1),
    )
    await library._store.async_save(library._data())
    await library.async_shutdown()
    original = folder / f"{_id(1)}.webp"
    file_size = photo_library._file_size

    def unknown(path):
        return None if path == original else file_size(path)

    loaded = _library(hass)
    with patch.object(photo_library, "_file_size", unknown):
        await loaded.async_load()
        await loaded.async_read()
    assert loaded.photo(_id(1)) is not None
    assert original.read_bytes() == WEBP
    original.unlink()
    await loaded.async_read()
    assert loaded.photo(_id(1)) is None
    await loaded.async_shutdown()


async def test_silent_collection_keeps_unrecorded_original(hass, folder):
    folder.mkdir(parents=True)
    original = folder / f"{_id(2)}.webp"
    original.write_bytes(WEBP)
    preview = folder / f"{_id(2)}.preview.webp"
    preview.write_bytes(b"preview")
    library = _library(hass)
    await library.async_read()
    assert original.read_bytes() == WEBP
    assert preview.read_bytes() == b"preview"
    library._client.async_get_tracked_collection_entries.return_value = (_snap(1),)
    await library.async_read()
    assert original.read_bytes() == WEBP
    assert preview.read_bytes() == b"preview"
    await library.async_shutdown()


async def test_failed_preview_write_keeps_existing_finished_files(hass, folder):
    folder.mkdir(parents=True)
    original = folder / f"{_id(1)}.webp"
    preview = folder / f"{_id(1)}.preview.webp"
    original.write_bytes(WEBP)
    preview.write_bytes(b"existing preview")
    library = _library(hass, _snap(1))
    replace_file = Path.replace

    def fail_preview(path, target):
        if target == preview:
            raise OSError(errno.ENOSPC, "full")
        return replace_file(path, target)

    with patch.object(Path, "replace", fail_preview):
        await library.async_read()
    assert original.read_bytes() == WEBP
    assert preview.read_bytes() == b"existing preview"
    assert not list(folder.glob("*.part"))
    await library.async_shutdown()


async def test_tour_announces_saved_photo_when_check_metadata_write_fails(
    hass, folder, monkeypatch
):
    library = _library(hass, _snap(1))
    await library.async_read()
    record = library.photo(_id(1))
    entry = _entry([DOCKED] * 20, library)
    fake_hass = _hass()

    async def fail_write(_store, _data):
        from homeassistant.util.file import WriteError

        raise WriteError("full")

    monkeypatch.setattr(
        photo_tours, "_async_photograph", AsyncMock(return_value=record)
    )
    with patch.object(Store, "_async_write_data", fail_write):
        photos = await _run_rooms(fake_hass, entry, "vacuum.matic", ["Kitchen"])
    assert [photo["photo_id"] for photo in photos] == [_id(1)]
    assert [event["photo_id"] for event in _photo_events(fake_hass)] == [_id(1)]
    assert library.photo(_id(1)).check is not None
    assert library._unsaved
    await library.async_read()
    await library.async_shutdown()


async def test_unrecorded_delete_retries_local_failure_on_load(hass, folder):
    folder.mkdir(parents=True)
    original = folder / f"{_id(1)}.webp"
    original.write_bytes(WEBP)
    library = _library(hass)
    library._client.async_delete_photo = AsyncMock()
    unlink = Path.unlink

    def blocked(path, *args, **kwargs):
        if path == original:
            raise PermissionError(errno.EACCES, "denied")
        return unlink(path, *args, **kwargs)

    with patch.object(Path, "unlink", blocked), pytest.raises(OSError):
        await library.async_delete(_id(1))
    library._client.async_delete_photo.assert_awaited_once_with(_id(1))
    await library.async_shutdown()
    loaded = _library(hass)
    loaded._client.async_delete_photo = AsyncMock()
    with patch.object(Path, "unlink", blocked):
        await loaded.async_load()
    assert original.exists()
    await loaded.async_read()
    assert not original.exists()
    loaded._client.async_delete_photo.assert_not_awaited()
    await loaded.async_shutdown()


def test_invalid_pending_deletions_are_ignored():
    assert photo_library._decode_pending(None) == set()
    assert photo_library._decode_pending([None, 7, "../private"]) == set()


@pytest.mark.parametrize("limit", ["age", "size"])
@pytest.mark.parametrize("preview", [False, True])
async def test_prune_retries_failed_local_unlink_after_reload(
    hass, folder, limit, preview
):
    library = _library(hass, _snap(1))
    library._client.async_delete_photo = AsyncMock()
    await library.async_read()
    original = folder / f"{_id(1)}.webp"
    thumbnail = folder / f"{_id(1)}.preview.webp"
    target = thumbnail if preview else original
    unlink = Path.unlink

    def blocked(path, *args, **kwargs):
        if path == target:
            raise PermissionError(errno.EACCES, "denied")
        return unlink(path, *args, **kwargs)

    if limit == "age":
        record = library.photo(_id(1))
        library._records[_id(1)] = replace(
            record,
            captured_at=record.captured_at
            - photo_library.MAX_PHOTO_AGE
            - timedelta(seconds=1),
        )
    with (
        patch.object(Path, "unlink", blocked),
        patch.object(
            photo_library,
            "MAX_LIBRARY_BYTES",
            0 if limit == "size" else photo_library.MAX_LIBRARY_BYTES,
        ),
    ):
        await library.async_prune()
    assert target.exists()
    assert not (original if preview else thumbnail).exists()
    assert library.photo(_id(1)) is None
    library._client.async_delete_photo.assert_not_awaited()
    await library.async_shutdown()

    loaded = _library(hass)
    loaded._client.async_delete_photo = AsyncMock()
    await loaded.async_load()
    try:
        assert not target.exists()
        loaded._client.async_delete_photo.assert_not_awaited()
        # Local cleanup must not suppress a later explicit robot deletion.
        assert await loaded.async_delete(_id(1))
        loaded._client.async_delete_photo.assert_awaited_once_with(_id(1))
    finally:
        await loaded.async_shutdown()


async def test_a_stale_prune_cannot_remove_a_current_photo(hass, folder):
    library = _library(hass, _snap(1))
    await library.async_read()
    await library._store.async_save({**library._data(), "pending_prunes": [_id(1)]})
    await library.async_shutdown()

    loaded = _library(hass)
    await loaded.async_load()
    assert await loaded.async_image(_id(1)) == WEBP
    assert "pending_prunes" not in await loaded._store.async_load()
    await loaded.async_shutdown()
