"""Live map collection, initial reads and selected-floor snapshot recovery."""

from __future__ import annotations

import asyncio
from collections import defaultdict
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest

from custom_components.matic_robot import slam_map_store as slam_map_store_module
from custom_components.matic_robot.client.exceptions import CannotConnectError
from custom_components.matic_robot.client.models import HermesCollectionEntry
from custom_components.matic_robot.slam_map_store import (
    SlamMapStore,
)
from tests.hermes_fakes import watch
from tests.test_slam_map import synthetic_slam_entry, synthetic_structure_entry


async def test_slam_map_store_collects_live_pages_and_skips_corruption(hass) -> None:
    store = SlamMapStore(hass, "live-entry")
    await store.async_load()
    both_layers_read = asyncio.Barrier(2)

    async def live_entries(name):
        if name == "map_compressed_rgb":
            yield synthetic_slam_entry()
        else:
            assert name == "map_integrated"
            yield synthetic_structure_entry()
        yield HermesCollectionEntry(b"bad", b"bad")
        await both_layers_read.wait()
        raise asyncio.CancelledError

    client = SimpleNamespace(async_watch=watch(live_entries))

    with pytest.raises(asyncio.CancelledError):
        await store.async_collect(client)
    assert store.tile_count == 1
    assert store.structure_tile_count == 1
    assert store.health.invalid_tiles == 2


async def test_slam_map_store_primes_both_layers_from_tracked_snapshots(hass) -> None:
    """A fresh install seeds a map even when subscriptions do not replay."""
    store = SlamMapStore(hass, "prime-entry")
    await store.async_load()
    calls: list[tuple[str, int]] = []

    async def snapshot(name, *, limit):
        calls.append((name, limit))
        if name == "map_compressed_rgb":
            return (synthetic_slam_entry(), HermesCollectionEntry(b"bad", b"bad"))
        assert name == "map_integrated"
        return (
            synthetic_structure_entry(),
            HermesCollectionEntry(b"bad-structure", b"bad"),
        )

    client = SimpleNamespace(async_get_tracked_collection_entries=snapshot)

    await store.async_prime(client)

    assert calls == [("map_compressed_rgb", 1), ("map_integrated", 1)]
    assert store.tile_count == 1
    assert store.structure_tile_count == 1
    assert store.live_session_verified
    assert store.health.invalid_tiles == 2
    assert store.health.bootstrap_state == "complete"
    assert store.health.bootstrap_photo_seen is True
    assert store.health.bootstrap_structure_seen is True
    assert store.health.bootstrap_failures == 0


async def test_slam_map_store_prime_is_best_effort_on_snapshot_failure(hass) -> None:
    """A failed seed must leave the long-lived collectors free to retry."""
    store = SlamMapStore(hass, "prime-failure-entry")
    await store.async_load()

    async def snapshot(_name, *, limit):
        assert limit == 1
        raise CannotConnectError("synthetic disconnect")

    client = SimpleNamespace(async_get_tracked_collection_entries=snapshot)

    await store.async_prime(client)

    assert store.tile_count == 0
    assert store.structure_tile_count == 0
    assert not store.live_session_verified
    assert store.health.bootstrap_state == "failed"
    assert store.health.bootstrap_photo_seen is False
    assert store.health.bootstrap_structure_seen is False
    assert store.health.bootstrap_failures == 2


async def test_slam_map_store_prime_reports_one_layer_failure(hass) -> None:
    store = SlamMapStore(hass, "prime-partial-entry")
    await store.async_load()

    async def snapshot(name, *, limit):
        assert limit == 1
        if name == "map_compressed_rgb":
            return (synthetic_slam_entry(),)
        raise CannotConnectError("synthetic structure disconnect")

    client = SimpleNamespace(async_get_tracked_collection_entries=snapshot)

    await store.async_prime(client)

    assert store.health.bootstrap_state == "partial"
    assert store.health.bootstrap_photo_seen is True
    assert store.health.bootstrap_structure_seen is False
    assert store.health.bootstrap_failures == 1


