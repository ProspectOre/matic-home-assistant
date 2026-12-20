"""Fresh active-floor proof after a saved-floor page interrupts live mapping."""

import asyncio
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from custom_components.matic_robot.client import FloorPlan, MappedFloor, mission_token
from custom_components.matic_robot.slam_map_store import SlamMapStore
from tests.test_slam_map import synthetic_slam_entry, synthetic_structure_entry


def plan(active=1, floors=(1, 2)):
    return FloorPlan(
        active,
        "active",
        b"active",
        (),
        mapped_floors=tuple(MappedFloor(i, str(i), mission_token(i)) for i in floors),
    )


def displayed(active=1, floors=(1, 2)):
    mapped = plan(active, floors).mapped_floors
    return SimpleNamespace(
        active_floor=next((f for f in mapped if f.mission_id == active), None),
        mapped_floors=mapped,
    )


async def store_with_client(hass, selection, structure=1, *, candidate=None):
    store = SlamMapStore(hass, "active-floor-recheck")
    store.set_expected_mission_id(1)
    await store.async_add(synthetic_slam_entry(mission_id=1))
    await store.async_add_structure(synthetic_structure_entry(mission_id=1))
    assert store.live_session_verified

    async def pages(name):
        if name == "map_compressed_rgb":
            yield synthetic_slam_entry(mission_id=2)
            yield synthetic_slam_entry(mission_id=1, page_x=8)
        else:
            yield synthetic_structure_entry(mission_id=structure, page_x=8)

    store._collection_client = SimpleNamespace(
        async_get_displayed_mission=selection, async_subscribe_collection_entries=pages
    )
    await store.async_add(candidate or synthetic_slam_entry(mission_id=2))
    assert not store.live_session_verified
    return store


async def test_saved_floor_replay_recovers_before_expiry(hass):
    selection = AsyncMock(return_value=displayed())
    store = await store_with_client(hass, selection)
    await hass.async_block_till_done()
    assert store.floor_plan_is_current(plan())
    selection.assert_awaited_once_with()
    assert store.tile_count == store.structure_tile_count == 1
    assert store._candidate_expiry_cancel is None
    await store.async_shutdown()


@pytest.mark.parametrize(
    "current,structure",
    [
        (displayed(2), 1),
        (displayed(1, (1,)), 1),
        (displayed(), 2),
        (None, 1),
        (displayed(None), 1),
    ],
)
async def test_incomplete_or_conflicting_proof_stays_blocked(hass, current, structure):
    selection = AsyncMock(
        return_value=current, side_effect=TimeoutError if current is None else None
    )
    store = await store_with_client(hass, selection, structure)
    await hass.async_block_till_done()
    await store.async_add(synthetic_slam_entry(mission_id=1))
    await store.async_add_structure(synthetic_structure_entry(mission_id=1))
    assert not store.live_session_verified
    assert store._candidate_expiry_cancel is not None
    await store.async_shutdown()


@pytest.mark.parametrize("change", ["selection", "page", "shutdown"])
async def test_newer_evidence_cancels_floor_proof(hass, change):
    started = asyncio.Event()
    release = asyncio.Event()

    async def read():
        started.set()
        await release.wait()
        return displayed()

    store = await store_with_client(hass, read)
    await asyncio.wait_for(started.wait(), 2)
    if change == "selection":
        store.set_expected_mission_id(2)
        store.set_expected_mission_id(1)
    elif change == "page":
        await store.async_add_structure(synthetic_structure_entry(mission_id=2))
    else:
        await store.async_shutdown()
    release.set()
    await hass.async_block_till_done()
    assert not store.live_session_verified
    if change != "shutdown":
        await store.async_shutdown()


async def test_expiry_during_failed_recheck_requires_new_selection_proof(hass):
    async def expire():
        for candidate in store._missions.pending.values():
            candidate.first_seen_at -= 30
        store._expire_incomplete_candidates()
        raise TimeoutError

    store = await store_with_client(hass, expire)
    await hass.async_block_till_done()
    assert not store.live_session_verified
    assert store._candidate_refresh_retry_cancel is not None
    store._collection_client.async_get_displayed_mission = AsyncMock(
        return_value=displayed()
    )
    store._cancel_candidate_refresh_retry()
    store._schedule_candidate_refresh()
    await hass.async_block_till_done()
    assert store.floor_plan_is_current(plan())
    assert store._candidate_refresh_retry_cancel is None
    assert store.tile_count == store.structure_tile_count == 1
    await store.async_shutdown()


async def test_unidentified_map_cannot_use_quick_proof(hass):
    store = SlamMapStore(hass, "no-active-map")
    assert not await store._missions.async_confirm_inactive(
        SimpleNamespace(), None, store._async_read_map_layer
    )
    await store.async_shutdown()


async def test_saved_floor_burst_needs_one_check_and_keeps_both_layers(hass):
    selection = AsyncMock(return_value=displayed())
    store = await store_with_client(hass, selection)
    await store.async_add_structure(synthetic_structure_entry(mission_id=2))
    await hass.async_block_till_done()
    selection.assert_awaited_once_with()
    assert store.floor_plan_is_current(plan())
    store.set_expected_mission_id(2)
    assert store.floor_plan_is_current(plan(2))
    await store.async_shutdown()


async def test_confirmed_floor_switch_outlasts_expiry(hass):
    selection = AsyncMock(return_value=displayed(2))
    store = await store_with_client(hass, selection)
    await hass.async_block_till_done()
    for candidate in store._missions.pending.values():
        candidate.first_seen_at -= 30
    store._expire_incomplete_candidates()
    await hass.async_block_till_done()
    await store.async_add(synthetic_slam_entry(mission_id=1))
    await store.async_add_structure(synthetic_structure_entry(mission_id=1))
    assert not store.live_session_verified
    await store.async_add_structure(synthetic_structure_entry(mission_id=2))
    store.set_expected_mission_id(2)
    assert store.floor_plan_is_current(plan(2))
    await store.async_shutdown()


async def test_exact_saved_floor_replay_does_not_restart_positive_proof(hass):
    started = asyncio.Event()
    release = asyncio.Event()
    replay = replace(
        synthetic_slam_entry(mission_id=2), sequence_start_ns=100, sequence_no=1
    )

    async def read():
        started.set()
        await release.wait()
        return displayed()

    selection = AsyncMock(side_effect=read)
    store = await store_with_client(hass, selection, candidate=replay)
    try:
        await asyncio.wait_for(started.wait(), 2)
        await store.async_add(replay)
        release.set()
        await hass.async_block_till_done()
        assert store.floor_plan_is_current(plan())

        selection.assert_awaited_once_with()
        assert store.tile_count == store.structure_tile_count == 1

        selection.side_effect = None
        selection.return_value = displayed(2)
        await store.async_add(replace(replay, sequence_no=2))
        assert not store.live_session_verified
        await hass.async_block_till_done()
        assert not store.live_session_verified
    finally:
        release.set()
        await store.async_shutdown()
