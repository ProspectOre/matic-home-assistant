"""Pure encoding, validation and bounded collections for persisted SLAM maps.

The store supplies current resource limits and owns live admission and recovery.
Decoding returns data and provenance; it never verifies a live robot session.
"""

from __future__ import annotations

import base64
from collections import defaultdict
from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from typing import NamedTuple, NotRequired, TypedDict

from google.protobuf.message import DecodeError

from .client import (
    HermesCollectionEntry,
    SlamStructureTile,
    SlamTile,
    decode_slam_structure_tile,
    decode_slam_tile,
)
from .slam_decoded_map import PageDigests, page_digest
from .slam_page_log import PageRef

# Bounds applied before snapshots recorded their provenance.
LEGACY_BOUNDS = (1024, 16 * 1024 * 1024)
SPATIAL_BUCKETS_PER_AXIS = 8

RecoveryBaseline = tuple[frozenset[str], frozenset[str]]


@dataclass(frozen=True, slots=True)
class SnapshotLimits:
    """Resource admission limits supplied by the storage owner."""

    max_tiles: int
    max_bytes: int
    max_load_items_per_layer: int
    max_tile_entry_bytes: int
    max_health_counter: int

    @property
    def bounds(self) -> tuple[int, int]:
        """Return the persisted provenance for these limits."""
        return self.max_tiles, self.max_bytes

    def increment(self, value: int, amount: int = 1) -> int:
        """Saturate a diagnostic counter without accepting negative increments."""
        return increment_count(value, amount, maximum=self.max_health_counter)


class SnapshotMetadata(NamedTuple):
    """Immutable state captured by the owner before encoding a snapshot."""

    mission_token: str | None
    truncated: bool
    dropped_photo_tiles: int
    dropped_structure_tiles: int
    bounds: tuple[int, int]
    baseline: RecoveryBaseline | None


class StoredEntry(TypedDict):
    """One base64-encoded Hermes collection entry."""

    key: str
    value: str


class StoredBounds(TypedDict):
    """Resource limits in effect when the truncation latch was recorded."""

    tiles: int
    bytes: int


class StoredBaseline(TypedDict):
    """Retained coordinates needed to resume legacy truncation recovery."""

    tiles: list[str]
    structure_tiles: list[str]


class StoredMetadata(TypedDict):
    """Provenance a snapshot and a page index both carry."""

    mission_token: str | None
    truncated: bool
    dropped_photo_tiles: int
    dropped_structure_tiles: int
    bounds: StoredBounds
    legacy_retained: NotRequired[StoredBaseline]


class StoredSnapshot(StoredMetadata):
    """Version-one private storage shape: every page as base64 in JSON."""

    tiles: list[StoredEntry]
    structure_tiles: list[StoredEntry]


class StoredPageIndex(StoredMetadata):
    """Where each page of the binary log is, and the log's committed bytes."""

    generation: int
    length: int
    tiles: list[tuple[int, int]]
    structure_tiles: list[tuple[int, int]]


@dataclass(frozen=True, slots=True)
class LoadedSnapshot:
    """One fully decoded private storage snapshot built off the event loop."""

    mission_token: str | None
    mission_id: int | None
    entries: dict[str, HermesCollectionEntry]
    structure_entries: dict[str, HermesCollectionEntry]
    truncated: bool
    dropped_photo_tiles: int
    dropped_structure_tiles: int
    invalid_tiles: int
    dirty: bool
    # The (tiles, bytes) bounds the truncation latch was recorded under. A
    # latch from bounds smaller than this build applies may be cleared by a
    # complete live replay; one from the current bounds cannot.
    bounds: tuple[int, int]
    raw_bytes: int
    # The retained set recovery was armed with, when a snapshot persisted one.
    baseline: RecoveryBaseline | None = None
    # Content digests of the loaded pages.
    digests: PageDigests = field(default_factory=PageDigests)

    def can_recover_under(self, current_bounds: tuple[int, int]) -> bool:
        """Return whether a complete live replay may clear the latch."""
        return self.truncated and (
            self.bounds[0] < current_bounds[0] or self.bounds[1] < current_bounds[1]
        )


