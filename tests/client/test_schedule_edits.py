"""Cleaning schedule edits: their bytes, and when none is sent."""

from __future__ import annotations

from unittest.mock import AsyncMock

import pytest

from custom_components.matic_robot.client import MaticHermesClient, ScheduleChangedError
from custom_components.matic_robot.client.commands import (
    ScheduleEdit,
    encode_schedule_edit,
    is_schedule_key,
)
from custom_components.matic_robot.client.models import HermesCollectionEntry
from tests.wire_builders import _bfield, _vfield

# Mission 42, event 00000000-0000-0000-0000-000000000007.
KEY = bytes.fromhex("0a05152a0000001a0d0a0b1209110700000000000000")


def test_edits_match_the_encoder_samples() -> None:
    assert encode_schedule_edit(ScheduleEdit.REMOVE, KEY) == bytes.fromhex(
        "1a160a05152a0000001a0d0a0b1209110700000000000000"
    )
    assert encode_schedule_edit(ScheduleEdit.TOGGLE, KEY) == bytes.fromhex(
        "22160a05152a0000001a0d0a0b1209110700000000000000"
    )


@pytest.mark.parametrize(
    "key",
    [
        b"",
        b"morning",
        KEY[:7],
        KEY[7:],
        # The refill schedule key has the same parts the other way round.
        _bfield(1, KEY[9:]) + _bfield(2, KEY[2:7]),
        KEY + _vfield(4, 1),
        # A mission ID that isn't a fixed32, and an event ID without words.
        _bfield(1, _vfield(2, 42)) + KEY[7:],
        KEY[:7] + _bfield(3, _bfield(1, _bfield(2, b""))),
    ],
)
def test_an_unknown_key_is_never_sent(key: bytes) -> None:
    assert not is_schedule_key(key)
    with pytest.raises(ValueError, match="not a schedule key"):
        encode_schedule_edit(ScheduleEdit.REMOVE, key)


async def test_only_nameable_schedules_with_a_known_state_change() -> None:
    weekly = _bfield(1, _vfield(1, 1)) + _bfield(3, _vfield(1, 480))
    suggested = _bfield(1, weekly) + _bfield(10, b"")
    client = MaticHermesClient("robot.invalid", 16320)
    client.async_get_tracked_collection_entries = AsyncMock(
        return_value=(
            HermesCollectionEntry(b"other", suggested),
            HermesCollectionEntry(KEY, b"\xff"),
            HermesCollectionEntry(KEY, suggested),
        )
    )
    (stored,) = await client.schedules.async_read()
    assert (stored.key, stored.schedule.enabled) == (KEY, None)

    async def transmit(_channel, _payload, *, before_send):
        await before_send()
        raise AssertionError("sent")

    client._connection._async_send_channel_payload = transmit
    with pytest.raises(ScheduleChangedError):
        await client.schedules.async_set_enabled(KEY, stored.revision, True)
