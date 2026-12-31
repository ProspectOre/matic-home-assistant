"""A silent, docked robot does not send another page at the settle deadline."""

from datetime import UTC, datetime
from unittest.mock import Mock

import pytest
from homeassistant.config_entries import ConfigEntryState

from custom_components.matic_robot import (
    slam_map_store,
    slam_snapshot,
    workspace_map_readiness,
)
from custom_components.matic_robot.client import decode_slam_tile
from custom_components.matic_robot.slam_map_store import (
    MAP_SETTLE_SECONDS,
    SlamMapStore,
)
from custom_components.matic_robot.workspace_socket import WorkspaceSocket
from tests.slam_store_probes import encode_snapshot
from tests.test_slam_map import synthetic_slam_entry, synthetic_structure_entry
from tests.test_workspace_socket import _connection, _Hass, _LifecycleEntry


@pytest.fixture
def clock(monkeypatch):
    """Advance the map clock independently of the Home Assistant event loop."""
    now = Mock(return_value=100.0)
    later = Mock()
    monkeypatch.setattr(workspace_map_readiness, "monotonic", now)
    monkeypatch.setattr(slam_map_store, "monotonic", now)
    monkeypatch.setattr(workspace_map_readiness, "async_call_later", later)

    def advance(seconds: float) -> None:
        now.return_value += seconds

    def wake() -> None:
        later.call_args.args[2](datetime.now(UTC))

    return later, advance, wake


async def test_quiet_verified_map_wakes_once_after_last_topology_change(hass, clock):
    later, advance, wake = clock
    store = SlamMapStore(hass, "first-map")
    notify = Mock()
    stop = workspace_map_readiness.async_watch_map_readiness(hass, store, notify)
    await store.async_add(synthetic_slam_entry())
    later.assert_not_called()
    await store.async_add_structure(synthetic_structure_entry())
    assert later.call_args.args[1] == MAP_SETTLE_SECONDS

    # A burst shares a timer. At the first deadline both layers have grown.
    advance(1)
    await store.async_add(synthetic_slam_entry(page_x=4))
    await store.async_add_structure(synthetic_structure_entry(page_x=4))
    assert later.call_count == 1
    advance(MAP_SETTLE_SECONDS - 1)
    wake()
    assert later.call_count == 2
    assert later.call_args.args[1] == 1
    notify.assert_not_called()
    assert not store.map_complete

    # No more pages arrive. A reader such as the archive may observe the
    # settled map first. That must not consume the panel's notification.
    advance(1)
    assert store.map_complete
    revision = store.revision
    wake()
    notify.assert_called_once_with()
    assert store.revision == revision
    await store.async_add(synthetic_slam_entry(surface_height=8))
    assert later.call_count == 2
    notify.assert_called_once_with()

    # An unmatched extension revokes readiness and cannot pass on time alone.
    await store.async_add(synthetic_slam_entry(page_x=5))
    assert not store.map_complete
    assert notify.call_count == 2
    advance(MAP_SETTLE_SECONDS)
    wake()
    assert not store.map_complete
    assert notify.call_count == 2
    stop()
    await store.async_shutdown()


async def test_late_settle_timer_cannot_hide_a_revocation(hass, clock):
    """A catalog read can see the settled map before its timer runs."""
    later, advance, wake = clock
    store = SlamMapStore(hass, "delayed-wake")
    notify = Mock()
    stop = workspace_map_readiness.async_watch_map_readiness(hass, store, notify)
    await store.async_add(synthetic_slam_entry())
    await store.async_add_structure(synthetic_structure_entry())
    advance(MAP_SETTLE_SECONDS)
    assert store.health.complete
    await store.async_add(synthetic_slam_entry(page_x=4))
    assert not store.map_complete
    notify.assert_called_once_with()
    await store.async_add(synthetic_slam_entry(page_x=4, surface_height=7))
    later.assert_called_once()
    # The late callback checks the new deadline. Never publish the old one.
    wake()
    assert later.call_count == 2
    advance(MAP_SETTLE_SECONDS)
    wake()
    notify.assert_called_once_with()
    assert not store.map_complete
    await store.async_add_structure(synthetic_structure_entry(page_x=4))
    advance(MAP_SETTLE_SECONDS)
    wake()
    assert store.map_complete
    assert notify.call_count == 2
    stop()
    await store.async_shutdown()


