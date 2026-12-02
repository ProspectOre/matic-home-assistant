"""Mission selection, bounded pending pages and floor transitions."""

from __future__ import annotations

import asyncio
from dataclasses import replace
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, call, patch

import pytest
from google.protobuf.message import DecodeError

from custom_components.matic_robot import slam_map_store as slam_map_store_module
from custom_components.matic_robot.client.exceptions import CannotConnectError
from custom_components.matic_robot.client.models import FloorPlan, HermesCollectionEntry
from custom_components.matic_robot.slam_decoded_map import page_digest
from custom_components.matic_robot.slam_map_store import (
    CANDIDATE_CLASSIFICATION_SECONDS,
    SlamMapStore,
)
from custom_components.matic_robot.slam_snapshot import entry_bytes
from tests.test_slam_map import synthetic_slam_entry, synthetic_structure_entry


async def test_slam_map_store_follows_the_explicit_selected_floor(hass) -> None:
    """Saved-floor snapshot order cannot override the robot-selected mission."""
    store = SlamMapStore(hass, "selected-floor-entry")
    store.set_expected_mission_id(2)

    await store.async_add(synthetic_slam_entry(mission_id=1))
    await store.async_add_structure(synthetic_structure_entry(mission_id=1))
    assert store.mission_identity is None

    await store.async_add(synthetic_slam_entry(mission_id=2))
    await store.async_add_structure(synthetic_structure_entry(mission_id=2))
    assert store.mission_identity is not None
    assert store.mission_identity.mission_id == 2
    assert store.live_session_verified

    store.set_expected_mission_id(1)
    assert not store.live_session_verified
    await store.async_add(synthetic_slam_entry(mission_id=2, page_x=8))
    await store.async_add_structure(synthetic_structure_entry(mission_id=2, page_x=8))
    assert store.mission_identity.mission_id == 2
    assert not store.live_session_verified

    await store.async_add(synthetic_slam_entry(mission_id=1))
    await store.async_add_structure(synthetic_structure_entry(mission_id=1))
    assert store.mission_identity is not None
    assert store.mission_identity.mission_id == 1
    assert store.live_session_verified

    # Returning to a formerly retired floor is valid only after both fresh
    # layers prove it again.
    store.set_expected_mission_id(2)
    assert not store.live_session_verified
    await store.async_add(synthetic_slam_entry(mission_id=2))
    assert not store.live_session_verified
    await store.async_add_structure(synthetic_structure_entry(mission_id=2))
    assert store.mission_identity.mission_id == 2
    assert store.live_session_verified
    store.set_expected_mission_id(2)
    assert store.live_session_verified


async def test_slam_map_store_preserves_new_floor_pages_until_selection_updates(
    hass,
) -> None:
    """Acknowledged map pages survive the map-before-selection stream race."""
    store = SlamMapStore(hass, "selection-catch-up-entry")
    store.set_expected_mission_id(1)
    await store.async_add(synthetic_slam_entry(mission_id=1))
    await store.async_add_structure(synthetic_structure_entry(mission_id=1))
    assert store.live_session_verified

    new_photo = synthetic_slam_entry(mission_id=2)
    new_structure = synthetic_structure_entry(mission_id=2)
    new_token = (await store.async_add(new_photo)).mission_token
    await store.async_add_structure(new_structure)

    assert store.mission_identity is not None
    assert store.mission_identity.mission_id == 1
    assert not store.live_session_verified
    assert tuple(store._missions.pending[new_token].entries.values()) == (new_photo,)
    assert tuple(store._missions.pending[new_token].structure_entries.values()) == (
        new_structure,
    )

    store.set_expected_mission_id(2)

    assert store.mission_identity is not None
    assert store.mission_identity.mission_id == 2
    assert store.live_session_verified
    assert tuple(store._entries.values()) == (new_photo,)
    assert tuple(store._structure_entries.values()) == (new_structure,)


