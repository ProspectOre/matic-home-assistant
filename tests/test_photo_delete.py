"""Deleting a photo: the library's copy goes only after the robot's."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import Unauthorized
from homeassistant.helpers.http import KEY_HASS

from custom_components.matic_robot import photo_delete_view
from custom_components.matic_robot.client.exceptions import CannotConnectError
from custom_components.matic_robot.photo_delete_view import MaticPhotoDeleteView
from tests.test_photo_library import (
    _frozen,  # noqa: F401
    _id,
    _library,
    _snap,
    folder_fixture,  # noqa: F401
)


async def _delete(
    runtime: Any, photo_id: str = _id(1), *, admin: bool = True
) -> tuple[int, Any]:
    request = MagicMock()
    request.app = {KEY_HASS: object()}
    request.__getitem__.return_value = SimpleNamespace(is_admin=admin)
    with patch.object(photo_delete_view, "runtime_for_entry", return_value=runtime):
        response = await MaticPhotoDeleteView().delete(request, "e", photo_id)
    assert response.headers["Cache-Control"] == "private, no-store, max-age=0"
    return response.status, response.body and json.loads(response.body)


async def test_the_route_reports_what_happened_to_the_photo() -> None:
    delete = AsyncMock(side_effect=[True, False, CannotConnectError()])
    runtime = SimpleNamespace(photos=SimpleNamespace(async_delete=delete))
    assert await _delete(runtime) == (204, None)
    delete.assert_awaited_once_with(_id(1))
    assert await _delete(runtime) == (503, {"error": "local_cleanup_failed"})
    assert await _delete(runtime) == (409, {"error": "unconfirmed"})
    assert await _delete(None) == (404, None)
    for unknown in ("p1", f"{{{_id(1)}}}", _id(0)):
        assert await _delete(runtime, unknown) == (404, None)
    assert delete.await_count == 3


async def test_only_administrators_delete_photos() -> None:
    delete = AsyncMock()
    runtime = SimpleNamespace(photos=SimpleNamespace(async_delete=delete))
    with pytest.raises(Unauthorized):
        await _delete(runtime, admin=False)
    delete.assert_not_awaited()


async def test_only_the_chosen_photo_goes_and_stays_gone(
    hass: HomeAssistant, folder: Path
) -> None:
    library = _library(hass, _snap(1), _snap(2))
    await library.async_read()
    library._client.async_delete_photo = AsyncMock()
    listener = MagicMock()
    library.async_add_listener(listener)

    assert await library.async_delete(_id(1)) is True

    library._client.async_delete_photo.assert_awaited_once_with(_id(1))
    listener.assert_called_once()
    assert [photo.photo_id for photo in library.records] == [_id(2)]
    files = await hass.async_add_executor_job(
        lambda: {path.name for path in folder.iterdir()}
    )
    assert files == {f"{_id(2)}.webp", f"{_id(2)}.preview.webp"}
    # A read that began before the deletion can still deliver the photo.
    await library.async_read()
    assert library.photo(_id(1)) is None
    # Deleting it again, from a page that still showed it, asks nothing new.
    assert await library.async_delete(_id(1)) is True
    library._client.async_delete_photo.assert_awaited_once()


@pytest.mark.usefixtures("folder")
async def test_a_photo_home_assistant_no_longer_keeps_is_deleted_from_the_robot(
    hass: HomeAssistant,
) -> None:
    library = _library(hass)
    library._client.async_delete_photo = AsyncMock()
    assert await library.async_delete(_id(1)) is True
    library._client.async_delete_photo.assert_awaited_once_with(_id(1))


@pytest.mark.usefixtures("folder")
async def test_a_deletion_finishes_after_its_caller_gives_up(
    hass: HomeAssistant,
) -> None:
    library = _library(hass, _snap(1))
    await library.async_read()
    sent, confirmed = asyncio.Event(), asyncio.Event()

    async def wait(_photo_id: str) -> None:
        sent.set()
        await confirmed.wait()

    library._client.async_delete_photo = AsyncMock(side_effect=wait)
    deletion = asyncio.create_task(library.async_delete(_id(1)))
    await sent.wait()
    deletion.cancel()
    with pytest.raises(asyncio.CancelledError):
        await deletion
    confirmed.set()
    await hass.async_block_till_done()
    assert library.photo(_id(1)) is None


async def test_an_unconfirmed_deletion_keeps_home_assistants_copy(
    hass: HomeAssistant, folder: Path
) -> None:
    library = _library(hass, _snap(1))
    await library.async_read()
    library._client.async_delete_photo = AsyncMock(side_effect=CannotConnectError())
    with pytest.raises(CannotConnectError):
        await library.async_delete(_id(1))
    assert library.photo(_id(1)) is not None
    assert (folder / f"{_id(1)}.webp").exists()


@pytest.mark.usefixtures("folder")
async def test_a_photo_dropped_here_meanwhile_is_still_deleted(
    hass: HomeAssistant,
) -> None:
    library = _library(hass, _snap(1))
    await library.async_read()

    async def drop(photo_id: str) -> None:
        library._records.pop(photo_id)

    library._client.async_delete_photo = AsyncMock(side_effect=drop)
    assert await library.async_delete(_id(1)) is True


@pytest.mark.usefixtures("folder")
async def test_a_library_that_closed_meanwhile_is_left_alone(
    hass: HomeAssistant,
) -> None:
    library = _library(hass, _snap(1))
    await library.async_read()
    sent, confirmed = asyncio.Event(), asyncio.Event()

    async def wait(_photo_id: str) -> None:
        sent.set()
        await confirmed.wait()

    library._client.async_delete_photo = AsyncMock(side_effect=wait)
    deletion = asyncio.create_task(library.async_delete(_id(1)))
    await sent.wait()
    library._closed = True
    confirmed.set()
    assert await deletion is False
    assert library.photo(_id(1)) is not None
