"""A read that stalls must not look like zones or schedules somebody deleted."""

from __future__ import annotations

from unittest.mock import AsyncMock

import pytest

from custom_components.matic_robot.client import MaticHermesClient
from custom_components.matic_robot.client.models import HermesCollectionEntry


def _entries(*keys: bytes) -> tuple[HermesCollectionEntry, ...]:
    return tuple(HermesCollectionEntry(key, b"synthetic", None, None) for key in keys)


def _client(*reads: tuple[HermesCollectionEntry, ...]) -> MaticHermesClient:
    client = MaticHermesClient("robot.invalid", 16320)
    client.async_get_tracked_collection_entries = AsyncMock(side_effect=reads)
    return client


async def _read(client: MaticHermesClient, name: str) -> list[bytes]:
    entries = await client._async_optional_collection(name, limit=8)
    assert entries is not None
    return [entry.key for entry in entries]


@pytest.mark.parametrize("name", ["schedule_events", "semantics_override", "zones"])
async def test_a_stalled_read_keeps_what_the_robot_still_has(name: str) -> None:
    whole = _entries(b"a", b"b")
    client = _client(whole, (), whole, _entries(b"a"), whole)

    for _ in range(3):
        assert await _read(client, name) == [b"a", b"b"]


async def test_what_was_deleted_goes_after_a_second_look() -> None:
    client = _client(_entries(b"a", b"b"), _entries(b"a"), _entries(b"a"), (), ())

    assert await _read(client, "zones") == [b"a", b"b"]
    assert await _read(client, "zones") == [b"a"]
    assert await _read(client, "zones") == []


async def test_a_zone_removed_here_needs_no_second_look() -> None:
    """The edit has read the whole list already."""
    client = _client(_entries(b"a"), (), ())

    assert await _read(client, "zones") == [b"a"]
    assert await client.async_get_zones() == ()
    assert await _read(client, "zones") == []
    assert client.async_get_tracked_collection_entries.await_count == 3