async def test_slam_map_store_stages_retired_floor_pages_before_return_selection(
    hass,
) -> None:
    """A return floor's acknowledged pages survive selection-watcher lag."""
    store = SlamMapStore(hass, "return-selection-catch-up-entry")
    store.set_expected_mission_id(1)
    first_photo = synthetic_slam_entry(mission_id=1)
    first_structure = synthetic_structure_entry(mission_id=1)
    first_token = (await store.async_add(first_photo)).mission_token
    await store.async_add_structure(first_structure)

    store.set_expected_mission_id(2)
    await store.async_add(synthetic_slam_entry(mission_id=2))
    await store.async_add_structure(synthetic_structure_entry(mission_id=2))
    assert first_token in store._missions.retired
    assert store.mission_identity is not None
    assert store.mission_identity.mission_id == 2

    return_photo = synthetic_slam_entry(mission_id=1, page_x=4)
    return_structure = synthetic_structure_entry(mission_id=1, page_x=4)
    await store.async_add(return_photo)
    await store.async_add_structure(return_structure)

    assert first_token in store._missions.pending
    assert not store.live_session_verified

    store.set_expected_mission_id(1)

    assert store.mission_identity is not None
    assert store.mission_identity.mission_id == 1
    assert store.live_session_verified
    assert tuple(store._entries.values()) == (return_photo,)
    assert tuple(store._structure_entries.values()) == (return_structure,)


async def test_slam_map_store_pauses_live_use_on_a_pending_new_mission(hass) -> None:
    """One new live layer hides the old floor until the replacement is proven."""
    first_plan = FloorPlan(0x1234ABCD, "first", b"first", ())
    second_plan = FloorPlan(2, "second", b"second", ())
    store = SlamMapStore(hass, "pending-mission-entry")
    await store.async_add(synthetic_slam_entry())
    await store.async_add_structure(synthetic_structure_entry())
    assert store.floor_plan_is_current(first_plan)

    await store.async_add(synthetic_slam_entry(mission_id=2))

    assert not store.floor_plan_is_current(first_plan)
    assert not store.floor_plan_is_current(second_plan)
    await store.async_add_structure(synthetic_structure_entry(mission_id=2))

    assert store.floor_plan_is_current(second_plan)
    assert not store.floor_plan_is_current(first_plan)


async def test_slam_map_store_does_not_revalidate_old_mission_while_pending(
    hass,
) -> None:
    """Delayed old pages cannot make a pending replacement map live again."""
    first_plan = FloorPlan(0x1234ABCD, "first", b"first", ())
    second_plan = FloorPlan(2, "second", b"second", ())
    store = SlamMapStore(hass, "delayed-old-mission-entry")
    await store.async_add(synthetic_slam_entry())
    await store.async_add_structure(synthetic_structure_entry())
    assert store.floor_plan_is_current(first_plan)

    # A new photographic layer invalidates the old map before the matching
    # structure layer arrives.  In-flight pages from the old token must not
    # make its cached map appear live during that interval.
    await store.async_add(synthetic_slam_entry(mission_id=2))
    await store.async_add(synthetic_slam_entry(page_x=8))
    await store.async_add_structure(synthetic_structure_entry(page_x=8))

    assert not store.live_session_verified
    assert not store.floor_plan_is_current(first_plan)
    assert not store.floor_plan_is_current(second_plan)

    await store.async_add_structure(synthetic_structure_entry(mission_id=2))

    assert store.floor_plan_is_current(second_plan)
    assert not store.floor_plan_is_current(first_plan)


async def test_slam_map_store_expires_one_sided_candidate_before_recovery(
    hass,
) -> None:
    """A failed replacement subscription cannot permanently pause the map."""
    active_plan = FloorPlan(0x1234ABCD, "active", b"active", ())
    store = SlamMapStore(hass, "expired-candidate-entry")
    await store.async_add(synthetic_slam_entry())
    await store.async_add_structure(synthetic_structure_entry())
    assert store.floor_plan_is_current(active_plan)

    candidate = synthetic_slam_entry(mission_id=2)
    with patch(
        "custom_components.matic_robot.slam_map_store.monotonic", return_value=0
    ):
        candidate_token = (await store.async_add(candidate)).mission_token
    assert not store.live_session_verified

    with patch(
        "custom_components.matic_robot.slam_map_store.monotonic",
        return_value=CANDIDATE_CLASSIFICATION_SECONDS + 1,
    ):
        await store.async_add(synthetic_slam_entry(page_x=8))
        assert not store.live_session_verified
        await store.async_add_structure(synthetic_structure_entry(page_x=8))

    assert store.live_session_verified
    assert store.floor_plan_is_current(active_plan)
    assert candidate_token in store._missions.pending
    assert not store._missions.pending[candidate_token].blocks_active
    assert candidate_token not in store._missions.retired
    store._collection_client = SimpleNamespace()

    # Repeated pages from the classified alternative remain contrary live
    # evidence. Each one must fail closed, while fresh proof from both active
    # layers may still recover the floor between those observations.
    with (
        patch.object(store, "_schedule_candidate_refresh") as schedule_refresh,
        patch(
            "custom_components.matic_robot.slam_map_store.monotonic",
            return_value=CANDIDATE_CLASSIFICATION_SECONDS + 2,
        ),
    ):
        for _ in range(10):
            await store.async_add(candidate)
            schedule_refresh.assert_called()
            assert not store.floor_plan_is_current(active_plan)
            await store.async_add(synthetic_slam_entry(page_x=8))
            await store.async_add_structure(synthetic_structure_entry(page_x=8))
            assert store.floor_plan_is_current(active_plan)
            assert not store._missions.pending[candidate_token].blocks_active


