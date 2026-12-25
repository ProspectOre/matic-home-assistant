"""Carpet and hard-floor zones: stored entries and commands, byte for byte."""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock

import pytest
from google.protobuf.message import DecodeError

from custom_components.matic_robot.client.api import MaticHermesClient
from custom_components.matic_robot.client.commands import (
    encode_floor_zone_addition,
    encode_floor_zone_removal,
)
from custom_components.matic_robot.client.models import HermesCollectionEntry, MapZone
from custom_components.matic_robot.client.zones import decode_floor_zone

# Samples the owner made with the app's own encoder and decoder, not taken from
# a robot: mission 42 and the UUID that ends in 7.
KEY = "0a05152a000000120b1209110700000000000000"
BORDER = (
    "0a3212300a0a0d000020c015000080bf0a0a0d000000c0150000c0bf"
    "0a0a0d0000c0bf15000080bf0a0a0d000000c015000000bf"
)
DIAMOND = ((-2.5, -1.0), (-2.0, -1.5), (-1.5, -1.0), (-2.0, -0.5))
ADD_CARPET = "0a05152a000000121910021a1512130a110a0a0d000000c015000080bf150000003f"
ADD_HARD_FLOOR = ADD_CARPET.replace("1002", "1001")
REMOVE = "0a05152a0000001a0b1209110700000000000000"


def _entry(key: str = KEY, value: str = BORDER + "1002") -> HermesCollectionEntry:
    return HermesCollectionEntry(bytes.fromhex(key), bytes.fromhex(value))


@pytest.mark.parametrize(
    ("value", "kind"),
    [
        ("1001", "hard_floor"),
        ("1002", "carpet"),
        ("1003", "hard_floor"),
        ("1004", "carpet"),
        ("1000", "unknown"),
        ("1005", "unknown"),
        ("", "unknown"),
    ],
)
def test_a_stored_zone_keeps_its_exact_floor_type(value: str, kind: str) -> None:
    zone = decode_floor_zone(_entry(value=BORDER + value))
    raw = int(value[2:] or "0", 16)
    assert zone == MapZone(42, kind, raw, DIAMOND, region_id=7)  # type: ignore[arg-type]


def test_a_whole_uuid_is_read_and_sent_back() -> None:
    high = "090200000000000000"
    zone = decode_floor_zone(
        _entry("0a05152a0000001214" + "1212" + high + "110700000000000000")
    )
    assert zone.region_id == 2 << 64 | 7
    removal = encode_floor_zone_removal(mission_id=42, region_id=zone.region_id)
    assert removal.hex() == "0a05152a0000001a141212" + high + "110700000000000000"


@pytest.mark.parametrize(
    "entry",
    [
        _entry(key="0a05152a000000"),
        _entry(key="0a05152a00000012021200"),
        _entry(key="0a05152a000000120412020807"),
        _entry(key="0a05152a000000120b1209190700000000000000"),
        _entry(value="1002"),
        _entry(value=BORDER + "10021002"),
        HermesCollectionEntry(bytes.fromhex(KEY), b"\0" * (256 * 1024 + 1)),
    ],
)
def test_a_damaged_zone_is_not_guessed(entry: HermesCollectionEntry) -> None:
    with pytest.raises(DecodeError):
        decode_floor_zone(entry)


@pytest.mark.parametrize(
    ("kind", "raw", "added"),
    [("carpet", 2, ADD_CARPET), ("hard_floor", 1, ADD_HARD_FLOOR)],
)
async def test_commands_match_the_samples(kind: Any, raw: int, added: str) -> None:
    client = MaticHermesClient("robot.local", 1, hostname="robot.local")
    send = client._connection._async_send_channel_payload = AsyncMock()
    await client.async_add_drawn_zone(kind, 42, [(-2.0, -1.0, 0.5)])
    await client.async_remove_zone_region(MapZone(42, kind, raw, DIAMOND, region_id=7))
    sent = [(call.args[0], call.args[1].hex()) for call in send.await_args_list]
    assert sent == [("semantics_override", added), ("semantics_override", REMOVE)]


def test_only_real_floor_types_and_ids_are_sent() -> None:
    with pytest.raises(ValueError, match="floor_type"):
        encode_floor_zone_addition(mission_id=42, floor_type=3, circles=[(1, 1, 1)])
    for region_id in (0, 1 << 128):
        with pytest.raises(ValueError, match="UUID"):
            encode_floor_zone_removal(mission_id=42, region_id=region_id)
