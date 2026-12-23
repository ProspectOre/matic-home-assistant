"""Private Home Assistant storage for local photorealistic SLAM tiles."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from contextlib import suppress
from datetime import datetime
from time import monotonic

from google.protobuf.message import DecodeError
from homeassistant.core import CALLBACK_TYPE, HassJob, HomeAssistant, callback
from homeassistant.helpers.event import async_call_later

from .client import (
    MAX_SLAM_TILES,
    MAX_TILE_ENTRY_BYTES,
    FloorPlan,
    HermesCollectionEntry,
    MaticHermesClient,
    SlamStructureTile,
    SlamTile,
    decode_slam_structure_tile,
    decode_slam_tile,
)
from .map_schema import MapBootstrapState, MapStreamState
from .slam_decoded_map import (
    DecodedMap,
    PageDigests,
    SharedDecode,
    SlamMapIdentity,
    decode_photo_page,
    decode_structure_page,
)
from .slam_map_candidates import MissionCandidate, MissionCandidates
from .slam_map_health import (
    SlamMapHealth,
    combined_stream_state,
    layer_overlap,
)
from .slam_page_store import Page, SlamPageStore
from .slam_snapshot import (
    LegacyRecovery,
    SnapshotLimits,
    SnapshotMetadata,
    enforce_collection_bounds,
    entry_bytes,
    increment_count,
    tile_key,
)

MAX_TILES = MAX_SLAM_TILES
# Raw key/value bytes shared by both layers, not a per-layer allowance.
# Base64 adds roughly one third on disk. Candidates use the same ceiling;
# at most two candidates plus the active floor can be retained concurrently.
MAX_STORED_BYTES = 64 * 1024 * 1024
SAVE_DELAY_SECONDS = 1
MAP_SETTLE_SECONDS = 3
# A valid mapped floor can be physically small. Completeness comes from both
# independent live layers agreeing on mission and spatial topology, followed by
# a bounded settle period; floor area is not a correctness signal.
MIN_COMPLETE_TILES = 1
MIN_LAYER_OVERLAP = 0.95
MAX_HEALTH_COUNTER = 2**31 - 1
MAX_LOAD_ITEMS_PER_LAYER = MAX_TILES * 2
MAX_CANDIDATE_MISSIONS = 2
# Either subscription can replay a whole supported floor before its counterpart
# or the selected-floor watcher catches up. Keep that floor within the same
# bounds as an active map; the candidate count remains separately bounded.
MAX_CANDIDATE_TILES_PER_LAYER = MAX_TILES
# All pending candidates share one floor's raw-byte allowance. A newer
# observed mission is authoritative, so an older candidate yields pages first.
# Together with the active map this bounds resident raw page bytes to twice
# ``MAX_STORED_BYTES`` regardless of how many candidates are pending.
MAX_CANDIDATE_BYTES = MAX_STORED_BYTES
MAP_SNAPSHOT_MAX_PAGES = MAX_TILES * (MAX_CANDIDATE_MISSIONS + 1)
MAP_SNAPSHOT_MAX_BYTES = MAX_STORED_BYTES * (MAX_CANDIDATE_MISSIONS + 1)
MAP_SNAPSHOT_TIMEOUT = 30.0
MAP_SNAPSHOT_FIRST_TIMEOUT = 3.0
MAP_SNAPSHOT_IDLE_TIMEOUT = 0.25
MAX_RETIRED_MISSIONS = 8
# A candidate needs pages from both subscriptions. After time for a failed one
# to resubscribe, classify a one-sided candidate so it cannot block the map.
CANDIDATE_CLASSIFICATION_SECONDS = 15
CANDIDATE_REFRESH_RETRY_SECONDS = 5


class SlamMapStore:
    """Accumulate current robot SLAM tiles without exposing them to Recorder."""

    def __init__(self, hass: HomeAssistant, entry_id: str) -> None:
        self._hass = hass
        self._pages = SlamPageStore(hass, entry_id, self._saved_pages)
        self._mission_token: str | None = None
        self._mission_id: int | None = None
        self._expected_mission_id: int | None = None
        self._selection_generation = 0
        self._candidate_epoch = 0
        self._entries: dict[str, HermesCollectionEntry] = {}
        self._structure_entries: dict[str, HermesCollectionEntry] = {}
        self._active_raw_bytes = 0
        self._digests = PageDigests()
        self._decode = SharedDecode()
        self._revision = 0
        self._last_change = 0.0
        self._last_topology_change = 0.0
        self._map_complete = False
        # A restored private cache is useful as a bounded local checkpoint, but
        # it is not proof that it describes the robot's location *after this
        # integration session starts*.  Both live map collections must confirm
        # the active mission before anything treats the cached scene as live.
        self._live_photo_seen = False
        self._live_structure_seen = False
        self._truncated = False
        self._dropped_photo_tiles = 0
        self._dropped_structure_tiles = 0
        self._invalid_tiles = 0
        # Pages a restored truncated cache still holds that the live replay has
        # not re-delivered yet, per layer. ``None`` means the latch cannot be
        # recovered in this session; see ``_recover_legacy_truncation``.
        self._legacy_recovery: LegacyRecovery | None = None
        self._truncation_bounds = _current_bounds()
        self._stream_states: dict[str, MapStreamState] = {
            "map_compressed_rgb": "idle",
            "map_integrated": "idle",
        }
        self._stream_failures = 0
        self._bootstrap_state: MapBootstrapState = "not_started"
        self._bootstrap_photo_seen = False
        self._bootstrap_structure_seen = False
        self._unreadable_layer = False
        self._bootstrap_failures = 0
        self._listeners: set[Callable[[], None]] = set()
        self._missions = MissionCandidates(MAX_RETIRED_MISSIONS)
        self._candidate_expiry_cancel: CALLBACK_TYPE | None = None
        self._candidate_refresh_retry_cancel: CALLBACK_TYPE | None = None
        self._candidate_refresh_task: asyncio.Task[None] | None = None
        self._collection_client: MaticHermesClient | None = None
        self._closed = False

    async def async_load(self) -> None:
        """Load and validate the robot-local tile cache."""
        self._cancel_candidate_expiry()
        self._cancel_candidate_refresh_retry()
        loaded = await self._pages.async_load(_snapshot_limits())
        self._mission_token = loaded.mission_token
        self._mission_id = loaded.mission_id
        self._entries = loaded.entries
        self._structure_entries = loaded.structure_entries
        self._active_raw_bytes = loaded.raw_bytes
        self._digests = loaded.digests
        self._decode = SharedDecode()
        self._truncated = loaded.truncated
        self._dropped_photo_tiles = loaded.dropped_photo_tiles
        self._dropped_structure_tiles = loaded.dropped_structure_tiles
        self._invalid_tiles = loaded.invalid_tiles
        self._truncation_bounds = loaded.bounds
        # An older cache may have been truncated by bounds this build no longer
        # applies. Its surviving pages identify how much of the live replay
        # must be re-observed before the latch may clear; a cache that kept no
        # page in either layer offers no such evidence and stays latched, as
        # does one truncated under the current bounds. The original bounds
        # are persisted until the latch clears, so a restart mid-replay keeps
        # the latch recoverable.
        self._legacy_recovery = (
            LegacyRecovery.from_baseline(
                loaded.baseline
                or (frozenset(self._entries), frozenset(self._structure_entries))
            )
            if loaded.can_recover_under(_current_bounds())
            and self._entries
            and self._structure_entries
            else None
        )
        self._missions.clear()
        self._closed = False
        self._revision = len(self._entries) + len(self._structure_entries)
        self._last_change = 0.0
        self._last_topology_change = 0.0
        self._map_complete = not self._truncated and self._has_balanced_layers()
        self._live_photo_seen = False
        self._live_structure_seen = False
        self._bootstrap_state = "not_started"
        self._bootstrap_photo_seen = False
        self._bootstrap_structure_seen = False
        self._unreadable_layer = False
        self._bootstrap_failures = 0
        self._notify_listeners()

    async def async_add(self, entry: HermesCollectionEntry) -> SlamTile:
        """Validate, cache, and privately persist one current tile."""
        tile, digest = await self._hass.async_add_executor_job(decode_photo_page, entry)
        self._async_cache_entry(entry, tile, digest, structural=False)
        return tile

    async def async_add_structure(
        self, entry: HermesCollectionEntry
    ) -> SlamStructureTile:
        """Validate, cache, and privately persist one structural map page."""
        tile, digest = await self._hass.async_add_executor_job(
            decode_structure_page, entry
        )
        self._async_cache_entry(entry, tile, digest, structural=True)
        return tile

    def _async_cache_entry(
        self,
        entry: HermesCollectionEntry,
        tile: SlamTile | SlamStructureTile,
        digest: bytes,
        *,
        structural: bool,
    ) -> None:
        """Cache an active page or stage a cross-layer mission candidate."""
        if self._closed:
            return
        self._expire_incomplete_candidates()
        mission_token = tile.mission_token
        if (
            self._expected_mission_id is not None
            and tile.mission_id != self._expected_mission_id
        ):
            # Keep cross-stream pages, but only selection may promote them.
            self._stage_candidate(
                entry,
                tile,
                digest,
                structural=structural,
                allow_retired=True,
                blocks_active=(
                    self._mission_id is not None
                    and self._mission_id == self._expected_mission_id
                ),
            )
            return
        if self._mission_token is None:
            # Establishing the explicitly selected mission makes any pages
            # staged before that first live identity stale. Only candidates
            # observed after an active mission exists can represent the
            # map-before-selection transition race handled above.
            for candidate_token in self._missions.pending:
                self._missions.retired.append(candidate_token)
            self._missions.pending.clear()
            self._cancel_candidate_expiry()
            self._mission_token = mission_token
            self._mission_id = tile.mission_id
        if mission_token != self._mission_token:
            self._stage_candidate(entry, tile, digest, structural=structural)
            return
        if (
            self._mission_id is not None
            and tile.mission_id is not None
            and tile.mission_id != self._mission_id
        ):
            raise DecodeError("SLAM mission identity changed without a new token")
        identity_changed = self._mission_id is None and tile.mission_id is not None
        if identity_changed:
            self._mission_id = tile.mission_id
        target = self._structure_entries if structural else self._entries
        key = tile_key(tile)
        if self._legacy_recovery is not None:
            # Live delivery of a page the truncated cache retained is evidence
            # that this session's replay reaches at least that far; a page
            # inside the retained area that it lacked fills an eviction gap.
            self._legacy_recovery.observe(key, structural=structural)
        previous = target.get(key)
        digests = self._digests.layer(structural)
        changed = previous is None or digests[key] != digest
        self._active_raw_bytes += entry_bytes(entry) - entry_bytes(previous)
        target[key] = entry
        digests[key] = digest
        # Delayed active pages cannot resolve a possible floor switch.
        if self._missions.blocks_active:
            self._invalidate_live_session()
            live_session_confirmed = False
        else:
            live_session_confirmed = self._observe_live_layer(structural=structural)
        if live_session_confirmed:
            self._cancel_candidate_refresh_retry()
        if not changed and not identity_changed and not live_session_confirmed:
            if self._enforce_bounds():
                self._content_changed()
            return
        self._content_changed(
            topology_changed=(
                previous is None or identity_changed or live_session_confirmed
            )
        )

    def _stage_candidate(
        self,
        entry: HermesCollectionEntry,
        tile: SlamTile | SlamStructureTile,
        digest: bytes,
        *,
        structural: bool,
        allow_retired: bool = False,
        blocks_active: bool = True,
    ) -> None:
        """Wait for both independent map layers before changing missions."""
        candidate = self._missions.add_page(
            entry,
            tile,
            digest,
            structural=structural,
            allow_retired=allow_retired,
            blocks_active=blocks_active,
            now=monotonic(),
            max_missions=MAX_CANDIDATE_MISSIONS,
        )
        if candidate is None:
            return
        self._candidate_epoch += 1
        if allow_retired and blocks_active and self._collection_client is not None:
            self._missions.selection_pending = True
        self._invalidate_live_session()
        if self._missions.selection_pending:
            if self._candidate_refresh_retry_cancel is None:
                self._schedule_candidate_refresh()
        elif candidate.blocks_active:
            self._cancel_candidate_refresh_retry()
        else:
            self._schedule_candidate_refresh()
        self._missions.enforce_bounds(
            candidate,
            max_tiles=MAX_CANDIDATE_TILES_PER_LAYER,
            max_bytes=MAX_CANDIDATE_BYTES,
            max_counter=MAX_HEALTH_COUNTER,
        )
        # A newer observed mission is authoritative until it is classified.
        # Do not promote an older candidate merely because its delayed layer
        # happened to arrive first.
        if self._missions.can_promote(candidate, self._expected_mission_id):
            self._promote_candidate(tile.mission_token, candidate)
        self._schedule_candidate_expiry()

    def _expire_incomplete_candidates(self) -> None:
        """Relax silent missions, keeping their pages for a late second layer."""
        relaxed = self._missions.relax_before(
            monotonic() - CANDIDATE_CLASSIFICATION_SECONDS
        )
        if relaxed:
            self._promote_latest_complete_candidate()
        self._schedule_candidate_expiry()
        # A page arrival can cross the deadline before the timer runs.
        if relaxed and not self._missions.blocks_active:
            self._schedule_candidate_refresh()

    def _promote_latest_complete_candidate(self) -> None:
        if best := self._missions.latest_complete(self._expected_mission_id):
            self._promote_candidate(*best)

    def _schedule_candidate_expiry(self) -> None:
        """Schedule classification even while both map streams stay quiet."""
        self._cancel_candidate_expiry()
        if self._closed:
            return
        deadlines = [
            candidate.first_seen_at + CANDIDATE_CLASSIFICATION_SECONDS
            for candidate in self._missions.pending.values()
            if candidate.blocks_active
        ]
        if not deadlines:
            return
        delay = max(0.0, min(deadlines) - monotonic())
        self._candidate_expiry_cancel = async_call_later(
            self._hass,
            delay,
            HassJob(
                self._async_handle_candidate_expiry,
                "matic_robot_map_candidate_expiry",
                cancel_on_shutdown=True,
            ),
        )

    def _cancel_candidate_expiry(self) -> None:
        """Cancel the pending candidate-classification callback, if any."""
        if self._candidate_expiry_cancel is not None:
            self._candidate_expiry_cancel()
            self._candidate_expiry_cancel = None

    @callback
    def _async_handle_candidate_expiry(self, _now: datetime) -> None:
        """Classify a silent candidate and take fresh bounded map snapshots."""
        self._candidate_expiry_cancel = None
        if self._closed:
            return
        self._expire_incomplete_candidates()

    def _schedule_candidate_refresh(self) -> None:
        """Coalesce independent proof reads for the current candidate window."""
        client = self._collection_client
        task = self._candidate_refresh_task
        if self._closed or client is None or (task is not None and not task.done()):
            return
        self._candidate_refresh_task = self._hass.async_create_task(
            self._async_refresh_after_candidate_expiry(client),
            "matic_robot_map_candidate_refresh",
        )

    def _needs_candidate_refresh(self) -> bool:
        """Return whether expired candidates still need fresh active-map proof."""
        return bool(
            not self._closed
            and self._missions.pending
            and (self._missions.selection_pending or not self._missions.blocks_active)
            and not self.live_session_verified
        )

    def _schedule_candidate_refresh_retry(self) -> None:
        """Retry bounded map revalidation after a transient snapshot failure."""
        self._cancel_candidate_refresh_retry()
        if not self._needs_candidate_refresh():
            return
        self._candidate_refresh_retry_cancel = async_call_later(
            self._hass,
            CANDIDATE_REFRESH_RETRY_SECONDS,
            HassJob(
                self._async_handle_candidate_refresh_retry,
                "matic_robot_map_candidate_refresh_retry",
                cancel_on_shutdown=True,
            ),
        )

    def _cancel_candidate_refresh_retry(self) -> None:
        """Cancel the pending candidate-refresh retry, if any."""
        if self._candidate_refresh_retry_cancel is not None:
            self._candidate_refresh_retry_cancel()
            self._candidate_refresh_retry_cancel = None

    @callback
    def _async_handle_candidate_refresh_retry(self, _now: datetime) -> None:
        """Retry only while no live proof or newer candidate has arrived."""
        self._candidate_refresh_retry_cancel = None
        if self._needs_candidate_refresh():
            self._schedule_candidate_refresh()

    async def _async_refresh_after_candidate_expiry(
        self, client: MaticHermesClient
    ) -> None:
        """Read one page from each map collection without trusting cache state."""
        generation = self._selection_generation
        if self._missions.selection_pending:
            # Coalesce a burst of saved pages from the two subscriptions.
            await asyncio.sleep(MAP_SNAPSHOT_IDLE_TIMEOUT)
            epoch = self._candidate_epoch
            identity = self.mission_identity
            confirmed = await self._missions.async_confirm_inactive(
                client, identity, self._async_read_map_layer
            )
            if (
                confirmed
                and not self._closed
                and self._collection_client is client
                and generation == self._selection_generation
                and epoch == self._candidate_epoch
                and identity == self.mission_identity
                and self._missions.selection_pending
            ):
                self._missions.selection_pending = False
                self._missions.relax_before(monotonic())
                self._cancel_candidate_expiry()
                self._live_photo_seen = self._live_structure_seen = True
                self._content_changed()
            self._schedule_candidate_refresh_retry()
            return
        try:
            photo_entries, structure_entries = await asyncio.gather(
                self._async_read_map_layer(client, "map_compressed_rgb", False),
                self._async_read_map_layer(client, "map_integrated", True),
            )
        except asyncio.CancelledError:
            raise
        except Exception:
            self._schedule_candidate_refresh_retry()
            return
        if self._closed:
            return
        if generation != self._selection_generation or self._missions.selection_pending:
            self._schedule_candidate_refresh_retry()
            return
        if not self._needs_candidate_refresh():
            return
        try:
            for entry in photo_entries:
                await self.async_add(entry)
            for entry in structure_entries:
                await self.async_add_structure(entry)
        except DecodeError:
            self._record_invalid()
            self._notify_listeners()
            self._schedule_candidate_refresh_retry()
            return
        if self._needs_candidate_refresh():
            self._schedule_candidate_refresh_retry()
        else:
            self._cancel_candidate_refresh_retry()

    async def _async_cancel_candidate_refresh(self) -> None:
        """Stop an in-flight bounded map refresh during entry teardown."""
        task = self._candidate_refresh_task
        self._candidate_refresh_task = None
        if task is None or task.done():
            return
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task

    def _promote_candidate(
        self, mission_token: str, candidate: MissionCandidate
    ) -> None:
        """Atomically replace the active mission after cross-layer evidence."""
        self._cancel_candidate_refresh_retry()
        self._missions.promote(mission_token, candidate, self._mission_token)
        self._mission_token = mission_token
        self._mission_id = candidate.mission_id
        self._entries = candidate.entries
        self._structure_entries = candidate.structure_entries
        self._digests = candidate.digests
        self._active_raw_bytes = candidate.raw_bytes
        self._truncated = candidate.truncated
        self._dropped_photo_tiles = candidate.dropped_photo_tiles
        self._dropped_structure_tiles = candidate.dropped_structure_tiles
        self._invalid_tiles = 0
        self._legacy_recovery = None
        self._truncation_bounds = _current_bounds()
        # Promotion itself requires live photographic and structural evidence.
        self._live_photo_seen = True
        self._live_structure_seen = True
        self._unreadable_layer = False
        self._content_changed()

    def _content_changed(self, *, topology_changed: bool = True) -> None:
        """Apply bounds and publish one content revision."""
        self._enforce_bounds()
        self._revision += 1
        self._last_change = monotonic()
        if topology_changed:
            self._last_topology_change = self._last_change
            self._map_complete = False
        self._schedule_save()
        self._notify_listeners()

    def _observe_live_layer(self, *, structural: bool) -> bool:
        """Record one fresh collection layer and report first live proof."""
        was_confirmed = self._live_photo_seen and self._live_structure_seen
        if structural:
            self._live_structure_seen = True
        else:
            self._live_photo_seen = True
        confirmed = self._live_photo_seen and self._live_structure_seen
        self._unreadable_layer &= not confirmed
        return confirmed and not was_confirmed

    def _invalidate_live_session(self) -> None:
        """Fail closed while a newly observed map mission is classified."""
        if not (self._live_photo_seen or self._live_structure_seen):
            return
        self._live_photo_seen = False
        self._live_structure_seen = False
        self._content_changed()

    async def async_collect(self, client: MaticHermesClient) -> None:
        """Continuously collect photographic and structural map pages."""
        self._collection_client = client
        try:
            await asyncio.gather(
                self._async_collect_collection(client, "map_compressed_rgb", False),
                self._async_collect_collection(client, "map_integrated", True),
            )
        finally:
            if self._collection_client is client:
                self._collection_client = None

    async def _async_read_map_layer(
        self,
        client: MaticHermesClient,
        name: str,
        structural: bool,
        token: str | None = None,
        *,
        tracked: bool = False,
    ) -> tuple[HermesCollectionEntry, ...]:
        """Find fresh selected-floor proof past retained pages from other floors."""
        mission_id = self._expected_mission_id
        if mission_id is None:
            read = (
                client.async_get_tracked_collection_entries
                if tracked
                else client.async_get_collection_entries
            )
            return await read(name, limit=1)
        iterator = client.async_subscribe_collection_entries(name)
        generation = self._selection_generation
        total_bytes = 0
        deadline = monotonic() + MAP_SNAPSHOT_TIMEOUT
        readable: bool | None = None
        try:
            for index in range(MAP_SNAPSHOT_MAX_PAGES):
                remaining = deadline - monotonic()
                if remaining <= 0:
                    break
                timeout = min(
                    MAP_SNAPSHOT_IDLE_TIMEOUT if index else MAP_SNAPSHOT_FIRST_TIMEOUT,
                    remaining,
                )
                try:
                    async with asyncio.timeout(timeout):
                        entry = await anext(iterator)
                except StopAsyncIteration, TimeoutError:
                    break
                if self._closed or generation != self._selection_generation:
                    break
                total_bytes += len(entry.key) + len(entry.value)
                if total_bytes > MAP_SNAPSHOT_MAX_BYTES:
                    break
                decode: Callable[
                    [HermesCollectionEntry], SlamTile | SlamStructureTile
                ] = decode_slam_structure_tile if structural else decode_slam_tile
                try:
                    tile = await self._hass.async_add_executor_job(decode, entry)
                except DecodeError:
                    readable = readable or False
                    self._record_invalid()
                    self._notify_listeners()
                    continue
                readable = True
                if tile.mission_id == mission_id and (
                    token is None or tile.mission_token == token
                ):
                    return (entry,)
        finally:
            await iterator.aclose()
        self._unreadable_layer |= tracked and readable is False
        return ()

    async def async_prime(self, client: MaticHermesClient) -> None:
        """Seed both layers when subscriptions omit the retained first page."""
        if self._closed:
            return
        self._bootstrap_state = "running"
        self._bootstrap_photo_seen = False
        self._bootstrap_structure_seen = False
        self._unreadable_layer = False
        self._bootstrap_failures = 0
        self._notify_listeners()
        generation = self._selection_generation
        try:
            results = await asyncio.gather(
                self._async_read_map_layer(
                    client, "map_compressed_rgb", False, tracked=True
                ),
                self._async_read_map_layer(
                    client, "map_integrated", True, tracked=True
                ),
                return_exceptions=True,
            )
        except asyncio.CancelledError:
            self._bootstrap_state = "not_started"
            self._notify_listeners()
            raise
        if self._closed:
            return
        if generation != self._selection_generation:
            self._bootstrap_state = "not_started"
            self._notify_listeners()
            return
        for result, structural in zip(results, (False, True), strict=True):
            if isinstance(result, asyncio.CancelledError):
                self._bootstrap_state = "not_started"
                self._notify_listeners()
                raise result
            if isinstance(result, BaseException):
                self._bootstrap_failures += 1
                continue
            layer_seen = False
            for entry in result:
                try:
                    if structural:
                        await self.async_add_structure(entry)
                    else:
                        await self.async_add(entry)
                    layer_seen = True
                except DecodeError:
                    self._record_invalid()
            self._unreadable_layer |= bool(result) and not layer_seen
            if structural:
                self._bootstrap_structure_seen = layer_seen
            else:
                self._bootstrap_photo_seen = layer_seen
        if self._bootstrap_failures == 0:
            self._bootstrap_state = "complete"
        elif self._bootstrap_failures == len(results):
            self._bootstrap_state = "failed"
        else:
            self._bootstrap_state = "partial"
        self._notify_listeners()

    async def _async_collect_collection(
        self, client: MaticHermesClient, name: str, structural: bool
    ) -> None:
        """Add the pages of one map collection for as long as the client runs."""

        async def add(entry: HermesCollectionEntry) -> None:
            await self._missions.async_expect(client, structural, self._verified_floor)
            try:
                if structural:
                    await self.async_add_structure(entry)
                else:
                    await self.async_add(entry)
            except DecodeError:
                self._record_invalid()
                self._notify_listeners()

        await client.async_watch(
            name, add, lambda status, _error: self._set_stream_state(name, status)
        )

    def async_add_listener(self, listener: Callable[[], None]) -> Callable[[], None]:
        """Subscribe to content and health changes; return an unsubscribe callback."""
        self._listeners.add(listener)

        def remove_listener() -> None:
            self._listeners.discard(listener)

        return remove_listener

    @callback
    def set_expected_mission_id(self, mission_id: int | None) -> None:
        """Bind live map ingestion to the robot-selected mapped floor."""
        if self._expected_mission_id == mission_id:
            return
        self._expected_mission_id = mission_id
        self._selection_generation += 1
        self._cancel_candidate_expiry()
        self._cancel_candidate_refresh_retry()
        self._missions.select(mission_id)
        self._invalidate_live_session()
        self._promote_latest_complete_candidate()
        self._schedule_candidate_expiry()

    async def async_decoded_map(self) -> DecodedMap:
        """Decode the active map once for every reader of the current revision."""
        return await self._decode.async_get(
            self._hass,
            self._revision,
            self.mission_identity,
            self._entries.values(),
            self._structure_entries.values(),
        )

    @property
    def tile_count(self) -> int:
        """Return the number of cached pages without exposing their content."""
        return len(self._entries)

    @property
    def topology_changed_at(self) -> float:
        """Monotonic time of the last change to the set of map pages."""
        return self._last_topology_change

    @property
    def revision(self) -> int:
        """Return a content revision suitable for render cache invalidation."""
        return self._revision

    @property
    def mission_identity(self) -> SlamMapIdentity | None:
        """Return the active private mission identity without its raw payload."""
        if self._mission_token is None:
            return None
        return SlamMapIdentity(self._mission_token, self._mission_id)

    def floor_plan_is_current(self, floor_plan: FloorPlan | None) -> bool:
        """Return whether the active SLAM map and floor plan are correlated."""
        identity = self.mission_identity
        return bool(
            self.live_session_verified
            and identity is not None
            and identity.matches_floor_plan(floor_plan)
        )

    @property
    def live_session_verified(self) -> bool:
        """Return whether both live map collections confirmed this session."""
        return self._live_photo_seen and self._live_structure_seen

    def _verified_floor(self) -> int | None:
        return self._expected_mission_id if self.live_session_verified else None

    @property
    def structure_tile_count(self) -> int:
        """Return the number of cached structural pages."""
        return len(self._structure_entries)

    @property
    def map_complete(self) -> bool:
        """Return whether both untruncated layers settled for the current mission."""
        if not self.live_session_verified:
            return False
        if self._truncated and not self._recover_legacy_truncation():
            return False
        if self._map_complete:
            return True
        if not self._has_balanced_layers():
            return False
        self._map_complete = self._settled()
        return self._map_complete

    def _settled(self) -> bool:
        return monotonic() - self._last_topology_change >= MAP_SETTLE_SECONDS

    def _recover_legacy_truncation(self) -> bool:
        """Clear the old truncation latch after both layers replay beyond their
        retained bounds, agree on coverage, and settle in this live session.
        The robot supplies no authoritative inventory of previously evicted pages.
        """
        recovery = self._legacy_recovery
        if (
            recovery is None
            or not recovery.satisfied
            or not self._has_balanced_layers()
            or not self._settled()
        ):
            return False
        self._legacy_recovery = None
        self._truncation_bounds = _current_bounds()
        self._truncated = False
        self._dropped_photo_tiles = 0
        self._dropped_structure_tiles = 0
        self._schedule_save()
        self._notify_listeners()
        return True

    @property
    def health(self) -> SlamMapHealth:
        """Return bounded operational health without exposing map content."""
        overlapping_tiles, coverage = layer_overlap(
            self._entries.keys(), self._structure_entries.keys()
        )
        return SlamMapHealth(
            complete=self.map_complete,
            truncated=self._truncated,
            photo_tiles=len(self._entries),
            structure_tiles=len(self._structure_entries),
            overlapping_tiles=overlapping_tiles,
            layer_overlap=coverage,
            dropped_photo_tiles=self._dropped_photo_tiles,
            dropped_structure_tiles=self._dropped_structure_tiles,
            invalid_tiles=self._invalid_tiles,
            stream_state=combined_stream_state(self._stream_states.values()),
            stream_failures=self._stream_failures,
            bootstrap_state=self._bootstrap_state,
            bootstrap_photo_seen=self._bootstrap_photo_seen,
            bootstrap_structure_seen=self._bootstrap_structure_seen,
            bootstrap_failures=self._bootstrap_failures,
            unreadable_layer=self._unreadable_layer,
        )

    def _has_balanced_layers(self) -> bool:
        """Return whether enough pages from both full-map layers are present."""
        photo_count = len(self._entries)
        structure_count = len(self._structure_entries)
        if min(photo_count, structure_count) < MIN_COMPLETE_TILES:
            return False
        _overlap, coverage = layer_overlap(
            self._entries.keys(), self._structure_entries.keys()
        )
        return coverage >= MIN_LAYER_OVERLAP

    async def async_remove(self) -> None:
        """Erase the private map cache when the robot entry is removed."""
        self._closed = True
        self._cancel_candidate_expiry()
        self._cancel_candidate_refresh_retry()
        await self._async_cancel_candidate_refresh()
        self._collection_client = None
        self._entries.clear()
        self._structure_entries.clear()
        self._active_raw_bytes = 0
        self._digests = PageDigests()
        self._missions.clear()
        self._live_photo_seen = False
        self._live_structure_seen = False
        self._mission_token = None
        self._mission_id = None
        self._revision += 1
        self._last_change = monotonic()
        self._last_topology_change = self._last_change
        self._map_complete = False
        self._truncated = False
        self._dropped_photo_tiles = 0
        self._dropped_structure_tiles = 0
        self._invalid_tiles = 0
        self._legacy_recovery = None
        self._truncation_bounds = _current_bounds()
        self._notify_listeners()
        await self._pages.async_remove()

    async def async_shutdown(self) -> None:
        """Close mutation and resolve pending private writes before unload."""
        if self._closed:
            return
        self._closed = True
        self._cancel_candidate_expiry()
        self._cancel_candidate_refresh_retry()
        await self._async_cancel_candidate_refresh()
        self._collection_client = None
        # A later config-entry removal cannot be resurrected: the page store
        # stops scheduling once flushed.
        await self._pages.async_flush()

    def _enforce_bounds(self) -> bool:
        eviction = enforce_collection_bounds(
            self._entries,
            self._structure_entries,
            self._digests,
            raw_bytes=self._active_raw_bytes,
            max_tiles=MAX_TILES,
            max_bytes=MAX_STORED_BYTES,
        )
        if eviction is None:
            return False
        dropped_photo, dropped_structure, self._active_raw_bytes = eviction
        # Pages evicted under the current bounds are genuinely missing;
        # no replay evidence can clear this latch within the session.
        self._truncated = True
        self._legacy_recovery = None
        self._truncation_bounds = _current_bounds()
        self._dropped_photo_tiles = increment_count(
            self._dropped_photo_tiles, dropped_photo, maximum=MAX_HEALTH_COUNTER
        )
        self._dropped_structure_tiles = increment_count(
            self._dropped_structure_tiles,
            dropped_structure,
            maximum=MAX_HEALTH_COUNTER,
        )
        return True

    def _record_invalid(self) -> None:
        self._invalid_tiles = increment_count(
            self._invalid_tiles, maximum=MAX_HEALTH_COUNTER
        )

    def _set_stream_state(self, name: str, state: MapStreamState) -> None:
        if self._stream_states.get(name) == state:
            return
        if state == "retrying":
            self._stream_failures = increment_count(
                self._stream_failures, maximum=MAX_HEALTH_COUNTER
            )
        self._stream_states[name] = state
        self._missions.follow_stream(name == "map_integrated", state)
        self._notify_listeners()

    def _notify_listeners(self) -> None:
        for listener in tuple(self._listeners):
            listener()

    def _schedule_save(self) -> None:
        """Save the changed pages once a burst of changes settles."""
        if self._closed:
            return
        self._pages.schedule_save(SAVE_DELAY_SECONDS)

    def _saved_pages(self) -> tuple[tuple[Page, ...], SnapshotMetadata]:
        """Return the pages and provenance a save writes, as they are now."""
        return (
            (
                *((False, entry) for entry in self._entries.values()),
                *((True, entry) for entry in self._structure_entries.values()),
            ),
            self._snapshot_health(),
        )

    def _snapshot_health(self) -> SnapshotMetadata:
        return SnapshotMetadata(
            self._mission_token,
            self._truncated,
            self._dropped_photo_tiles,
            self._dropped_structure_tiles,
            self._truncation_bounds,
            None if self._legacy_recovery is None else self._legacy_recovery.retained,
        )


def _current_bounds() -> tuple[int, int]:
    """Return the (tiles, bytes) bounds this build applies to the active map."""
    return MAX_TILES, MAX_STORED_BYTES


def _snapshot_limits() -> SnapshotLimits:
    """Capture current store admission limits for an off-loop decode."""
    return SnapshotLimits(
        max_tiles=MAX_TILES,
        max_bytes=MAX_STORED_BYTES,
        max_load_items_per_layer=MAX_LOAD_ITEMS_PER_LAYER,
        max_tile_entry_bytes=MAX_TILE_ENTRY_BYTES,
        max_health_counter=MAX_HEALTH_COUNTER,
    )