@pytest.mark.parametrize("structural", [False, True])
@pytest.mark.parametrize("change", ["page", "content", "version"])
async def test_expired_candidate_reblocks_on_fresh_floor_return(
    hass, structural: bool, change: str
) -> None:
    """Fresh candidate evidence blocks before either watcher catches up."""
    store = SlamMapStore(hass, "fresh-floor-return")
    store.set_expected_mission_id(1)
    await store.async_add(synthetic_slam_entry(mission_id=1))
    await store.async_add_structure(synthetic_structure_entry(mission_id=1))
    add = store.async_add_structure if structural else store.async_add
    fixture = synthetic_structure_entry if structural else synthetic_slam_entry
    first = replace(fixture(mission_id=2), sequence_start_ns=100, sequence_no=1)
    with patch(
        "custom_components.matic_robot.slam_map_store.monotonic", return_value=0
    ):
        token = (await add(first)).mission_token
    with patch(
        "custom_components.matic_robot.slam_map_store.monotonic",
        return_value=CANDIDATE_CLASSIFICATION_SECONDS + 1,
    ):
        await store.async_add(synthetic_slam_entry(mission_id=1))
        await store.async_add_structure(synthetic_structure_entry(mission_id=1))
        assert store.live_session_verified
        # Opaque wire metadata alone is still an unchanged page replay.
        await add(replace(first, value=first.value + b"\x98\x06\x01"))
        assert not store.live_session_verified
        # Re-establish independent active-layer proof before testing that fresh
        # candidate evidence blocks it again.
        await store.async_add(synthetic_slam_entry(mission_id=1))
        await store.async_add_structure(synthetic_structure_entry(mission_id=1))
        assert store.live_session_verified
        if change == "page":
            fresh = fixture(mission_id=2, page_x=3)
        elif change == "version":
            fresh = replace(first, sequence_no=2)
        elif structural:
            fresh = replace(
                first, value=first.value.replace(b"\x22" * 512, b"\x23" * 512)
            )
        else:
            fresh = replace(
                synthetic_slam_entry(mission_id=2, surface_height=8),
                sequence_start_ns=100,
                sequence_no=1,
            )
        await add(fresh)
        assert not store.live_session_verified
        assert store._missions.pending[token].blocks_active
    with patch(
        "custom_components.matic_robot.slam_map_store.monotonic",
        return_value=CANDIDATE_CLASSIFICATION_SECONDS + 2,
    ):
        # The renewed window cannot immediately expire using its old deadline.
        await store.async_add(synthetic_slam_entry(mission_id=1))
        await store.async_add_structure(synthetic_structure_entry(mission_id=1))
        assert not store.live_session_verified
        counterpart = store.async_add if structural else store.async_add_structure
        other_fixture = (
            synthetic_slam_entry if structural else synthetic_structure_entry
        )
        await counterpart(other_fixture(mission_id=2))
        assert not store.live_session_verified
        store.set_expected_mission_id(2)
        assert store.live_session_verified
        assert store.mission_identity.mission_id == 2
    await store.async_shutdown()