@pytest.mark.parametrize("readable_photo", [False, True])
async def test_slam_map_store_reports_a_map_version_it_cannot_read(
    hass, readable_photo
) -> None:
    """A layer whose pages all fail to decode is a format, not a bad page."""
    store = SlamMapStore(hass, "unsupported-entry")
    await store.async_load()
    unreadable = HermesCollectionEntry(b"newer", b"newer")

    async def snapshot(name, *, limit):
        if name == "map_compressed_rgb" and readable_photo:
            return (synthetic_slam_entry(),)
        return (unreadable,)

    await store.async_prime(
        SimpleNamespace(async_get_tracked_collection_entries=snapshot)
    )

    assert store.health.state == "unsupported"

    # An update that reads the pages, or a robot that sends the old ones again.
    await store.async_add(synthetic_slam_entry())
    await store.async_add_structure(synthetic_structure_entry())
    assert store.health.state == "degraded"


@pytest.mark.parametrize("other_floor", [False, True])
async def test_slam_map_store_reports_an_unreadable_version_on_a_selected_floor(
    hass, other_floor
) -> None:
    """Pages of another floor can be read, so only a layer with none is a format."""
    store = SlamMapStore(hass, "unsupported-floor-entry")
    await store.async_load()
    store.set_expected_mission_id(987654321)

    async def pages(name):
        yield HermesCollectionEntry(b"newer", b"newer")
        if other_floor:
            yield (
                synthetic_slam_entry()
                if name == "map_compressed_rgb"
                else synthetic_structure_entry()
            )

    await store.async_prime(SimpleNamespace(async_subscribe_collection_entries=pages))

    assert store.health.bootstrap_state == "complete"
    assert store.health.invalid_tiles == 2
    assert store.health.state == ("degraded" if other_floor else "unsupported")


async def test_slam_map_store_calls_an_empty_layer_neither_damage_nor_a_version(
    hass,
) -> None:
    """A layer with no pages, and one bad page beside a good one, are readable maps."""
    store = SlamMapStore(hass, "empty-layer-entry")
    await store.async_load()

    async def snapshot(name, *, limit):
        if name == "map_compressed_rgb":
            return (synthetic_slam_entry(), HermesCollectionEntry(b"bad", b"bad"))
        return ()

    await store.async_prime(
        SimpleNamespace(async_get_tracked_collection_entries=snapshot)
    )

    assert store.health.bootstrap_state == "complete"
    assert store.health.invalid_tiles == 1
    assert store.health.state == "degraded"


async def test_slam_map_store_prime_is_noop_after_shutdown(hass) -> None:
    store = SlamMapStore(hass, "prime-closed-entry")
    await store.async_load()
    await store.async_shutdown()
    client = SimpleNamespace(async_get_tracked_collection_entries=AsyncMock())

    await store.async_prime(client)

    client.async_get_tracked_collection_entries.assert_not_awaited()


async def test_slam_map_store_prime_propagates_cancellation(hass) -> None:
    store = SlamMapStore(hass, "prime-cancel-entry")
    await store.async_load()
    release = asyncio.Event()

    async def snapshot(_name, *, limit):
        assert limit == 1
        await release.wait()
        return ()

    client = SimpleNamespace(async_get_tracked_collection_entries=snapshot)
    task = asyncio.create_task(store.async_prime(client))
    await asyncio.sleep(0)
    task.cancel()

    with pytest.raises(asyncio.CancelledError):
        await task
    assert store.health.bootstrap_state == "not_started"

    client2 = SimpleNamespace(async_get_tracked_collection_entries=AsyncMock())

    async def gather_with_cancelled_result(*coroutines, return_exceptions):
        assert return_exceptions is True
        # The production gather awaits both layer readers. This substitute
        # returns the native-cancellation result directly, so close the
        # unstarted coroutines rather than leaving ResourceWarnings behind.
        for coroutine in coroutines:
            coroutine.close()
        return [asyncio.CancelledError(), ()]

    with patch(
        "custom_components.matic_robot.slam_map_store.asyncio.gather",
        new=gather_with_cancelled_result,
    ):
        with pytest.raises(asyncio.CancelledError):
            await store.async_prime(client2)


async def test_slam_map_store_prime_stops_if_closed_during_snapshot(hass) -> None:
    store = SlamMapStore(hass, "prime-race-entry")

    async def snapshot(_name, *, limit):
        assert limit == 1
        store._closed = True
        return ()

    await store.async_load()
    client = SimpleNamespace(async_get_tracked_collection_entries=snapshot)

    await store.async_prime(client)

    assert store.tile_count == 0


