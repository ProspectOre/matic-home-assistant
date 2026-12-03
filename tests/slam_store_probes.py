"""What a live map store holds and would save, read for assertions."""

from collections.abc import Mapping

from custom_components.matic_robot.client import HermesCollectionEntry
from custom_components.matic_robot.slam_map_store import SlamMapStore
from custom_components.matic_robot.slam_snapshot import StoredSnapshot, encode_snapshot


def resident_bytes(store: SlamMapStore) -> int:
    """Raw page bytes held by the active map and every pending candidate."""
    return store._active_raw_bytes + store._missions.raw_bytes


def saved_snapshot(store: SlamMapStore) -> StoredSnapshot:
    """The payload the store saves for its current pages and health."""
    return encode_snapshot(
        tuple(store._entries.values()),
        tuple(store._structure_entries.values()),
        store._snapshot_health(),
    )


def stored_bytes(
    entries: Mapping[str, HermesCollectionEntry],
    structure_entries: Mapping[str, HermesCollectionEntry],
) -> int:
    """Measure retained keys and values independently of the store."""
    return sum(
        len(item.key) + len(item.value)
        for collection in (entries, structure_entries)
        for item in collection.values()
    )