async def test_slam_map_store_promotes_a_late_candidate_counterpart(hass) -> None:
    """Expiry keeps the early candidate layer for a delayed subscription."""
    active_plan = FloorPlan(0x1234ABCD, "active", b"active", ())
    candidate_plan = FloorPlan(2, "candidate", b"candidate", ())
    store = SlamMapStore(hass, "late-candidate-counterpart-entry")
    await store.async_add(synthetic_slam_entry())
    await store.async_add_structure(synthetic_structure_entry())
    assert store.floor_plan_is_current(active_plan)

    with patch(
        "custom_components.matic_robot.slam_map_store.monotonic", return_value=0
    ):
        candidate_token = (
            await store.async_add(synthetic_slam_entry(mission_id=2))
        ).mission_token

    with patch(
        "custom_components.matic_robot.slam_map_store.monotonic",
        return_value=CANDIDATE_CLASSIFICATION_SECONDS + 1,
    ):
        await store.async_add(synthetic_slam_entry(page_x=8))
        await store.async_add_structure(synthetic_structure_entry(page_x=8))
        assert store.floor_plan_is_current(active_plan)
        assert not store._missions.pending[candidate_token].blocks_active

        await store.async_add_structure(synthetic_structure_entry(mission_id=2))

    assert store.live_session_verified
    assert store.floor_plan_is_current(candidate_plan)
    assert candidate_token not in store._missions.pending


async def test_slam_map_store_reconsiders_a_complete_candidate_after_expiry(
    hass,
) -> None:
    """A newer one-sided candidate cannot permanently reject an older pair."""
    active_plan = FloorPlan(0x1234ABCD, "active", b"active", ())
    complete_plan = FloorPlan(2, "complete", b"complete", ())
    store = SlamMapStore(hass, "reconsider-complete-candidate-entry")
    await store.async_add(synthetic_slam_entry())
    await store.async_add_structure(synthetic_structure_entry())
    assert store.floor_plan_is_current(active_plan)

    with patch(
        "custom_components.matic_robot.slam_map_store.monotonic", return_value=0
    ):
        await store.async_add(synthetic_slam_entry(mission_id=2))
        await store.async_add(synthetic_slam_entry(mission_id=3))
        await store.async_add_structure(synthetic_structure_entry(mission_id=2))

    assert not store.live_session_verified

    with patch(
        "custom_components.matic_robot.slam_map_store.monotonic",
        return_value=CANDIDATE_CLASSIFICATION_SECONDS + 1,
    ):
        # This active-map page causes expiry to classify the newer one-sided
        # candidate.  The retained, fully corroborated candidate must then
        # become eligible before old active data can re-establish itself.
        await store.async_add(synthetic_slam_entry(page_x=8))

    assert store.live_session_verified
    assert store.floor_plan_is_current(complete_plan)


async def _moved_page_snapshot(name: str, *, limit: int):
    assert limit == 1
    if name == "map_compressed_rgb":
        return (synthetic_slam_entry(page_x=8),)
    assert name == "map_integrated"
    return (synthetic_structure_entry(page_x=8),)


async def test_slam_map_store_revalidates_after_silent_candidate_expiry(hass) -> None:
    """A timer takes bounded fresh reads when map subscriptions stay quiet."""
    active_plan = FloorPlan(0x1234ABCD, "active", b"active", ())
    store = SlamMapStore(hass, "silent-candidate-expiry-entry")
    await store.async_add(synthetic_slam_entry())
    await store.async_add_structure(synthetic_structure_entry())
    assert store.floor_plan_is_current(active_plan)

    client = SimpleNamespace(
        async_get_collection_entries=AsyncMock(side_effect=_moved_page_snapshot)
    )
    store._collection_client = client
    with patch(
        "custom_components.matic_robot.slam_map_store.CANDIDATE_CLASSIFICATION_SECONDS",
        0,
    ):
        await store.async_add(synthetic_slam_entry(mission_id=2))
        await asyncio.sleep(0)
        await hass.async_block_till_done()

    assert store.floor_plan_is_current(active_plan)
    assert client.async_get_collection_entries.await_args_list == [
        call("map_compressed_rgb", limit=1),
        call("map_integrated", limit=1),
    ]