@pytest.mark.parametrize("fail_stream", [True, False])
async def test_slam_map_store_subscribes_again_after_failed_or_finished_streams(
    hass, fail_stream
) -> None:
    store = SlamMapStore(hass, "retry-entry")
    subscriptions = 0

    async def entries(name):
        nonlocal subscriptions
        subscriptions += 1
        if fail_stream:
            raise CannotConnectError("synthetic disconnect")
        if False:
            yield HermesCollectionEntry(b"", b"")

    client = SimpleNamespace(async_watch=watch(entries, 2))

    await store._async_collect_collection(
        client, "map_compressed_rgb", structural=False
    )

    assert subscriptions == 2
    assert store.health.stream_state == "retrying"
    assert store.health.state == "degraded"
    assert store.health.stream_failures == 2


async def test_slam_map_store_reports_an_unexpected_stream_error(hass) -> None:
    store = SlamMapStore(hass, "unexpected-stream-entry")

    async def entries(name):
        raise RuntimeError("synthetic collector failure")
        if False:
            yield HermesCollectionEntry(b"", b"")

    client = SimpleNamespace(async_watch=watch(entries))
    updates: list[str] = []
    remove_listener = store.async_add_listener(
        lambda: updates.append(store.health.stream_state)
    )

    # Only a robot error is retried; anything else is a defect and gets out.
    with pytest.raises(RuntimeError):
        await store._async_collect_collection(
            client, "map_compressed_rgb", structural=False
        )

    assert updates == ["connecting", "retrying"]
    assert store.health.stream_failures == 1
    remove_listener()
    store._notify_listeners()
    assert updates == ["connecting", "retrying"]


@pytest.mark.parametrize("bootstrap", [False, True])
async def test_selected_floor_snapshot_skips_retained_other_floor_pages(
    hass, bootstrap
):
    """The first acknowledged map pages may belong to another retained floor."""
    store = SlamMapStore(hass, "selected-floor-snapshot")
    store.set_expected_mission_id(0x1234ABCD)
    await store.async_add(synthetic_slam_entry())
    await store.async_add_structure(synthetic_structure_entry())
    await store.async_add(synthetic_slam_entry(mission_id=2))
    for candidate in store._missions.pending.values():
        candidate.blocks_active = False
    closed = []
    consumed = defaultdict(int)

    async def subscribe(name):
        make = (
            synthetic_structure_entry
            if name == "map_integrated"
            else synthetic_slam_entry
        )
        try:
            consumed[name] += 1
            yield HermesCollectionEntry(b"malformed-retained-key", b"invalid")
            for mission in (2, 3, 0x1234ABCD, 4):
                consumed[name] += 1
                yield make(mission_id=mission)
        finally:
            closed.append(name)

    client = SimpleNamespace(async_subscribe_collection_entries=subscribe)
    if bootstrap:
        await store.async_prime(client)
    else:
        await store._async_refresh_after_candidate_expiry(client)
    assert store.live_session_verified
    assert store.mission_identity.mission_id == 0x1234ABCD
    assert consumed == {"map_compressed_rgb": 4, "map_integrated": 4}
    assert store.health.invalid_tiles == 2
    assert sorted(closed) == ["map_compressed_rgb", "map_integrated"]
    assert store.tile_count == store.structure_tile_count == 1
    await store.async_shutdown()


@pytest.mark.parametrize("bound", ["pages", "bytes", "deadline", "idle", "end"])
async def test_selected_floor_snapshot_bounds_unmatched_stream(hass, bound):
    """A feed without selected-floor proof closes within finite resource limits."""
    store = SlamMapStore(hass, "bounded-selected-floor-snapshot")
    store.set_expected_mission_id(0x1234ABCD)
    closed = False

    async def subscribe(_name):
        nonlocal closed
        try:
            if bound == "end":
                return
            yield synthetic_slam_entry(mission_id=2)
            if bound == "idle":
                await asyncio.Event().wait()
            yield synthetic_slam_entry(mission_id=2, page_x=2)
        finally:
            closed = True

    client = SimpleNamespace(async_subscribe_collection_entries=subscribe)
    with (
        patch.object(
            slam_map_store_module,
            "MAP_SNAPSHOT_MAX_PAGES",
            1 if bound == "pages" else 3,
        ),
        patch.object(
            slam_map_store_module,
            "MAP_SNAPSHOT_MAX_BYTES",
            1 if bound == "bytes" else 10**6,
        ),
        patch.object(
            slam_map_store_module,
            "MAP_SNAPSHOT_TIMEOUT",
            0 if bound == "deadline" else 1,
        ),
        patch.object(slam_map_store_module, "MAP_SNAPSHOT_IDLE_TIMEOUT", 0.001),
    ):
        assert (
            await store._async_read_map_layer(client, "map_compressed_rgb", False) == ()
        )
    assert closed or bound == "deadline"  # An unstarted generator has no finally body.
    assert not store.live_session_verified
    await store.async_shutdown()


