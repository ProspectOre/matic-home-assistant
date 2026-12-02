"""Retention guarantees while a saved scene is used for comparison."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import pytest
from homeassistant.core import HomeAssistant

from custom_components.matic_robot import slam_history_format as history_format
from custom_components.matic_robot.client.slam_tiles import decode_slam_tile
from custom_components.matic_robot.scene_encoding import encode_slam_scene
from custom_components.matic_robot.slam_history import SlamHistoryStore
from custom_components.matic_robot.slam_history_format import HistoryRequestError
from tests.test_slam_map import synthetic_slam_entry

START = datetime(2026, 12, 1, tzinfo=UTC)
MISSION_ID = 0x1234ABCD


def _scene(page_x: int) -> bytes:
    tile = decode_slam_tile(synthetic_slam_entry(page_x=page_x))
    return encode_slam_scene((tile,))


async def _add(store: SlamHistoryStore, page_x: int, minute: int) -> str:
    assert await store.async_add(
        _scene(page_x),
        page_x + 1,
        created_at=START + timedelta(minutes=minute),
        mission_token=f"{MISSION_ID:064x}",
    )
    return store.catalog()[-1].record_id


async def test_protected_source_survives_capacity_eviction_and_refusal(
    hass: HomeAssistant,
) -> None:
    store = SlamHistoryStore(hass, "comparison-source-capacity")
    await store.async_load()

    with patch.object(history_format, "MAX_HISTORY_ITEMS", 2):
        selected = await _add(store, 0, 0)
        disposable = await _add(store, 1, 6)
        async with store.protect_comparison_source(selected):
            captured = await _add(store, 2, 12)
            assert [item.record_id for item in store.catalog()] == [
                selected,
                captured,
            ]
            assert disposable not in {item.record_id for item in store.catalog()}

        await store.async_mutate(
            "keep",
            [captured],
            request_id="keep-capacity-peer",
            expected_generation=store.generation,
        )
        async with store.protect_comparison_source(selected):
            assert not await store.async_add(
                _scene(3),
                4,
                created_at=START + timedelta(minutes=18),
                mission_token=f"{MISSION_ID:064x}",
            )
            assert {item.record_id for item in store.catalog()} == {
                selected,
                captured,
            }

    await store.async_shutdown()


async def test_protection_blocks_latest_coalescing_until_context_exits(
    hass: HomeAssistant,
) -> None:
    store = SlamHistoryStore(hass, "comparison-source-coalescing")
    await store.async_load()

    with patch.object(history_format, "MAX_HISTORY_ITEMS", 1):
        selected = await _add(store, 0, 0)
        async with store.protect_comparison_source(selected):
            assert not await store.async_add(
                _scene(1),
                2,
                created_at=START + timedelta(seconds=30),
                mission_token=f"{MISSION_ID:064x}",
            )
            assert [item.record_id for item in store.catalog()] == [selected]

        assert await store.async_add(
            _scene(1),
            2,
            created_at=START + timedelta(seconds=30),
            mission_token=f"{MISSION_ID:064x}",
        )
        assert len(store.catalog()) == 1
        assert store.catalog()[0].record_id != selected

    await store.async_shutdown()


async def test_overlapping_comparison_holds_release_independently(
    hass: HomeAssistant,
) -> None:
    store = SlamHistoryStore(hass, "comparison-source-overlapping-holds")
    await store.async_load()

    with patch.object(history_format, "MAX_HISTORY_ITEMS", 1):
        selected = await _add(store, 0, 0)
        async with store.protect_comparison_source(selected):
            async with store.protect_comparison_source(selected):
                assert store._comparison_sources[selected] == 2
            assert store._comparison_sources[selected] == 1
            assert not await store.async_add(
                _scene(1),
                2,
                created_at=START + timedelta(seconds=30),
                mission_token=f"{MISSION_ID:064x}",
            )
        assert selected not in store._comparison_sources
        assert await store.async_add(
            _scene(1),
            2,
            created_at=START + timedelta(seconds=30),
            mission_token=f"{MISSION_ID:064x}",
        )

    await store.async_shutdown()


async def test_protection_rejects_unknown_trashed_and_reserved_sources(
    hass: HomeAssistant,
) -> None:
    store = SlamHistoryStore(hass, "comparison-source-validation")
    await store.async_load()
    with pytest.raises(HistoryRequestError, match="history-record-not-found"):
        async with store.protect_comparison_source("missing"):
            pytest.fail("an unknown source cannot be protected")

    trashed = await _add(store, 0, 0)
    await store.async_mutate(
        "delete",
        [trashed],
        request_id="trash-comparison-source",
        expected_generation=store.generation,
    )
    with pytest.raises(HistoryRequestError, match="history-record-not-found"):
        async with store.protect_comparison_source(trashed):
            pytest.fail("a trashed source cannot be protected")

    with patch.object(history_format, "MAX_HISTORY_ITEMS", 1):
        await store.async_mutate(
            "restore",
            [trashed],
            request_id="restore-comparison-source",
            expected_generation=store.generation,
        )
        started = asyncio.Event()
        release = asyncio.Event()
        executor = hass.async_add_executor_job

        async def delayed_snapshot(function, *args):
            if function.__name__ == "build_snapshot":
                started.set()
                await release.wait()
            return await executor(function, *args)

        with patch.object(hass, "async_add_executor_job", delayed_snapshot):
            capture = asyncio.create_task(
                store.async_add(
                    _scene(1),
                    2,
                    created_at=START + timedelta(seconds=30),
                    mission_token=f"{MISSION_ID:064x}",
                )
            )
            await asyncio.wait_for(started.wait(), timeout=2)
            with pytest.raises(
                HistoryRequestError, match="history-generation-conflict"
            ):
                async with store.protect_comparison_source(trashed):
                    pytest.fail("a reserved source cannot be protected")
            release.set()
            assert await capture

    await store.async_shutdown()