async def test_slam_map_store_revalidates_after_page_driven_candidate_expiry(
    hass,
) -> None:
    """A late active page schedules proof when it expires a candidate."""
    active_plan = FloorPlan(0x1234ABCD, "active", b"active", ())
    store = SlamMapStore(hass, "page-driven-candidate-expiry-entry")
    await store.async_add(synthetic_slam_entry())
    await store.async_add_structure(synthetic_structure_entry())
    assert store.floor_plan_is_current(active_plan)

    candidate_token = (
        await store.async_add(synthetic_slam_entry(mission_id=2))
    ).mission_token
    store._missions.pending[candidate_token].first_seen_at = (
        slam_map_store_module.monotonic() - CANDIDATE_CLASSIFICATION_SECONDS
    )

    client = SimpleNamespace(
        async_get_collection_entries=AsyncMock(side_effect=_moved_page_snapshot)
    )
    store._collection_client = client

    # This arrival relaxes the expired candidate before its scheduled timer
    # callback executes.  It supplies only one active layer, so the bounded
    # read is required to regain live proof.
    await store.async_add(synthetic_slam_entry(page_x=8))
    await hass.async_block_till_done()

    assert store.floor_plan_is_current(active_plan)
    assert client.async_get_collection_entries.await_args_list == [
        call("map_compressed_rgb", limit=1),
        call("map_integrated", limit=1),
    ]


async def test_slam_map_store_discards_refresh_after_live_revalidation(hass) -> None:
    """A slow expired-candidate read cannot override newer active proof."""
    active_plan = FloorPlan(0x1234ABCD, "active", b"active", ())
    store = SlamMapStore(hass, "discard-stale-candidate-refresh-entry")
    await store.async_add(synthetic_slam_entry())
    await store.async_add_structure(synthetic_structure_entry())
    active_token = (await store.async_decoded_map()).tiles[0].mission_token
    candidate = synthetic_slam_entry(mission_id=2)
    candidate_token = (await store.async_add(candidate)).mission_token
    store._missions.pending[candidate_token].blocks_active = False
    started = asyncio.Event()
    release = asyncio.Event()
    calls = 0

    async def snapshot(name: str, *, limit: int):
        nonlocal calls
        assert limit == 1
        calls += 1
        if calls == 2:
            started.set()
        await release.wait()
        if name == "map_compressed_rgb":
            return (candidate,)
        assert name == "map_integrated"
        return (synthetic_structure_entry(mission_id=2),)

    refresh = asyncio.create_task(
        store._async_refresh_after_candidate_expiry(
            SimpleNamespace(
                async_get_collection_entries=AsyncMock(side_effect=snapshot)
            )
        )
    )
    await started.wait()
    await store.async_add(synthetic_slam_entry(page_x=8))
    await store.async_add_structure(synthetic_structure_entry(page_x=8))
    assert store.floor_plan_is_current(active_plan)
    release.set()
    await refresh

    assert (await store.async_decoded_map()).tiles[0].mission_token == active_token
    assert candidate_token in store._missions.pending
    await store.async_shutdown()


async def test_slam_map_store_silent_expiry_refresh_fails_closed(hass) -> None:
    """A timed snapshot failure cannot reactivate the retained map."""
    store = SlamMapStore(hass, "failed-silent-candidate-expiry-entry")
    await store.async_add(synthetic_slam_entry())
    await store.async_add_structure(synthetic_structure_entry())
    assert store.live_session_verified

    client = SimpleNamespace(
        async_get_collection_entries=AsyncMock(
            side_effect=CannotConnectError("synthetic snapshot failure")
        )
    )
    store._collection_client = client
    with patch(
        "custom_components.matic_robot.slam_map_store.CANDIDATE_CLASSIFICATION_SECONDS",
        0,
    ):
        await store.async_add(synthetic_slam_entry(mission_id=2))
        await asyncio.sleep(0)
        await hass.async_block_till_done()

    assert not store.live_session_verified
    assert store._candidate_refresh_retry_cancel is not None
    await store.async_shutdown()