async def test_larger_replacement_revokes_a_settled_map(hass, clock, monkeypatch):
    """A page can change the topology without adding a key."""
    later, advance, wake = clock
    store = SlamMapStore(hass, "growing-page")
    photo, structure = synthetic_slam_entry(with_rgb=False), synthetic_structure_entry()
    notify = Mock()
    stop = workspace_map_readiness.async_watch_map_readiness(hass, store, notify)
    await store.async_add(photo)
    await store.async_add_structure(structure)
    advance(MAP_SETTLE_SECONDS)
    wake()
    assert store.map_complete
    notify.assert_called_once_with()

    # The same page now includes color and forces at least one eviction.
    limit = sum(len(page.key) + len(page.value) for page in (photo, structure))
    monkeypatch.setattr(slam_map_store, "MAX_STORED_BYTES", limit)
    await store.async_add(synthetic_slam_entry())
    assert store.health.truncated
    assert not store.map_complete
    assert notify.call_count == 2
    assert later.call_count == 2
    advance(MAP_SETTLE_SECONDS)
    wake()
    assert not store.map_complete
    assert notify.call_count == 2
    stop()
    await store.async_shutdown()


@pytest.mark.parametrize("changed", [False, True])
async def test_last_retained_page_wakes_a_settled_legacy_map(hass, clock, changed):
    """The last replay proof may arrive after the only settle timer has fired."""
    later, advance, wake = clock
    store = SlamMapStore(hass, "replay")
    photos = tuple(synthetic_slam_entry(page_x=x) for x in (1, 3))
    structures = tuple(synthetic_structure_entry(page_x=x) for x in (1, 3))
    metadata = slam_snapshot.SnapshotMetadata(
        decode_slam_tile(photos[0]).mission_token,
        True,
        1,
        1,
        slam_snapshot.LEGACY_BOUNDS,
        None,
    )
    await store._pages._legacy.async_save(encode_snapshot(photos, structures, metadata))
    await store.async_load()
    notify = Mock()
    stop = workspace_map_readiness.async_watch_map_readiness(hass, store, notify)
    await store.async_add(photos[0])
    await store.async_add_structure(structures[0])
    # Fill the old gap in both layers, but hold back a retained edge page.
    await store.async_add(synthetic_slam_entry(page_x=2))
    await store.async_add_structure(synthetic_structure_entry(page_x=2))
    await store.async_add_structure(structures[1])
    advance(MAP_SETTLE_SECONDS)
    wake()
    assert not store.map_complete
    notify.assert_not_called()

    before = store.revision
    last = synthetic_slam_entry(page_x=3, surface_height=8) if changed else photos[1]
    await store.async_add(last)
    notify.assert_called_once_with()
    assert store.map_complete
    assert store.revision == before + int(changed)
    await store.async_add(last)
    notify.assert_called_once_with()
    assert later.call_count == 1
    stop()
    await store.async_shutdown()


def test_status_only_notification_and_cancellation_on_unload(clock):
    later, advance, wake = clock
    entry = _LifecycleEntry("entry-a")
    scene = entry.runtime_data.slam_map
    scene.topology_changed_at = 100.0
    scene.health.complete = False
    manager = WorkspaceSocket(_Hass([entry]))
    manager.track_entry(entry)
    connection = _connection()
    manager.subscribe(connection, "entry-a", 5)
    connection.send_event.assert_not_called()

    advance(MAP_SETTLE_SECONDS)
    scene.health.complete = True
    wake()
    connection.send_event.assert_called_once()
    event = connection.send_event.call_args.args[1]["invalidation"]
    assert event["resources"] == ["status"]
    assert event["revisions"]["scene"] == scene.revision
    assert event["coherence_generation"] == 1

    scene.topology_changed_at += MAP_SETTLE_SECONDS
    scene.health.complete = False
    scene.publish()
    assert later.call_count == 2
    entry.set_state(ConfigEntryState.UNLOAD_IN_PROGRESS)
    later.return_value.assert_called_once_with()
    connection.send_event.reset_mock()
    assert not scene.listeners
    scene.health.complete = True
    advance(MAP_SETTLE_SECONDS)
    wake()
    connection.send_event.assert_not_called()


def test_session_loss_cancels_settle_until_verified_again(clock):
    later, advance, wake = clock
    scene = _LifecycleEntry("entry-a").runtime_data.slam_map
    scene.topology_changed_at = 100.0
    notify = Mock()
    stop = workspace_map_readiness.async_watch_map_readiness(_Hass([]), scene, notify)
    assert later.call_count == 1
    scene.live_session_verified = False
    scene.publish()
    later.return_value.assert_called_once_with()
    advance(1)
    scene.live_session_verified = True
    scene.publish()
    assert later.call_count == 2
    assert later.call_args.args[1] == MAP_SETTLE_SECONDS - 1
    advance(MAP_SETTLE_SECONDS - 1)
    wake()
    notify.assert_called_once_with()
    stop()
