"""Clearing trip photos off the robot: which ones, when, and only saved ones."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from dataclasses import replace
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest
from freezegun.api import FrozenDateTimeFactory
from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util
from pytest_homeassistant.common import async_fire_time_changed

from custom_components.matic_robot import photo_clearing
from custom_components.matic_robot.client import (
    MaticError,
    PhotoDeletionUnconfirmed,
)
from custom_components.matic_robot.client.exceptions import RequestTimeoutError
from custom_components.matic_robot.photo_clearing import (
    MAX_CLEARED_AT_ONCE,
    MAX_ROBOT_TRIP_AGE,
    MAX_ROBOT_TRIP_PHOTOS,
    async_start_photo_clearing,
    trip_photos_to_clear,
)
from custom_components.matic_robot.photo_library import MANUAL_ALBUM, PhotoLibrary
from custom_components.matic_robot.photo_records import (
    PhotoPlace,
    PhotoRecord,
    PhotoSource,
)
from tests.test_photo_library import (
    NOW,
    _frozen,  # noqa: F401
    _id,
    _library,
    _snap,
    folder_fixture,  # noqa: F401
)


def _record(number: int, age: timedelta, album: str = "trip") -> PhotoRecord:
    return PhotoRecord(
        _id(number),
        NOW - age,
        album,
        PhotoSource.HOME_ASSISTANT,
        1,
        "",
        False,
        PhotoPlace(None),
    )


def test_only_old_or_surplus_trip_photos_leave_the_robot() -> None:
    old = MAX_ROBOT_TRIP_AGE + timedelta(minutes=1)
    assert trip_photos_to_clear(
        [
            _record(1, timedelta(hours=1)),
            _record(2, old),
            _record(3, old, MANUAL_ALBUM),
            replace(_record(4, old), starred=True),
            replace(_record(5, old), robot_copy=False),
            replace(_record(6, old), pending_delete=True),
            _record(7, old * 2),
        ],
        NOW,
    ) == [_id(7), _id(2)]

    recent = [
        _record(number, timedelta(minutes=number))
        for number in range(1, MAX_ROBOT_TRIP_PHOTOS + 3)
    ]
    assert trip_photos_to_clear(recent, NOW) == [
        _id(MAX_ROBOT_TRIP_PHOTOS + 2),
        _id(MAX_ROBOT_TRIP_PHOTOS + 1),
    ]


async def _delete_wanted(
    photo_ids: list[str], *, wanted: Callable[[str], bool]
) -> list[str]:
    return [photo_id for photo_id in photo_ids if wanted(photo_id)]


def _always() -> bool:
    return True


async def _saved(hass: HomeAssistant, *numbers: int) -> PhotoLibrary:
    library = _library(hass, *(_snap(number) for number in numbers))
    library._client.async_delete_photos = AsyncMock(side_effect=_delete_wanted)
    library._client.async_delete_photo = AsyncMock()
    await library.async_read()
    return library


async def test_a_cleared_photo_stays_in_home_assistant(
    hass: HomeAssistant, folder: Path
) -> None:
    library = await _saved(hass, 1, 2, 3, 4)
    await library.async_set_starred(_id(2), True)
    # A file that is missing or changed is not a copy to rely on.
    (folder / f"{_id(3)}.webp").write_bytes(b"changed")
    (folder / f"{_id(4)}.webp").unlink()

    chosen = [_id(number) for number in (1, 2, 3, 4, 9)]
    assert await library.async_clear_from_robot(chosen, 20, _always) == 1

    library._client.async_delete_photos.assert_awaited_once()
    assert library._client.async_delete_photos.await_args.args == ([_id(1)],)
    assert await library.async_image(_id(1)) is not None
    # The choice outlives a restart, and nothing is sent about it again.
    reloaded = _library(hass)
    await reloaded.async_load()
    record = reloaded.photo(_id(1))
    assert record is not None and not record.robot_copy
    assert await library.async_clear_from_robot([_id(1)], 20, _always) == 0
    library._client.async_delete_photos.assert_awaited_once()
    await reloaded.async_shutdown()

    # Deleting it here now needs no answer from the robot.
    assert await library.async_delete(_id(1)) is True
    library._client.async_delete_photo.assert_not_awaited()
    assert library.photo(_id(1)) is None


@pytest.mark.usefixtures("folder")
async def test_a_photo_deleted_here_meanwhile_stays_deleted(
    hass: HomeAssistant,
) -> None:
    library = await _saved(hass, 1)

    async def forget(photo_ids: list[str], **_: object) -> list[str]:
        del library._records[_id(1)]
        return photo_ids

    library._client.async_delete_photos.side_effect = forget
    assert await library.async_clear_from_robot([_id(1)], 20, _always) == 1
    assert library.photo(_id(1)) is None


@pytest.mark.usefixtures("folder")
async def test_a_photo_starred_or_removed_before_the_robot_is_told_stays_there(
    hass: HomeAssistant,
) -> None:
    library = await _saved(hass, 1, 2, 3)

    async def slow_read(
        photo_ids: list[str], *, wanted: Callable[[str], bool]
    ) -> list[str]:
        await library.async_set_starred(_id(1), True)
        del library._records[_id(2)]
        return await _delete_wanted(photo_ids, wanted=wanted)

    library._client.async_delete_photos.side_effect = slow_read
    assert (
        await library.async_clear_from_robot([_id(1), _id(2), _id(3)], 20, _always) == 1
    )
    starred, cleared = library.photo(_id(1)), library.photo(_id(3))
    assert starred is not None and starred.robot_copy
    assert cleared is not None and not cleared.robot_copy


async def test_damaged_copies_do_not_hold_up_the_next_photos(
    hass: HomeAssistant, folder: Path
) -> None:
    library = await _saved(hass, 1, 2, 3, 4)
    (folder / f"{_id(1)}.webp").unlink()
    chosen = [_id(number) for number in (1, 2, 3, 4)]
    assert await library.async_clear_from_robot(chosen, 2, _always) == 2
    assert [
        photo_id
        for photo_id in chosen
        if (record := library.photo(photo_id)) is not None and record.robot_copy
    ] == [_id(1), _id(4)]


@pytest.mark.usefixtures("folder")
async def test_turning_clearing_off_stops_a_round_under_way(
    hass: HomeAssistant,
) -> None:
    library = await _saved(hass, 1, 2)
    answers = iter((True, False))
    chosen = [_id(1), _id(2)]
    assert await library.async_clear_from_robot(chosen, 20, lambda: next(answers)) == 1
    record = library.photo(_id(2))
    assert record is not None and record.robot_copy


@pytest.mark.usefixtures("folder")
@pytest.mark.parametrize("error", [OSError("lost"), PhotoDeletionUnconfirmed("quiet")])
async def test_an_unconfirmed_clearing_changes_nothing(
    hass: HomeAssistant, error: Exception
) -> None:
    library = await _saved(hass, 1)
    library._client.async_delete_photos.side_effect = error
    with pytest.raises(MaticError):
        await library.async_clear_from_robot([_id(1)], 20, _always)
    record = library.photo(_id(1))
    assert record is not None and record.robot_copy


@pytest.mark.usefixtures("folder")
async def test_unloading_does_not_wait_for_a_clearing(hass: HomeAssistant) -> None:
    library = await _saved(hass, 1)
    sent = asyncio.Event()

    async def never(_photo_ids: list[str], **_: object) -> None:
        sent.set()
        await asyncio.Event().wait()

    library._client.async_delete_photos.side_effect = never
    clearing = hass.async_create_task(
        library.async_clear_from_robot([_id(1)], 20, _always)
    )
    await sent.wait()
    async with asyncio.timeout(1):
        await library.async_shutdown()
    assert clearing.cancelled()
    assert await library.async_clear_from_robot([_id(1)], 20, _always) == 0


def _entry(hass: HomeAssistant, clear: AsyncMock) -> Any:
    old = MAX_ROBOT_TRIP_AGE * 2
    records = [_record(n, old) for n in range(1, MAX_CLEARED_AT_ONCE + 2)]
    return SimpleNamespace(
        options={"photo_clear_robot": True},
        runtime_data=SimpleNamespace(
            photos=SimpleNamespace(records=records, async_clear_from_robot=clear),
            photo_tours=SimpleNamespace(running=False),
            session=SimpleNamespace(
                state=SimpleNamespace(
                    value=SimpleNamespace(operational=SimpleNamespace(is_charging=True))
                )
            ),
        ),
        async_on_unload=MagicMock(),
        async_create_background_task=lambda hass, task, name: hass.async_create_task(
            task, name
        ),
    )


async def test_the_check_runs_only_when_allowed_docked_and_idle(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    clear = AsyncMock(return_value=1)
    entry = _entry(hass, clear)
    async_start_photo_clearing(hass, entry)
    runtime = entry.runtime_data
    state = runtime.session.state.value.operational

    async def hour() -> int:
        clear.reset_mock()
        freezer.tick(photo_clearing.CHECK_INTERVAL + timedelta(seconds=1))
        async_fire_time_changed(hass, dt_util.utcnow())
        await hass.async_block_till_done()
        return clear.await_count

    assert await hour() == 1
    chosen, limit, allowed = clear.await_args.args
    assert (len(chosen), limit) == (MAX_CLEARED_AT_ONCE + 1, MAX_CLEARED_AT_ONCE)
    assert allowed()
    entry.options = {}
    assert not allowed()
    assert await hour() == 0
    entry.options = {"photo_clear_robot": True}
    state.is_charging = False
    assert await hour() == 0
    state.is_charging = True
    runtime.photo_tours.running = True
    assert await hour() == 0
    runtime.photo_tours.running = False

    # An unreachable robot is tried again in an hour, a silent one in a day.
    for error in (MaticError("offline"), RequestTimeoutError("no answer")):
        clear.side_effect = error
        assert await hour() == 1
    clear.side_effect = PhotoDeletionUnconfirmed("unconfirmed")
    assert await hour() == 1
    clear.side_effect = None
    clear.return_value = 0
    assert await hour() == 0
    freezer.tick(photo_clearing.UNCONFIRMED_WAIT)
    assert await hour() == 1
    entry.async_on_unload.call_args.args[0]()
    assert await hour() == 0