async def test_slam_map_store_retries_a_failed_silent_expiry_refresh(hass) -> None:
    """A transient revalidation failure retries without trusting cached tiles."""
    active_plan = FloorPlan(0x1234ABCD, "active", b"active", ())
    store = SlamMapStore(hass, "retry-silent-candidate-expiry-entry")
    await store.async_add(synthetic_slam_entry())
    await store.async_add_structure(synthetic_structure_entry())
    calls = 0

    async def snapshot(name: str, *, limit: int):
        nonlocal calls
        assert limit == 1
        calls += 1
        if calls <= 2:
            raise CannotConnectError("synthetic transient snapshot failure")
        if name == "map_compressed_rgb":
            return (synthetic_slam_entry(page_x=8),)
        assert name == "map_integrated"
        return (synthetic_structure_entry(page_x=8),)

    store._collection_client = SimpleNamespace(
        async_get_collection_entries=AsyncMock(side_effect=snapshot)
    )
    with (
        patch(
            "custom_components.matic_robot.slam_map_store.CANDIDATE_CLASSIFICATION_SECONDS",
            0,
        ),
        patch(
            "custom_components.matic_robot.slam_map_store.CANDIDATE_REFRESH_RETRY_SECONDS",
            0,
        ),
    ):
        await store.async_add(synthetic_slam_entry(mission_id=2))
        await asyncio.sleep(0)
        await hass.async_block_till_done()

    assert calls == 4
    assert store.floor_plan_is_current(active_plan)
    assert store._candidate_refresh_retry_cancel is None


async def test_slam_map_store_retries_an_empty_silent_expiry_refresh(hass) -> None:
    """An empty bounded read is insufficient to revalidate the active map."""
    store = SlamMapStore(hass, "empty-silent-candidate-expiry-entry")
    await store.async_add(synthetic_slam_entry())
    await store.async_add_structure(synthetic_structure_entry())
    candidate_token = (
        await store.async_add(synthetic_slam_entry(mission_id=2))
    ).mission_token
    store._missions.pending[candidate_token].blocks_active = False
    client = SimpleNamespace(async_get_collection_entries=AsyncMock(return_value=()))

    await store._async_refresh_after_candidate_expiry(client)

    assert not store.live_session_verified
    assert store._candidate_refresh_retry_cancel is not None
    await store.async_shutdown()


async def test_slam_map_store_retries_a_malformed_silent_expiry_refresh(hass) -> None:
    """Malformed bounded entries retain fail-closed state and retry later."""
    store = SlamMapStore(hass, "malformed-silent-candidate-expiry-entry")
    await store.async_add(synthetic_slam_entry())
    await store.async_add_structure(synthetic_structure_entry())
    candidate_token = (
        await store.async_add(synthetic_slam_entry(mission_id=2))
    ).mission_token
    store._missions.pending[candidate_token].blocks_active = False
    client = SimpleNamespace(
        async_get_collection_entries=AsyncMock(
            side_effect=(
                (HermesCollectionEntry(b"bad", b"bad"),),
                (synthetic_structure_entry(page_x=8),),
            )
        )
    )

    await store._async_refresh_after_candidate_expiry(client)

    assert not store.live_session_verified
    assert store.health.invalid_tiles == 1
    assert store._candidate_refresh_retry_cancel is not None
    await store.async_shutdown()


async def test_slam_map_store_shutdown_cancels_candidate_snapshot(hass) -> None:
    """Unload cancels a timed map snapshot before persisting private cache data."""
    store = SlamMapStore(hass, "cancel-silent-candidate-expiry-entry")
    await store.async_add(synthetic_slam_entry())
    await store.async_add_structure(synthetic_structure_entry())
    started = asyncio.Event()
    release = asyncio.Event()

    async def snapshot(_name: str, *, limit: int):
        assert limit == 1
        started.set()
        await release.wait()
        return ()

    store._collection_client = SimpleNamespace(
        async_get_collection_entries=AsyncMock(side_effect=snapshot)
    )
    with patch(
        "custom_components.matic_robot.slam_map_store.CANDIDATE_CLASSIFICATION_SECONDS",
        0,
    ):
        await store.async_add(synthetic_slam_entry(mission_id=2))
        await asyncio.sleep(0)
        await started.wait()
        task = store._candidate_refresh_task
        assert task is not None
        assert not task.done()
        await store.async_shutdown()

    assert task.cancelled()
    assert store._candidate_expiry_cancel is None


