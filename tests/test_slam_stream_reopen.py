"""Saved pages of another floor, sent again when a map stream reopens."""

from dataclasses import replace

import pytest

from tests.test_slam_floor_recheck import displayed, plan, store_with_client
from tests.test_slam_map import synthetic_slam_entry, synthetic_structure_entry

PHOTO = "map_compressed_rgb"
STRUCTURE = "map_integrated"


@pytest.fixture
async def store(hass):
    """A verified floor 1 whose robot also keeps one photo page of floor 2."""

    async def selection():
        return displayed()

    store = await store_with_client(hass, selection, candidate=page())
    await hass.async_block_till_done()
    assert store.floor_plan_is_current(plan())
    yield store
    await store.async_shutdown()


def page(sequence=1, **changes):
    return replace(
        synthetic_slam_entry(mission_id=2, **changes),
        sequence_start_ns=100,
        sequence_no=sequence,
    )


def reopen(store, *names):
    for name in names:
        store._set_stream_state(name, "retrying")
        store._set_stream_state(name, "connecting")


async def test_first_identical_copy_after_a_reopen_keeps_the_floor(store) -> None:
    reopen(store, PHOTO, STRUCTURE)
    revision = store.revision
    await store.async_add(page(2))
    assert store.floor_plan_is_current(plan())
    assert store.revision == revision

    # The same page again on one subscription is not part of its replay.
    await store.async_add(page(3))
    assert not store.live_session_verified


@pytest.mark.parametrize("change", [{"page_x": 3}, {"surface_height": 8}])
async def test_new_content_after_a_reopen_still_blocks(store, change) -> None:
    reopen(store, PHOTO)
    await store.async_add(page(2, **change))
    assert not store.live_session_verified


async def test_the_other_layer_reopening_allows_nothing(store) -> None:
    reopen(store, STRUCTURE)
    await store.async_add(page(2))
    assert not store.live_session_verified


async def test_a_page_of_the_other_layer_still_blocks(store) -> None:
    reopen(store, PHOTO, STRUCTURE)
    await store.async_add_structure(synthetic_structure_entry(mission_id=2))
    assert not store.live_session_verified
    # While the switch is open, a resent page is evidence like any other.
    await store.async_add(page(2))
    assert store._missions.blocks_active


async def test_a_floor_change_forgets_what_was_expected(store) -> None:
    reopen(store, PHOTO)
    store.set_expected_mission_id(2)
    store.set_expected_mission_id(1)
    await store.async_add(synthetic_slam_entry(mission_id=1))
    await store.async_add_structure(synthetic_structure_entry(mission_id=1))
    assert store.live_session_verified
    await store.async_add(page(2))
    assert not store.live_session_verified


async def test_an_unverified_floor_expects_no_resend(store) -> None:
    store._invalidate_live_session()
    reopen(store, PHOTO)
    await store.async_add(synthetic_slam_entry(mission_id=1))
    await store.async_add_structure(synthetic_structure_entry(mission_id=1))
    assert store.live_session_verified
    await store.async_add(page(2))
    assert not store.live_session_verified
