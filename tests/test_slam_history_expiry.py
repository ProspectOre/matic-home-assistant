"""Saved-map history tests grouped by store, archive, and expiry behavior."""

from __future__ import annotations

import asyncio
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import pytest
from google.protobuf.message import DecodeError

from custom_components.matic_robot import slam_history_format as history_format
from custom_components.matic_robot.slam_history import (
    SlamHistoryStore,
)
from custom_components.matic_robot.slam_history_format import (
    build_snapshot,
)
from tests.slam_history_fixtures import _add, _scene


async def test_history_trash_expiry_watcher_tracks_deadline_and_shutdown(hass) -> None:
    store = SlamHistoryStore(hass, "history-expiry-watcher")
    await store.async_load()
    record_id = await _add(store)
    await store.async_mutate(
        "delete",
        [record_id],
        expected_generation=store.generation,
        request_id="trash-for-expiry",
        now=datetime.now(UTC) - timedelta(seconds=2),
    )
    store._snapshots = [
        replace(item, deleted_until=datetime.now(UTC) - timedelta(seconds=1))
        if item.record_id == record_id
        else item
        for item in store._snapshots
    ]
    expired = asyncio.Event()
    remove_listener = store.async_add_listener(expired.set)
    expiry = asyncio.create_task(store.async_expire_trash_until_closed())
    try:
        await asyncio.wait_for(expired.wait(), timeout=1)
        assert store.catalog() == ()
    finally:
        remove_listener()
        await store.async_shutdown()
        await asyncio.wait_for(expiry, timeout=1)


async def test_history_trash_expiry_retries_storage_errors_with_backoff(hass) -> None:
    store = SlamHistoryStore(hass, "history-expiry-retry")
    await store.async_load()
    record_id = await _add(store)
    await store.async_mutate(
        "delete",
        [record_id],
        expected_generation=store.generation,
        request_id="trash-for-retry",
    )
    store._snapshots = [
        replace(item, deleted_until=datetime.now(UTC) - timedelta(seconds=1))
        for item in store._snapshots
    ]
    attempts = 0

    async def fail_once(*, now=None):
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise OSError("transient storage failure")
        store._closed = True
        store._expiry_changed.set()
        return 0

    with patch.object(store, "async_expire_trash", fail_once):
        expiry = asyncio.create_task(store.async_expire_trash_until_closed())
        await asyncio.wait_for(expiry, timeout=3)
    assert attempts == 2
    await store.async_shutdown()


async def test_history_trash_expiry_without_matches_and_snapshot_compress_bound(hass):
    store = SlamHistoryStore(hass, "history-no-expiry")
    await store.async_load()
    record_id = await _add(store)
    await store.async_mutate(
        "delete", [record_id], expected_generation=store.generation, request_id="trash"
    )
    assert await store.async_expire_trash(now=datetime.now(UTC)) == 0
    await store.async_shutdown()

    with patch.object(history_format, "MAX_HISTORY_COMPRESSED_BYTES", 1):
        with pytest.raises(DecodeError, match="storage bounds"):
            build_snapshot(_scene(), 1, datetime.now(UTC), None)


async def test_history_trash_expiry_watcher_wakes_for_catalog_change(hass) -> None:
    """A catalog notification restarts the deadline wait before expiry."""
    store = SlamHistoryStore(hass, "history-expiry-wakeup")
    await store.async_load()
    record_id = await _add(store)
    await store.async_mutate(
        "delete",
        [record_id],
        expected_generation=store.generation,
        request_id="trash-for-wakeup",
    )
    store._snapshots = [
        replace(item, deleted_until=datetime.now(UTC) + timedelta(seconds=0.05))
        for item in store._snapshots
    ]
    expiry = asyncio.create_task(store.async_expire_trash_until_closed())
    await asyncio.sleep(0)
    store._expiry_changed.set()
    await asyncio.sleep(0)
    store._closed = True
    store._expiry_changed.set()
    await asyncio.wait_for(expiry, timeout=1)
    store._closed = False
    await store.async_shutdown()


async def test_history_trash_expiry_watcher_returns_when_closed_at_deadline(
    hass,
) -> None:
    """A closed store exits after its current deadline wait completes."""
    store = SlamHistoryStore(hass, "history-expiry-closed")
    await store.async_load()
    record_id = await _add(store)
    await store.async_mutate(
        "delete",
        [record_id],
        expected_generation=store.generation,
        request_id="trash-for-close",
    )
    store._snapshots = [
        replace(item, deleted_until=datetime.now(UTC) + timedelta(seconds=0.05))
        for item in store._snapshots
    ]
    expiry = asyncio.create_task(store.async_expire_trash_until_closed())
    await asyncio.sleep(0.005)
    store._closed = True
    await asyncio.wait_for(expiry, timeout=1)
    await store.async_shutdown()


async def test_history_trash_expiry_watcher_propagates_cancellation(hass) -> None:
    """Cancellation during an expiry operation is never swallowed."""
    store = SlamHistoryStore(hass, "history-expiry-cancel")
    await store.async_load()
    record_id = await _add(store)
    await store.async_mutate(
        "delete",
        [record_id],
        expected_generation=store.generation,
        request_id="trash-for-cancel",
    )
    store._snapshots = [
        replace(item, deleted_until=datetime.now(UTC) - timedelta(seconds=1))
        for item in store._snapshots
    ]

    async def cancelled_expiry():
        raise asyncio.CancelledError

    with patch.object(store, "async_expire_trash", cancelled_expiry):
        expiry = asyncio.create_task(store.async_expire_trash_until_closed())
        with pytest.raises(asyncio.CancelledError):
            await expiry
    store._set_capacity_blocked(False)
    await store.async_shutdown()
