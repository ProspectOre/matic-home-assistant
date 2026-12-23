"""Edits of names and photos: their exact messages, and what confirms them.

The message fixtures come from the app's own encoder, not from a recording of
a robot.
"""

from __future__ import annotations

from collections.abc import Iterator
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
    RequestTimeoutError,
)

PARTITION = str(UUID(int=1))
ROOM = str(UUID(int=7))
PHOTO, OTHER, THIRD = (str(UUID(int=n)) for n in (21, 22, 23))


@pytest.fixture(autouse=True)
def _quick() -> Iterator[None]:
    with (
        patch.object(hermes_edits, "_EDIT_READBACK_TIMEOUT_SECONDS", 0.05),
        patch.object(hermes_edits, "_EDIT_READBACK_INTERVAL_SECONDS", 0),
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


async def test_a_robot_that_does_not_report_its_name_is_not_renamed() -> None:
    client, sent = _client(async_get_info=[_info("Old", answered=False)])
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
    await client.async_rename_room(before, before.rooms[0], "Test")
    sent.assert_awaited_once_with(
        "rename_area_command", encode_room_name(42, PARTITION, ROOM, "Test")
    )
    client, _sent = _client(async_get_floor_plan=[plan("Test", mission_id=43)])
    with pytest.raises(RequestTimeoutError, match="room"):
        await client.async_rename_room(before, before.rooms[0], "Test")


async def test_a_deleted_photo_is_gone_while_the_others_stay() -> None:
    client, sent = _client(
        async_get_tracked_collection_entries=[
            _photos(PHOTO, OTHER),
            _photos(PHOTO, OTHER),
            # A read cut short lists too few photos and proves nothing.
            _photos(),
            _photos(OTHER, PHOTO, removed=(PHOTO,)),
        ]
    )
    await client.async_delete_photo(PHOTO)
    sent.assert_awaited_once_with(
        "delete_instamatic_snap", encode_photo_deletion(PHOTO)
    )


async def test_a_deletion_that_took_another_photo_is_unconfirmed() -> None:
    client, _sent = _client(
        async_get_tracked_collection_entries=[_photos(PHOTO, OTHER), _photos()]
    )
    with pytest.raises(RequestTimeoutError, match="deletion"):
        await client.async_delete_photo(PHOTO)


async def test_a_photo_missed_by_one_read_is_still_deleted() -> None:
    client, sent = _client(
        async_get_tracked_collection_entries=[
            _photos(OTHER),
            _photos(PHOTO, THIRD),
            _photos(OTHER, THIRD),
        ]
    )
    await client.async_delete_photo(PHOTO)
    sent.assert_awaited_once()


async def test_a_photo_the_robot_no_longer_has_needs_no_message() -> None:
    odd = HermesCollectionEntry(b"\xff", b"not a photo ID")
    client, sent = _client(
        async_get_tracked_collection_entries=[(odd, *_photos(OTHER))]
    )
    await client.async_delete_photo(PHOTO)
    sent.assert_not_awaited()