@pytest.mark.parametrize("change", ["floor", "close", "cancel"])
async def test_selected_floor_snapshot_discards_changed_context(hass, change):
    """An in-flight read cannot revalidate a changed selection or unloaded store."""
    store = SlamMapStore(hass, "changed-selected-floor-snapshot")
    store.set_expected_mission_id(0x1234ABCD)
    closed = False

    async def subscribe(_name):
        nonlocal closed
        try:
            if change == "floor":
                store.set_expected_mission_id(2)
                store.set_expected_mission_id(0x1234ABCD)
            elif change == "close":
                store._closed = True
            else:
                raise asyncio.CancelledError
            yield synthetic_slam_entry()
        finally:
            closed = True

    client = SimpleNamespace(async_subscribe_collection_entries=subscribe)
    if change == "cancel":
        with pytest.raises(asyncio.CancelledError):
            await store._async_read_map_layer(client, "map_compressed_rgb", False)
    else:
        assert (
            await store._async_read_map_layer(client, "map_compressed_rgb", False) == ()
        )
    assert closed
    assert not store.live_session_verified
    await store.async_shutdown()


@pytest.mark.parametrize("bootstrap", [False, True])
async def test_map_snapshot_pair_discards_selection_change(hass, bootstrap):
    """Even an ABA selection change invalidates both pending layer results."""
    store = SlamMapStore(hass, "changed-snapshot-pair")
    store.set_expected_mission_id(0x1234ABCD)

    async def snapshot(*_args, **_kwargs):
        store.set_expected_mission_id(2)
        store.set_expected_mission_id(0x1234ABCD)
        return (synthetic_slam_entry(),)

    with patch.object(store, "_async_read_map_layer", side_effect=snapshot):
        if bootstrap:
            await store.async_prime(SimpleNamespace())
            assert store.health.bootstrap_state == "not_started"
        else:
            await store._async_refresh_after_candidate_expiry(SimpleNamespace())
    assert store.tile_count == 0
    assert not store.live_session_verified
    await store.async_shutdown()


async def test_map_snapshot_retries_for_changed_selected_floor(hass):
    """A retained one-sided candidate still gets its missing layer after selection."""
    store = SlamMapStore(hass, "retry-changed-selected-floor")
    store.set_expected_mission_id(0x1234ABCD)
    await store.async_add(synthetic_slam_entry())
    await store.async_add_structure(synthetic_structure_entry())
    candidate = await store.async_add(synthetic_slam_entry(mission_id=2))
    store._missions.pending[candidate.mission_token].blocks_active = False
    calls = 0
    store._collection_client = SimpleNamespace()

    async def snapshot(_client, _name, structural):
        nonlocal calls
        calls += 1
        if calls == 1:
            store.set_expected_mission_id(2)
        make = synthetic_structure_entry if structural else synthetic_slam_entry
        return (make(mission_id=0x1234ABCD if calls <= 2 else 2),)

    with (
        patch.object(store, "_async_read_map_layer", side_effect=snapshot),
        patch.object(slam_map_store_module, "CANDIDATE_REFRESH_RETRY_SECONDS", 0),
    ):
        await store._async_refresh_after_candidate_expiry(store._collection_client)
        assert not store.live_session_verified
        assert store._candidate_refresh_retry_cancel is not None
        await asyncio.sleep(0)
        await hass.async_block_till_done()
    assert calls == 4
    assert store.live_session_verified
    assert store.mission_identity.mission_id == 2
    assert store._candidate_refresh_retry_cancel is None
    await store.async_shutdown()