async def test_slam_map_store_candidate_expiry_ignores_a_closed_store(hass) -> None:
    """Timer and refresh callbacks cannot mutate an unloaded integration."""
    store = SlamMapStore(hass, "closed-silent-candidate-expiry-entry")
    client = SimpleNamespace(async_get_collection_entries=AsyncMock(return_value=()))
    store._closed = True

    store._schedule_candidate_expiry()
    store._async_handle_candidate_expiry(datetime.now())
    store._schedule_candidate_refresh()
    store._schedule_candidate_refresh_retry()
    store._async_handle_candidate_refresh_retry(datetime.now())
    await store._async_refresh_after_candidate_expiry(client)

    assert client.async_get_collection_entries.await_args_list == [
        call("map_compressed_rgb", limit=1),
        call("map_integrated", limit=1),
    ]


async def test_slam_map_store_waits_for_the_newest_pending_mission(hass) -> None:
    """A later mission signal prevents an older candidate from promotion."""
    store = SlamMapStore(hass, "newest-pending-mission-entry")
    await store.async_add(synthetic_slam_entry(mission=b"active"))
    await store.async_add_structure(synthetic_structure_entry(mission=b"active"))
    active_token = (await store.async_decoded_map()).tiles[0].mission_token

    await store.async_add(synthetic_slam_entry(mission=b"older"))
    await store.async_add(synthetic_slam_entry(mission=b"newer"))
    await store.async_add_structure(synthetic_structure_entry(mission=b"older"))

    assert (await store.async_decoded_map()).tiles[0].mission_token == active_token
    assert not store.live_session_verified

    await store.async_add_structure(synthetic_structure_entry(mission=b"newer"))

    assert (await store.async_decoded_map()).tiles[0].mission_token != active_token
    assert store.live_session_verified


async def test_slam_map_store_fails_closed_on_inconsistent_mission_ids(hass) -> None:
    store = SlamMapStore(hass, "mission-identity-entry")
    assert store.mission_identity is None
    opaque_entry = synthetic_slam_entry(mission=b"\x00")
    opaque_tile = await store.async_add(opaque_entry)
    assert store.mission_identity is not None
    assert store.mission_identity.mission_id is None

    digest = page_digest(opaque_tile)
    store._async_cache_entry(
        opaque_entry, replace(opaque_tile, mission_id=7), digest, structural=False
    )
    assert store.mission_identity.mission_id == 7
    with pytest.raises(DecodeError, match="identity changed"):
        store._async_cache_entry(
            opaque_entry, replace(opaque_tile, mission_id=8), digest, structural=False
        )

    candidate_entry = synthetic_slam_entry(mission_id=2)
    candidate_tile = replace(await store.async_add(candidate_entry), mission_id=3)
    with pytest.raises(DecodeError, match=r"candidate.*inconsistent"):
        store._async_cache_entry(
            candidate_entry, candidate_tile, digest, structural=False
        )


async def test_slam_map_store_promotes_confirmed_mission_and_ignores_retired(
    hass,
) -> None:
    store = SlamMapStore(hass, "mission-staging-entry")
    await store.async_add(synthetic_slam_entry(mission=b"active"))
    await store.async_add_structure(synthetic_structure_entry(mission=b"active"))
    active_token = (await store.async_decoded_map()).tiles[0].mission_token

    await store.async_add(synthetic_slam_entry(page_x=4, mission=b"candidate"))
    assert (await store.async_decoded_map()).tiles[0].mission_token == active_token

    await store.async_add_structure(
        synthetic_structure_entry(page_x=5, mission=b"active")
    )
    await store.async_add_structure(
        synthetic_structure_entry(page_x=4, mission=b"candidate")
    )
    candidate_token = (await store.async_decoded_map()).tiles[0].mission_token
    assert candidate_token != active_token
    promoted_revision = store.revision

    await store.async_add(synthetic_slam_entry(page_x=8, mission=b"active"))
    await store.async_add_structure(
        synthetic_structure_entry(page_x=8, mission=b"active")
    )
    assert store.revision == promoted_revision
    assert (await store.async_decoded_map()).tiles[0].mission_token == candidate_token


async def test_first_selected_floor_promotes_candidate_without_retiring_active_token(
    hass,
) -> None:
    store = SlamMapStore(hass, "first-selected-floor-candidate")
    store.set_expected_mission_id(1)
    token = (await store.async_add(synthetic_slam_entry(mission_id=2))).mission_token
    await store.async_add_structure(synthetic_structure_entry(mission_id=2))

    assert store._mission_token is None
    assert token in store._missions.pending
    assert token not in store._missions.retired

    store.set_expected_mission_id(2)

    assert store._mission_token == token
    assert store._mission_id == 2
    assert not store._missions.pending
    assert token not in store._missions.retired


