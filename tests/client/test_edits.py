"""Edits of names and photos: their exact messages, and what confirms them.

The message fixtures come from the app's own encoder, not from a recording of
a robot.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator, Iterator
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, patch
from uuid import UUID

import pytest

from custom_components.matic_robot.client import (
    HermesCollectionEntry,
    MaticHermesClient,
    hermes_edits,
)
from custom_components.matic_robot.client.commands import (
    encode_floor_name,
    encode_photo_deletion,
    encode_robot_name,
    encode_room_name,
)
from custom_components.matic_robot.client.exceptions import (
    EndpointUnsupportedError,
    PhotoDeletionUnconfirmed,
    RequestTimeoutError,
    TransportError,
)

PARTITION = str(UUID(int=1))
ROOM = str(UUID(int=7))
PHOTO, OTHER, THIRD = (str(UUID(int=n)) for n in (21, 22, 23))
_IMAGE = bytes(1024 * 1024)


@pytest.fixture(autouse=True)
def _quick() -> Iterator[None]:
    with (
        patch.object(hermes_edits, "_EDIT_READBACK_TIMEOUT_SECONDS", 0.05),
        patch.object(hermes_edits, "_EDIT_READBACK_INTERVAL_SECONDS", 0),
        patch.object(hermes_edits, "_PHOTO_READBACK_TIMEOUT_SECONDS", 0.5),
        patch.object(hermes_edits, "_PHOTO_SCAN_TIMEOUT_SECONDS", 0.3),
        patch.object(hermes_edits, "_PHOTO_QUIET_SECONDS", 0.02),
        patch.object(hermes_edits, "_PHOTO_MISSING_SECONDS", 0.1),
    ):
        yield


def _client(**reads: Any) -> tuple[MaticHermesClient, AsyncMock]:
    """A client whose reads answer from ``reads``; the last answer repeats."""
    client = MaticHermesClient("robot.invalid", 16320)
    sent = AsyncMock()
    client._connection._async_send_channel_payload = sent
    for name, answers in reads.items():
        remaining = list(answers)

        async def read(
            *_args: Any, _remaining: list[Any] = remaining, **_kwargs: Any
        ) -> Any:
            return _remaining.pop(0) if len(_remaining) > 1 else _remaining[0]

        setattr(client, name, read)
    return client, sent


def _photos(*photo_ids: str, removed: tuple[str, ...] = ()) -> tuple[Any, ...]:
    def key(photo_id: str) -> bytes:
        low = UUID(photo_id).int.to_bytes(8, "little")
        return b"\x12\x12\x09" + bytes(8) + b"\x11" + low

    return (
        *(HermesCollectionEntry(key(photo_id), b"photo") for photo_id in photo_ids),
        *(HermesCollectionEntry(key(photo_id), b"") for photo_id in removed),
    )


def test_messages_match_the_apps_own() -> None:
    assert encode_robot_name("Test").hex() == "0a0454657374"
    assert encode_floor_name(42, "Test").hex() == "1a0d0a05152a000000120454657374"
    assert encode_room_name(42, PARTITION, ROOM, "Test").hex() == (
        "0a05152a000000220d0a0b12091101000000000000002a170a0d120b"
        "12091107000000000000001206120454657374"
    )


def test_a_photo_id_leaves_out_its_zero_words() -> None:
    def words(high: int, low: int) -> str:
        return encode_photo_deletion(str(UUID(int=high << 64 | low))).hex()

    assert words(0, 7) == "0a0b1209110700000000000000"
    assert words(1, 0) == "0a0b1209090100000000000000"
    assert words(1, 7) == "0a141212090100000000000000110700000000000000"


def _info(name: str, *, answered: bool = True) -> SimpleNamespace:
    return SimpleNamespace(name=name, answered=answered)


async def test_a_robot_name_waits_until_the_robot_answers_with_it() -> None:
    client, sent = _client(async_get_info=[_info("Old"), _info("Old"), _info("New")])
    await client.async_rename_robot("New")
    sent.assert_awaited_once_with("new_bot_name", encode_robot_name("New"))


async def test_a_name_missing_from_the_identity_is_read_from_the_status() -> None:
    client, sent = _client(
        async_get_info=[_info("Old", answered=False)],
        async_get_status_name=["Old", "New"],
    )
    await client.async_rename_robot("New")
    sent.assert_awaited_once_with("new_bot_name", encode_robot_name("New"))


async def test_a_robot_that_does_not_report_its_name_is_not_renamed() -> None:
    client, sent = _client(async_get_info=[_info("", answered=False)])
    with pytest.raises(EndpointUnsupportedError):
        await client.async_rename_robot("New")
    sent.assert_not_awaited()


async def test_a_name_the_robot_never_shows_is_unconfirmed_and_sent_once() -> None:
    client, sent = _client(async_get_info=[_info("Old")])
    with pytest.raises(RequestTimeoutError, match="new name"):
        await client.async_rename_robot("New")
    sent.assert_awaited_once()


async def test_a_floor_name_is_confirmed_on_the_same_floor() -> None:
    def floors(*labels: tuple[int, str]) -> SimpleNamespace:
        return SimpleNamespace(
            mapped_floors=[
                SimpleNamespace(mission_id=mission, label=label)
                for mission, label in labels
            ]
        )

    client, sent = _client(
        async_get_displayed_mission=[floors((7, "Test"), (42, "Old"))]
    )
    with pytest.raises(RequestTimeoutError, match="floor"):
        await client.async_rename_floor(42, "Test")
    client, sent = _client(
        async_get_displayed_mission=[floors((42, "Old")), floors((42, "Test"))]
    )
    await client.async_rename_floor(42, "Test")
    sent.assert_awaited_once_with("floor_command", encode_floor_name(42, "Test"))


async def test_a_room_name_is_confirmed_on_the_same_room_and_floor() -> None:
    def plan(name: str, mission_id: int = 42) -> SimpleNamespace:
        return SimpleNamespace(
            mission_id=mission_id,
            partition_protocol_id=PARTITION,
            rooms=(SimpleNamespace(protocol_id=ROOM, name=name),),
        )

    client, sent = _client(async_get_floor_plan=[plan("Old"), plan("Test")])
    before = plan("Old")
    await client.async_send_room_name(before, before.rooms[0], "Test")
    await client.async_confirm_room_name(before, before.rooms[0], "Test")
    sent.assert_awaited_once_with(
        "rename_area_command", encode_room_name(42, PARTITION, ROOM, "Test")
    )
    client, _sent = _client(async_get_floor_plan=[plan("Test", mission_id=43)])
    with pytest.raises(RequestTimeoutError, match="room"):
        await client.async_confirm_room_name(before, before.rooms[0], "Test")


def _photo_client(*reads: tuple[Any, ...]) -> tuple[MaticHermesClient, AsyncMock]:
    """A client whose photo streams send these entries and then stay quiet.

    A number in a read is a pause in seconds. The last read repeats.
    """
    client, sent = _client()
    remaining = list(reads)

    async def subscribe(_name: str) -> AsyncGenerator[HermesCollectionEntry]:
        for item in remaining.pop(0) if len(remaining) > 1 else remaining[0]:
            if isinstance(item, float):
                await asyncio.sleep(item)
            else:
                yield item
        await asyncio.Event().wait()

    client.async_subscribe_collection_entries = subscribe
    return client, sent


async def test_a_deleted_photo_is_gone_while_the_others_stay() -> None:
    client, sent = _photo_client(
        _photos(PHOTO, OTHER),
        # A read cut short lists too few photos and proves nothing.
        _photos(),
        _photos(PHOTO, OTHER),
        _photos(OTHER),
    )
    await client.async_delete_photo(PHOTO)
    sent.assert_awaited_once_with(
        "delete_instamatic_snap", encode_photo_deletion(PHOTO)
    )


async def test_a_deletion_that_took_another_photo_is_unconfirmed() -> None:
    client, _sent = _photo_client(_photos(PHOTO, OTHER, THIRD), _photos(THIRD))
    with pytest.raises(RequestTimeoutError, match="deletion"):
        await client.async_delete_photo(PHOTO)


async def test_the_only_photo_is_gone_after_two_empty_lists() -> None:
    client, sent = _photo_client(
        _photos(PHOTO), _photos(PHOTO), _photos(), _photos(PHOTO), _photos()
    )
    client.async_get_state = AsyncMock()
    await client.async_delete_photo(PHOTO)
    sent.assert_awaited_once()
    # One before the photo came back does not count.
    assert client.async_get_state.await_count == 3


async def test_a_photo_taken_meanwhile_does_not_hide_the_deletion() -> None:
    client, _sent = _photo_client(_photos(PHOTO), _photos(OTHER))
    client.async_get_state = AsyncMock()
    await client.async_delete_photo(PHOTO)
    assert client.async_get_state.await_count == 2


async def test_a_photo_the_robot_no_longer_has_counts_as_deleted() -> None:
    client, sent = _photo_client(_photos())
    client.async_get_state = AsyncMock()
    await client.async_delete_photo(PHOTO)
    sent.assert_awaited_once()


async def test_one_empty_list_does_not_prove_the_only_photo_is_gone() -> None:
    client, sent = _photo_client(_photos(PHOTO), _photos(), _photos(PHOTO))
    client.async_get_state = AsyncMock()
    with pytest.raises(RequestTimeoutError, match="deletion"):
        await client.async_delete_photo(PHOTO)
    sent.assert_awaited_once()


async def test_an_empty_list_from_a_lost_link_proves_nothing() -> None:
    client, _sent = _photo_client(_photos(PHOTO), _photos())
    client.async_get_state = AsyncMock(side_effect=TransportError("gone"))
    with pytest.raises(PhotoDeletionUnconfirmed):
        await client.async_delete_photo(PHOTO)


async def test_a_list_the_robot_ends_early_is_not_an_empty_one() -> None:
    client, sent = _client()

    async def ended(_name: str) -> AsyncGenerator[HermesCollectionEntry]:
        for entry in _photos(OTHER):
            yield entry

    client.async_subscribe_collection_entries = ended
    with pytest.raises(TransportError, match="deletion"):
        await client.async_delete_photo(PHOTO)
    sent.assert_not_awaited()
    # One that ends after every photo it should hold is complete.
    assert await client._async_scan_photos({OTHER}) == ({OTHER}, set())


async def test_the_only_photo_is_gone_when_the_robot_withdraws_it() -> None:
    client, _sent = _photo_client(_photos(PHOTO), _photos(PHOTO, removed=(PHOTO,)))
    await client.async_delete_photo(PHOTO)


async def test_a_pause_before_the_photo_does_not_count_as_gone() -> None:
    pause = 0.04
    client, sent = _photo_client(
        (*_photos(OTHER), pause, *_photos(PHOTO)), _photos(OTHER)
    )
    await client.async_delete_photo(PHOTO)
    sent.assert_awaited_once()


async def test_a_list_that_never_ends_is_not_trusted() -> None:
    client, sent = _photo_client(
        (*_photos(PHOTO, OTHER), *(0.005, *_photos(OTHER)) * 99)
    )
    # A machine that stalls between two entries is not a quiet robot.
    with (
        patch.object(hermes_edits, "_PHOTO_QUIET_SECONDS", 0.2),
        pytest.raises(RequestTimeoutError, match="deletion") as caught,
    ):
        await client.async_delete_photo(PHOTO)
    sent.assert_not_awaited()
    # Nothing was asked of the robot, so there is nothing for it to confirm.
    assert not isinstance(caught.value, PhotoDeletionUnconfirmed)


async def test_a_photo_missing_from_the_first_read_is_still_deleted() -> None:
    odd = HermesCollectionEntry(b"\xff", b"not a photo ID")
    # The first read is cut off before the photo.
    client, sent = _photo_client(
        (odd, *_photos(OTHER)), _photos(OTHER, PHOTO), _photos(OTHER)
    )
    await client.async_delete_photo(PHOTO)
    sent.assert_awaited_once()


async def test_a_large_photo_library_is_not_too_big_to_read() -> None:
    """The images pass the 64 MiB cap of an ordinary collection read."""
    big = tuple(
        HermesCollectionEntry(entry.key, _IMAGE)
        for entry in _photos(*(str(UUID(int=n)) for n in range(30, 110)))
    )
    client, sent = _photo_client((*big, *_photos(PHOTO)), big)
    await client.async_delete_photo(PHOTO)
    sent.assert_awaited_once()


async def test_several_deleted_photos_are_confirmed_together() -> None:
    client, sent = _photo_client(
        _photos(PHOTO, OTHER, THIRD),
        # One is gone and one is still there: not confirmed yet.
        _photos(OTHER, THIRD),
        _photos(THIRD),
    )
    assert await client.async_delete_photos([PHOTO, OTHER]) == [PHOTO, OTHER]
    assert [call.args for call in sent.await_args_list] == [
        ("delete_instamatic_snap", encode_photo_deletion(photo_id))
        for photo_id in (PHOTO, OTHER)
    ]


async def test_one_of_several_photos_left_behind_is_unconfirmed() -> None:
    client, _sent = _photo_client(_photos(PHOTO, OTHER, THIRD), _photos(OTHER, THIRD))
    with pytest.raises(PhotoDeletionUnconfirmed, match="deletion"):
        await client.async_delete_photos([PHOTO, OTHER])


async def test_a_photo_no_longer_wanted_gone_is_not_deleted() -> None:
    client, sent = _photo_client(_photos(PHOTO, OTHER, THIRD), _photos(OTHER, THIRD))
    assert await client.async_delete_photos(
        [PHOTO, OTHER], wanted=lambda photo_id: photo_id == PHOTO
    ) == [PHOTO]
    sent.assert_awaited_once_with(
        "delete_instamatic_snap", encode_photo_deletion(PHOTO)
    )
    sent.reset_mock()
    assert await client.async_delete_photos([OTHER], wanted=lambda _: False) == []
    sent.assert_not_awaited()
