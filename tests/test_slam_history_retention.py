"""Automatic map history retention policies."""

import asyncio
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import pytest

from custom_components.matic_robot import slam_history_format as history_format
from custom_components.matic_robot.slam_history import SlamHistoryStore
from tests.test_slam_history_edges import _add, _capture, _scene


@pytest.mark.parametrize("days", [7, 30, 90])
async def test_automatic_map_age_and_protection(hass, days):
    store = SlamHistoryStore(hass, f"age-{days}")
    await store.async_load()
    assert store.retention_days == 30
    first = await _add(store)
    kept = await _add(store, 1, 6)
    await store.async_mutate(
        "keep", [kept], expected_generation=store.generation, request_id="protect"
    )
    request = {
        "expected_generation": store.generation,
        "request_id": "policy",
        "retention_days": days,
    }
    ack = await store.async_mutate("set_retention", [], **request)
    assert await store.async_mutate("set_retention", [], **request) == ack
    await store.async_shutdown()
    store = SlamHistoryStore(hass, f"age-{days}")
    await store.async_load()
    assert store.retention_days == days
    deadline = store.catalog()[0].created_at + timedelta(days=days)
    assert await store.async_expire_trash(now=deadline - timedelta(seconds=1)) == 0
    await _capture(store, "pause_capture", "pause")
    assert await store.async_expire_trash(now=deadline) == 0
    assert store.catalog()[0].record_id == first
    await _capture(store, "resume_capture", "resume")
    assert await store.async_expire_trash(now=deadline) == 1
    assert await store.async_expire_trash(now=deadline + timedelta(days=1)) == 0
    assert [row.record_id for row in store.catalog()] == [kept]
    await store.async_shutdown()


async def test_history_upgrade_and_failed_policy_preserve_versions(hass):
    store = SlamHistoryStore(hass, "upgrade-policy")
    with patch.object(store._store, "async_load", return_value={"snapshots": []}):
        await store.async_load()
    await _add(store)
    assert store.retention_days is None
    assert await store.async_expire_trash(now=datetime(2030, 1, 1, tzinfo=UTC)) == 0
    generation = store.generation
    for days in [None, True, 0, 7.0, "30", 31]:
        with pytest.raises(
            history_format.HistoryRequestError, match="invalid-history-mutation"
        ):
            await store.async_mutate(
                "set_retention",
                [],
                expected_generation=generation,
                request_id="invalid",
                retention_days=days,
            )
    with patch.object(store, "_persist_locked", side_effect=OSError):
        with pytest.raises(OSError):
            await store.async_mutate(
                "set_retention",
                [],
                expected_generation=generation,
                request_id="fail",
                retention_days=7,
            )
    assert store.retention_days is None
    assert store.generation == generation
    await store.async_shutdown()


async def test_shortening_retention_wakes_the_background_worker(hass):
    store = SlamHistoryStore(hass, "policy-worker")
    await store.async_load()
    assert await store.async_add(
        _scene(), 1, created_at=datetime.now(UTC) - timedelta(days=8)
    )
    expired = asyncio.Event()
    remove = store.async_add_listener(
        lambda: None if store.catalog() else expired.set()
    )
    worker = asyncio.create_task(store.async_expire_trash_until_closed())
    try:
        await asyncio.sleep(0)
        await store.async_mutate(
            "set_retention",
            [],
            expected_generation=store.generation,
            request_id="shorter",
            retention_days=7,
        )
        await asyncio.wait_for(expired.wait(), timeout=2)
        assert store.catalog() == ()
    finally:
        remove()
        await store.async_shutdown()
        await asyncio.wait_for(worker, timeout=2)