async def test_slam_map_store_does_not_promote_older_incomplete_candidate(
    hass,
) -> None:
    store = SlamMapStore(hass, "interleaved-mission-entry")
    await store.async_add(synthetic_slam_entry(mission=b"active"))
    await store.async_add(synthetic_slam_entry(mission=b"older"))
    await store.async_add(synthetic_slam_entry(mission=b"newer"))
    await store.async_add_structure(synthetic_structure_entry(mission=b"newer"))
    newer_token = (await store.async_decoded_map()).tiles[0].mission_token
    revision = store.revision

    await store.async_add_structure(synthetic_structure_entry(mission=b"older"))
    await store.async_add(synthetic_slam_entry(page_x=8, mission=b"older"))

    assert store.revision == revision
    assert (await store.async_decoded_map()).tiles[0].mission_token == newer_token


async def test_slam_map_store_bounds_candidate_missions_and_pages(hass) -> None:
    store = SlamMapStore(hass, "candidate-bounds-entry")
    await store.async_add(synthetic_slam_entry(mission=b"active"))
    active_token = (await store.async_decoded_map()).tiles[0].mission_token
    with (
        patch(
            "custom_components.matic_robot.slam_map_store.MAX_CANDIDATE_MISSIONS",
            2,
        ),
        patch(
            "custom_components.matic_robot.slam_map_store.MAX_CANDIDATE_TILES_PER_LAYER",
            1,
        ),
    ):
        await store.async_add(synthetic_slam_entry(page_x=0, mission=b"first"))
        await store.async_add(synthetic_slam_entry(page_x=0, mission=b"second"))
        await store.async_add(synthetic_slam_entry(page_x=0, mission=b"third"))
        assert len(store._missions.pending) == 2
        await store.async_add_structure(
            synthetic_structure_entry(page_x=0, mission=b"first")
        )
        assert (await store.async_decoded_map()).tiles[0].mission_token == active_token
        await store.async_add(synthetic_slam_entry(page_x=10, mission=b"third"))
        await store.async_add_structure(
            synthetic_structure_entry(page_x=10, mission=b"third")
        )

    assert store.health.truncated is True
    assert store.health.dropped_photo_tiles == 1
    assert len(store._missions.pending) <= 2


async def test_candidate_byte_bound_preserves_newest_mission_when_total_exceeds_limit(
    hass,
) -> None:
    store = SlamMapStore(hass, "candidate-byte-bound-entry")
    store.set_expected_mission_id(1)
    page_bytes = entry_bytes(synthetic_slam_entry(mission_id=2)) + entry_bytes(
        synthetic_structure_entry(mission_id=2)
    )
    limit = page_bytes * 2 - 1
    with patch.object(slam_map_store_module, "MAX_CANDIDATE_BYTES", limit):
        for mission_id in (2, 3):
            await store.async_add(synthetic_slam_entry(mission_id=mission_id))
            await store.async_add_structure(
                synthetic_structure_entry(mission_id=mission_id)
            )

    oldest, newest = store._missions.pending.values()
    assert oldest.raw_bytes == 0
    assert oldest.truncated
    assert oldest.dropped_photo_tiles == 1
    assert oldest.dropped_structure_tiles == 1
    assert newest.raw_bytes == page_bytes
    assert not newest.truncated
    assert store._missions.raw_bytes <= limit


async def test_return_floor_retains_supported_map_before_selection_catches_up(hass):
    store = SlamMapStore(hass, "return-floor-buffer")
    store.set_expected_mission_id(1)
    await store.async_add(synthetic_slam_entry(mission_id=1))
    await store.async_add_structure(synthetic_structure_entry(mission_id=1))
    for page_x in range(160):
        await store.async_add(synthetic_slam_entry(page_x=page_x, mission_id=2))
    for page_x in range(160):
        await store.async_add_structure(
            synthetic_structure_entry(page_x=page_x, mission_id=2)
        )
    assert not store.live_session_verified
    store.set_expected_mission_id(2)
    assert store.live_session_verified
    assert store.tile_count == store.structure_tile_count == 160
    assert not store.health.truncated
    assert store.health.layer_overlap == 1