def encode_metadata(health: SnapshotMetadata) -> StoredMetadata:
    """Encode the provenance a snapshot and a page index both carry."""
    mission_token, truncated, dropped_photo, dropped_structure, bounds, baseline = (
        health
    )
    metadata: StoredMetadata = {
        "mission_token": mission_token,
        "truncated": truncated,
        "dropped_photo_tiles": dropped_photo,
        "dropped_structure_tiles": dropped_structure,
        # Provenance of any truncation latch. A build with larger bounds may
        # recover the latch from a complete live replay; the same bounds
        # cannot, because the evicted pages would be evicted again.
        "bounds": {"tiles": bounds[0], "bytes": bounds[1]},
    }
    if baseline is not None:
        # Content-free page coordinates only; retained while recovery is armed.
        metadata["legacy_retained"] = {
            "tiles": sorted(baseline[0]),
            "structure_tiles": sorted(baseline[1]),
        }
    return metadata


def _decode_stored_entry(
    item: Mapping[str, str], maximum: int
) -> HermesCollectionEntry:
    """Check both encoded fields before allocating their combined value."""
    encoded_key = item["key"]
    encoded_value = item["value"]
    encoded_limit = ((maximum + 2) // 3) * 4
    if any(
        not isinstance(value, str) or len(value) > encoded_limit
        for value in (encoded_key, encoded_value)
    ):
        raise ValueError("stored tile exceeds the encoded byte limit")
    decoded_bytes = sum(
        ((len(value) + 3) // 4) * 3
        - (2 if value.endswith("==") else int(value.endswith("=")))
        for value in (encoded_key, encoded_value)
    )
    if decoded_bytes > maximum:
        raise ValueError("stored tile exceeds the combined byte limit")
    return HermesCollectionEntry(
        base64.b64decode(encoded_key, validate=True),
        base64.b64decode(encoded_value, validate=True),
    )


def _stored_item(item: object, maximum: int) -> HermesCollectionEntry | None:
    """Return one version-one entry, or ``None`` when it is malformed."""
    if not isinstance(item, Mapping):
        return None
    try:
        return _decode_stored_entry(item, maximum)
    except KeyError, TypeError, ValueError:
        return None


def decode_snapshot(stored: object, limits: SnapshotLimits) -> LoadedSnapshot:
    """Decode and bound one version-one snapshot away from the event loop."""
    if not isinstance(stored, Mapping):
        return LoadedSnapshot(
            None, None, {}, {}, False, 0, 0, 1, True, limits.bounds, raw_bytes=0
        )
    admission = _Admission.start(stored, limits)
    for structural, name in ((False, "tiles"), (True, "structure_tiles")):
        items = stored.get(name, ())
        if not isinstance(items, Sequence) or isinstance(items, str | bytes):
            admission.reject()
            continue
        admission.admit_layer(
            structural,
            len(items),
            (
                _stored_item(item, limits.max_tile_entry_bytes)
                for item in items[: limits.max_load_items_per_layer]
            ),
        )
    return admission.loaded()


def decode_page_index(
    index: Mapping[str, object],
    read: Callable[[bool, Sequence[PageRef]], Iterator[HermesCollectionEntry | None]],
    limits: SnapshotLimits,
) -> LoadedSnapshot:
    """Decode and bound a page index, reading each page through ``read``."""
    admission = _Admission.start(index, limits)
    for structural, name in ((False, "tiles"), (True, "structure_tiles")):
        refs = _stored_refs(index.get(name, ()))
        if refs is None:
            admission.reject()
            continue
        admitted = refs[: limits.max_load_items_per_layer]
        admission.admit_layer(structural, len(refs), read(structural, admitted))
    return admission.loaded()


def _stored_refs(value: object) -> list[PageRef] | None:
    """Return the page references of one layer, or ``None`` when malformed."""
    if not isinstance(value, Sequence) or isinstance(value, str | bytes):
        return None
    refs: list[PageRef] = []
    for item in value:
        if (
            not isinstance(item, Sequence)
            or isinstance(item, str | bytes)
            or len(item) != 2
            or not all(
                isinstance(part, int) and not isinstance(part, bool) and part >= 0
                for part in item
            )
        ):
            return None
        refs.append(PageRef(item[0], item[1]))
    return refs


@dataclass(slots=True)
class _Admission:
    """Admit stored pages into bounded collections, tracking provenance."""

    limits: SnapshotLimits
    stored_mission: str | None
    mission_token: str | None
    truncated: bool
    dropped_photo: int
    dropped_structure: int
    bounds: tuple[int, int]
    baseline: RecoveryBaseline | None
    dirty: bool
    invalid: int = 0
    raw_bytes: int = 0
    entries: dict[str, HermesCollectionEntry] = field(default_factory=dict)
    structure_entries: dict[str, HermesCollectionEntry] = field(default_factory=dict)
    digests: PageDigests = field(default_factory=PageDigests)
    mission_ids: set[int] = field(default_factory=set)

    @classmethod
    def start(cls, stored: Mapping[str, object], limits: SnapshotLimits) -> _Admission:
        """Read the stored provenance before any page."""
        stored_mission = _stored_mission_token(stored.get("mission_token"))
        dropped_photo = _bounded_count(
            stored.get("dropped_photo_tiles", 0), limits.max_health_counter
        )
        dropped_structure = _bounded_count(
            stored.get("dropped_structure_tiles", 0), limits.max_health_counter
        )
        # Snapshots written before provenance was recorded come from the
        # smaller pre-0.5 limits. A malformed record is not evidence of
        # smaller bounds.
        stored_bounds = (
            _stored_bounds(stored["bounds"]) if "bounds" in stored else LEGACY_BOUNDS
        )
        baseline = (
            _stored_baseline(stored["legacy_retained"], limits.max_tiles)
            if "legacy_retained" in stored
            else None
        )
        return cls(
            limits,
            stored_mission,
            stored_mission,
            stored.get("truncated") is True,
            dropped_photo,
            dropped_structure,
            limits.bounds if stored_bounds is None else stored_bounds,
            baseline,
            dirty=(
                (stored.get("mission_token") is not None and stored_mission is None)
                or ("truncated" in stored and not isinstance(stored["truncated"], bool))
                or stored_bounds is None
                or ("legacy_retained" in stored and baseline is None)
                or dropped_photo != stored.get("dropped_photo_tiles", 0)
                or dropped_structure != stored.get("dropped_structure_tiles", 0)
            ),
        )

    def reject(self) -> None:
        """Count a malformed layer or page."""
        self.invalid = self.limits.increment(self.invalid)
        self.dirty = True

    def admit_layer(
        self,
        structural: bool,
        count: int,
        items: Iterator[HermesCollectionEntry | None],
    ) -> None:
        """Admit a layer's pages, ``items`` already cut to the load limit."""
        limits = self.limits
        item_limit = min(count, limits.max_load_items_per_layer)
        if count > item_limit:
            overflow = count - item_limit
            self.truncated = True
            self.bounds = limits.bounds
            if structural:
                self.dropped_structure = limits.increment(
                    self.dropped_structure, overflow
                )
            else:
                self.dropped_photo = limits.increment(self.dropped_photo, overflow)
            self.dirty = True
        for entry in items:
            self._admit(structural, entry)

    def _admit(self, structural: bool, entry: HermesCollectionEntry | None) -> None:
        if entry is None:
            self.reject()
            return
        try:
            tile = (
                decode_slam_structure_tile(entry)
                if structural
                else decode_slam_tile(entry)
            )
        except DecodeError, KeyError, TypeError, ValueError:
            self.reject()
            return
        if self.mission_token not in (None, tile.mission_token):
            if structural and self.entries:
                # A delayed structural page from an older/newer mission must
                # never erase a usable photographic scene during legacy-cache
                # repair. Keep the photo mission and discard only the
                # mismatched supporting page; a later matching page can still
                # complete the pair.
                self.dirty = True
                return
            self.entries.clear()
            self.structure_entries.clear()
            self.digests = PageDigests()
            self.raw_bytes = 0
            self.mission_ids.clear()
            self.truncated = False
            self.bounds = self.limits.bounds
            self.baseline = None
            self.dropped_photo = 0
            self.dropped_structure = 0
            self.invalid = 0
            self.dirty = True
        if tile.mission_id is not None:
            self.mission_ids.add(tile.mission_id)
        self.mission_token = tile.mission_token
        target = self.structure_entries if structural else self.entries
        key = tile_key(tile)
        previous = target.get(key)
        self.dirty |= previous is not None
        self.raw_bytes += entry_bytes(entry) - entry_bytes(previous)
        target[key] = entry
        self.digests.layer(structural)[key] = page_digest(tile)
        eviction = enforce_collection_bounds(
            self.entries,
            self.structure_entries,
            self.digests,
            raw_bytes=self.raw_bytes,
            max_tiles=self.limits.max_tiles,
            max_bytes=self.limits.max_bytes,
        )
        if eviction is not None:
            evicted_photo, evicted_structure, self.raw_bytes = eviction
            # Evicted under the current bounds: not recoverable by replay.
            self.truncated = True
            self.bounds = self.limits.bounds
            self.dropped_photo = self.limits.increment(
                self.dropped_photo, evicted_photo
            )
            self.dropped_structure = self.limits.increment(
                self.dropped_structure, evicted_structure
            )
            self.dirty = True

    def loaded(self) -> LoadedSnapshot:
        """Return the admitted pages and their provenance."""
        if self.stored_mission is None and self.mission_token is not None:
            self.dirty = True
        mission_ids = self.mission_ids
        return LoadedSnapshot(
            self.mission_token,
            next(iter(mission_ids), None) if len(mission_ids) == 1 else None,
            self.entries,
            self.structure_entries,
            self.truncated,
            self.dropped_photo,
            self.dropped_structure,
            self.invalid,
            self.dirty,
            self.bounds,
            raw_bytes=self.raw_bytes,
            baseline=self.baseline,
            digests=self.digests,
        )


def _stored_baseline(value: object, max_tiles: int) -> RecoveryBaseline | None:
    """Return the persisted recovery baseline, or ``None`` when malformed."""
    if not isinstance(value, Mapping):
        return None
    layers: list[frozenset[str]] = []
    for name in ("tiles", "structure_tiles"):
        items = value.get(name)
        if (
            not isinstance(items, Sequence)
            or isinstance(items, str | bytes)
            or not 0 < len(items) <= max_tiles
        ):
            return None
        keys: set[str] = set()
        for item in items:
            if not isinstance(item, str) or len(item) > 32:
                return None
            try:
                x, y = parse_tile_key(item)
            except ValueError:
                return None
            if item != f"{x}:{y}":
                return None
            keys.add(item)
        layers.append(frozenset(keys))
    return layers[0], layers[1]


def _stored_bounds(value: object) -> tuple[int, int] | None:
    """Return the (tiles, bytes) bounds a snapshot was written under."""
    if not isinstance(value, Mapping):
        return None
    tiles = value.get("tiles")
    stored_bytes = value.get("bytes")
    if any(
        not isinstance(item, int) or isinstance(item, bool) or item < 0
        for item in (tiles, stored_bytes)
    ):
        return None
    assert isinstance(tiles, int) and isinstance(stored_bytes, int)
    return tiles, stored_bytes


class Eviction(NamedTuple):
    photo_tiles: int
    structure_tiles: int
    remaining_bytes: int


def enforce_collection_bounds(
    entries: dict[str, HermesCollectionEntry],
    structure_entries: dict[str, HermesCollectionEntry],
    digests: PageDigests,
    *,
    raw_bytes: int,
    max_tiles: int,
    max_bytes: int,
) -> Eviction | None:
    """Evict pages and their digests together, updating byte usage on each drop."""
    if (
        len(entries) <= max_tiles
        and len(structure_entries) <= max_tiles
        and raw_bytes <= max_bytes
    ):
        return None
    dropped_photo = 0
    dropped_structure = 0

    def drop_layer(
        collection: dict[str, HermesCollectionEntry], *, structural: bool
    ) -> None:
        nonlocal dropped_photo, dropped_structure, raw_bytes
        counterpart = entries if structural else structure_entries
        key = _spatial_victim(collection)
        raw_bytes -= entry_bytes(collection.pop(key))
        digests.layer(structural).pop(key)
        if structural:
            dropped_structure += 1
        else:
            dropped_photo += 1
        if key in counterpart:
            raw_bytes -= entry_bytes(counterpart.pop(key))
            digests.layer(not structural).pop(key)
            if structural:
                dropped_photo += 1
            else:
                dropped_structure += 1

    while len(entries) > max_tiles:
        drop_layer(entries, structural=False)
    while len(structure_entries) > max_tiles:
        drop_layer(structure_entries, structural=True)
    while raw_bytes > max_bytes:
        photo_only = entries.keys() - structure_entries.keys()
        structure_only = structure_entries.keys() - entries.keys()
        if photo_only or structure_only:
            if photo_only and (
                not structure_only or len(photo_only) >= len(structure_only)
            ):
                drop_layer(entries, structural=False)
            else:
                drop_layer(structure_entries, structural=True)
            continue
        if entries:
            drop_layer(entries, structural=False)
    return Eviction(dropped_photo, dropped_structure, raw_bytes)


def increment_count(value: int, amount: int = 1, *, maximum: int) -> int:
    return min(maximum, value + max(0, amount))


def entry_bytes(entry: HermesCollectionEntry | None) -> int:
    return 0 if entry is None else len(entry.key) + len(entry.value)


def _spatial_victim(
    collection: Mapping[str, HermesCollectionEntry],
) -> str:
    """Choose a redundant page while retaining broad, deterministic coverage."""
    available = sorted(collection)
    if len(available) == 1:
        return available[0]
    coordinates = {key: parse_tile_key(key) for key in available}
    min_x = min(point[0] for point in coordinates.values())
    max_x = max(point[0] for point in coordinates.values())
    min_y = min(point[1] for point in coordinates.values())
    max_y = max(point[1] for point in coordinates.values())
    extrema = {
        key
        for key, (x, y) in coordinates.items()
        if x in (min_x, max_x) or y in (min_y, max_y)
    }
    removable = [key for key in available if key not in extrema] or available
    buckets: dict[tuple[int, int], list[str]] = defaultdict(list)
    for key in removable:
        x, y = coordinates[key]
        bucket_x = _bucket(x, min_x, max_x)
        bucket_y = _bucket(y, min_y, max_y)
        buckets[(bucket_x, bucket_y)].append(key)
    bucket_center = (SPATIAL_BUCKETS_PER_AXIS - 1) / 2
    fullest = min(
        buckets,
        key=lambda item: (
            -len(buckets[item]),
            (item[0] - bucket_center) ** 2 + (item[1] - bucket_center) ** 2,
            item,
        ),
    )
    bucket_keys = buckets[fullest]
    center_x = (min_x + max_x) / 2
    center_y = (min_y + max_y) / 2
    return min(
        bucket_keys,
        key=lambda key: (
            (coordinates[key][0] - center_x) ** 2
            + (coordinates[key][1] - center_y) ** 2,
            key,
        ),
    )


def _bucket(value: int, minimum: int, maximum: int) -> int:
    if minimum == maximum:
        return 0
    return min(
        SPATIAL_BUCKETS_PER_AXIS - 1,
        (value - minimum) * SPATIAL_BUCKETS_PER_AXIS // (maximum - minimum + 1),
    )


def _bounded_count(value: object, maximum: int) -> int:
    if not isinstance(value, int) or isinstance(value, bool):
        return 0
    return min(maximum, max(0, value))


def _stored_mission_token(value: object) -> str | None:
    if not isinstance(value, str) or len(value) != 64:
        return None
    try:
        bytes.fromhex(value)
    except ValueError:
        return None
    return value


def tile_key(tile: SlamTile | SlamStructureTile) -> str:
    return f"{tile.page_x}:{tile.page_y}"


def parse_tile_key(key: str) -> tuple[int, int]:
    x, y = key.split(":", 1)
    return int(x), int(y)


@dataclass(slots=True)
class LegacyRecovery:
    """Evidence a live replay must produce before a restored latch clears.

    Legacy spatial eviction removed interior pages only, retaining the
    bounding-box edge. The missing pages are
    therefore inside that box, and a replayed page inside the box that the
    old cache lacked is one of them (or a later refinement of that gap).
    """

    pending: tuple[set[str], set[str]]
    retained: tuple[frozenset[str], frozenset[str]]
    boxes: tuple[tuple[int, int, int, int], tuple[int, int, int, int]]
    gap_filled: list[bool]

    @classmethod
    def from_baseline(cls, layers: RecoveryBaseline) -> LegacyRecovery:
        """Start, or after a restart resume, recovery from the retained set.

        The baseline is persisted while recovery is armed: a snapshot saved
        after gap pages arrived but before the map settled must not promote
        those pages into the retained set, or no later replay could ever
        demonstrate that it reaches into the old gaps.
        """
        return cls(
            pending=(set(layers[0]), set(layers[1])),
            retained=layers,
            boxes=(_bounding_box(layers[0]), _bounding_box(layers[1])),
            gap_filled=[False, False],
        )

    def observe(self, key: str, *, structural: bool) -> bool:
        """Return true only for the page that completes the replay evidence."""
        if self.satisfied:
            return False
        layer = int(structural)
        self.pending[layer].discard(key)
        if key not in self.retained[layer] and _inside(
            parse_tile_key(key), self.boxes[layer]
        ):
            self.gap_filled[layer] = True
        return self.satisfied

    @property
    def satisfied(self) -> bool:
        """Return whether both layers replayed past the retained subset."""
        return not (self.pending[0] or self.pending[1]) and all(self.gap_filled)


def _bounding_box(keys: frozenset[str]) -> tuple[int, int, int, int]:
    """Return (min_x, max_x, min_y, max_y) of a non-empty page set."""
    points = [parse_tile_key(key) for key in keys]
    xs = [x for x, _ in points]
    ys = [y for _, y in points]
    return min(xs), max(xs), min(ys), max(ys)


def _inside(point: tuple[int, int], box: tuple[int, int, int, int]) -> bool:
    return box[0] <= point[0] <= box[1] and box[2] <= point[1] <= box[3]
