"""Read the robot's floor classes: outlines for Matic Map, items for alerts.

The robot classifies its map as it cleans, so a read is kept for a few minutes
per map frame instead of being repeated for every map refresh. A fresh read is
not guaranteed to replay every retained page, so pages from earlier reads of
the same frame are kept and newer copies replace them. The frame is the map
session Matic Map draws in: a re-mapped floor partition starts over.

The map is also read once after each clean, for the cords, cloth and pet waste
the robot marked on the way.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, replace
from functools import partial
from http import HTTPStatus
from time import monotonic
from typing import TYPE_CHECKING

from aiohttp import web
from google.protobuf.message import DecodeError
from homeassistant.components.http.decorators import require_admin
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.http import KEY_HASS, HomeAssistantView

from .client import (
    MAX_SLAM_TILES,
    HermesCollectionEntry,
    MapZone,
    MaticError,
    SlamSemanticTile,
    decode_slam_semantic_tile,
    mission_token,
)
from .const import DOMAIN
from .floor_hazards import HazardCluster, find_hazards
from .floor_types import (
    FloorTypeLayer,
    floor_type_layer,
)
from .http import (
    FLOOR_LAYERS_API_URL,
    PRIVATE_NO_STORE_HEADERS,
    runtime_for_entry,
)
from .map_schema import FloorLayers
from .slam_view_data import map_session_key

if TYPE_CHECKING:
    from . import MaticConfigEntry, MaticRuntimeData

FLOOR_LAYERS_CACHE_SECONDS = 600.0
# A read that found no page for this floor is retried sooner.
FLOOR_LAYERS_EMPTY_RETRY_SECONDS = 30.0
# The robot can pause between groups of pages during startup. The generic
# 250 ms collection timeout can return a small but nonempty part of a floor.
FLOOR_PAGE_IDLE_SECONDS = 2.0
FLOOR_LAYERS_READ_SECONDS = 45.0
FLOOR_LAYERS_RETRY_SECONDS = 30.0
# How often a read after a clean is tried before the next clean.
FLOOR_LAYERS_CLEAN_READS = 3


type _Pages = dict[tuple[int, int], SlamSemanticTile]


@dataclass(frozen=True, slots=True)
class _CachedLayers:
    map_key: str
    expires_at: float
    layer: FloorTypeLayer
    pages: _Pages
    overrides: _Pages
    # The carpet and hard-floor zones when the read began. An edit of them
    # changes override pages, so a read from before one doesn't count.
    # In no order, since the robot may list the same zones in another.
    floor_zones: frozenset[MapZone] = frozenset()
    hazards: tuple[HazardCluster, ...] = ()

    @property
    def missing_base_pages(self) -> bool:
        """An override page, even an all-zero one, is not a base observation."""
        return not self.overrides.keys() <= self.pages.keys()


@dataclass(slots=True)
class _RefreshState:
    map_key: str | None = None
    task: asyncio.Task[_CachedLayers | None] | None = None
    retry_after: float = 0.0
    warm_attempted: bool = False
    # Reads still to try for what the last clean added to the map.
    reads_due: int = 0
    # The robot was out at some point since the read under way began.
    overlapped: bool = False


class MaticFloorLayersView(HomeAssistantView):
    """Return the current floor's carpet and vent outlines in map metres."""

    url = FLOOR_LAYERS_API_URL
    name = "api:matic_robot:floor_layers"

    def __init__(self) -> None:
        self._cache: dict[str, _CachedLayers] = {}
        self._refreshes: dict[str, _RefreshState] = {}

    def clear_entry(self, entry_id: str) -> None:
        """Forget map material retained for one robot."""
        self._cache.pop(entry_id, None)
        refresh = self._refreshes.pop(entry_id, None)
        if refresh is not None and refresh.task is not None:
            refresh.task.cancel()

    def async_track_entry(self, hass: HomeAssistant, entry: MaticConfigEntry) -> None:
        """Read the selected floor when it is first idle, and after each clean."""
        entry_id = entry.entry_id

        def changed() -> None:
            self._async_selected_map_changed(hass, entry)

        runtime = entry.runtime_data
        entry.async_on_unload(runtime.slam_map.async_add_listener(changed))
        entry.async_on_unload(runtime.session.floor.subscribe(changed))
        entry.async_on_unload(runtime.session.state.subscribe(changed))
        entry.async_on_unload(entry.async_on_state_change(changed))
        entry.async_on_unload(partial(self.clear_entry, entry_id))
        changed()

    def _async_selected_map_changed(
        self,
        hass: HomeAssistant,
        entry: MaticConfigEntry,
        *,
        schedule_warm: bool = True,
    ) -> None:
        entry_id = entry.entry_id
        runtime = entry.runtime_data
        floor_plan = runtime.session.floor.value
        usable = floor_plan is not None and runtime.slam_map.floor_plan_is_current(
            floor_plan
        )
        refresh = self._refreshes.setdefault(entry_id, _RefreshState())
        map_key = map_session_key(runtime) if usable else None
        if map_key is not None and refresh.map_key != map_key:
            task = refresh.task
            refresh.map_key = map_key
            refresh.task = None
            refresh.retry_after = 0.0
            refresh.warm_attempted = False
            if task is not None:
                task.cancel()
            cached = self._cache.get(entry_id)
            if cached is not None and cached.map_key != map_key:
                self._cache.pop(entry_id, None)
        if not schedule_warm:
            return
        moving = _moving(runtime)
        refresh.overlapped |= moving
        if runtime.session.state.value.operational.cleaning:
            refresh.reads_due = FLOOR_LAYERS_CLEAN_READS
        if (
            not usable
            or map_key is None
            or runtime_for_entry(hass, entry_id) is not runtime
            or moving
            or (refresh.warm_attempted and not refresh.reads_due)
            or refresh.task is not None
            or monotonic() < refresh.retry_after
        ):
            return
        cached = self._cache.get(entry_id)
        known = cached is not None and cached.map_key == map_key
        if known and not refresh.reads_due:
            return
        refresh.warm_attempted = True
        refresh.reads_due = max(0, refresh.reads_due - 1)
        self._start_refresh(hass, entry, runtime, map_key, confirm_empty=not known)

    @callback
    def _start_refresh(
        self,
        hass: HomeAssistant,
        entry: MaticConfigEntry,
        runtime: MaticRuntimeData,
        map_key: str,
        *,
        confirm_empty: bool = False,
    ) -> asyncio.Task[_CachedLayers | None] | None:
        refresh = self._refreshes.setdefault(entry.entry_id, _RefreshState())
        if refresh.map_key != map_key:
            return None
        if refresh.task is not None:
            return refresh.task
        if monotonic() < refresh.retry_after:
            return None
        task = entry.async_create_background_task(
            hass,
            self._refresh(hass, entry.entry_id, runtime, map_key, confirm_empty),
            f"{DOMAIN} floor layer refresh",
            eager_start=False,
        )
        refresh.task = task
        refresh.overlapped = _moving(runtime)
        task.add_done_callback(partial(self._refresh_done, hass, entry, refresh))
        return task

    def _refresh_done(
        self,
        hass: HomeAssistant,
        entry: MaticConfigEntry,
        refresh: _RefreshState,
        _task: asyncio.Task[_CachedLayers | None],
    ) -> None:
        """Read again if a clean came and went while the last read was under way."""
        if refresh.reads_due and self._refreshes.get(entry.entry_id) is refresh:
            self._async_selected_map_changed(hass, entry)

    async def _refresh(
        self,
        hass: HomeAssistant,
        entry_id: str,
        runtime: MaticRuntimeData,
        map_key: str,
        confirm_empty: bool,
    ) -> _CachedLayers | None:
        """Confirm partial reads and empty prewarms within one bounded refresh."""
        refresh = self._refreshes[entry_id]
        owner = asyncio.current_task()
        result = None
        try:
            identity = runtime.slam_map.mission_identity
            if identity is None or identity.mission_id is None:
                return None
            floor_zones = frozenset(runtime.session.telemetry.value.floor_zones)
            previous = self._cache.get(entry_id)
            if previous is not None and previous.floor_zones != floor_zones:
                previous = replace(previous, overrides={})
            mission_id = identity.mission_id

            async def snapshot(prior: _CachedLayers | None) -> _CachedLayers:
                read = runtime.client.async_get_tracked_collection_entries
                pages = await read(
                    "map_semantics",
                    limit=MAX_SLAM_TILES,
                    idle_timeout=FLOOR_PAGE_IDLE_SECONDS,
                )
                overrides = await read(
                    "map_semantics_override",
                    limit=MAX_SLAM_TILES,
                    idle_timeout=FLOOR_PAGE_IDLE_SECONDS,
                )
                return await hass.async_add_executor_job(
                    _merge, prior, pages, overrides, mission_id, map_key
                )

            async with asyncio.timeout(FLOOR_LAYERS_READ_SECONDS):
                merged = await snapshot(previous)
                if not _refresh_is_current(
                    hass, entry_id, runtime, map_key, refresh, owner
                ):
                    return None
                if merged.missing_base_pages or (
                    confirm_empty and not any(merged.layer.layers.values())
                ):
                    merged = await snapshot(merged)
                    if not _refresh_is_current(
                        hass, entry_id, runtime, map_key, refresh, owner
                    ):
                        return None
                    if merged.missing_base_pages or not any(
                        merged.layer.layers.values()
                    ):
                        merged = replace(
                            merged,
                            expires_at=monotonic() + FLOOR_LAYERS_EMPTY_RETRY_SECONDS,
                        )
            merged = replace(merged, floor_zones=floor_zones)
            self._cache[entry_id] = merged
            result = merged
            floor_plan = runtime.session.floor.value
            # A map read during a clean is still changing.
            if not (refresh.overlapped or _moving(runtime)) and floor_plan is not None:
                refresh.reads_due = 0
                await runtime.hazards.async_observe(
                    map_key, floor_plan, merged.pages, merged.hazards
                )
            return result
        except MaticError, TimeoutError, DecodeError:
            return None
        finally:
            if refresh is not None and refresh.task is asyncio.current_task():
                refresh.task = None
                refresh.retry_after = (
                    0.0
                    if result is not None
                    else monotonic() + FLOOR_LAYERS_RETRY_SECONDS
                )

    def _cached(self, entry_id: str, runtime: MaticRuntimeData) -> _CachedLayers | None:
        """Return the last read unless carpet or hard-floor zones changed since."""
        cached = self._cache.get(entry_id)
        if cached is not None and cached.floor_zones != frozenset(
            runtime.session.telemetry.value.floor_zones
        ):
            return None
        return cached

    @require_admin
    async def get(self, request: web.Request, entry_id: str) -> web.Response:
        """Return outlines for the floor the map shows, or 404 without one."""
        hass = request.app[KEY_HASS]
        entry = hass.config_entries.async_get_entry(entry_id)
        runtime = runtime_for_entry(hass, entry_id)
        identity = runtime.slam_map.mission_identity if runtime else None
        mission_id = identity.mission_id if identity else None
        # The frame Matic Map draws in: the mission and its floor partition.
        map_key = map_session_key(runtime) if runtime else None
        if runtime is None or mission_id is None or map_key is None:
            return web.Response(
                status=HTTPStatus.NOT_FOUND, headers=PRIVATE_NO_STORE_HEADERS
            )
        if entry is None or entry.runtime_data is not runtime:
            return _conflict()
        self._async_selected_map_changed(hass, entry, schedule_warm=False)
        cached = self._cached(entry_id, runtime)
        if cached is not None and cached.map_key != map_key:
            return _conflict()
        if cached is not None and monotonic() < cached.expires_at:
            return self._response(cached, entry_id)
        task = self._start_refresh(hass, entry, runtime, map_key)
        if cached is not None:
            return self._response(cached, entry_id)
        # A refresh under way may have begun before a zone edit; the next has not.
        for _ in range(2):
            if task is None:
                break
            try:
                await asyncio.shield(task)
            except asyncio.CancelledError:
                if not _still_current(hass, entry_id, runtime, map_key):
                    return _conflict()
                raise
            if not _still_current(hass, entry_id, runtime, map_key):
                return _conflict()
            cached = self._cached(entry_id, runtime)
            if cached is not None:
                break
            task = self._start_refresh(hass, entry, runtime, map_key)
        if cached is None or cached.map_key != map_key:
            return web.Response(
                status=HTTPStatus.SERVICE_UNAVAILABLE,
                headers=PRIVATE_NO_STORE_HEADERS,
            )
        return self._response(cached, entry_id)

    def _response(self, cached: _CachedLayers, entry_id: str) -> web.Response:
        """Build the response body from one cached map frame."""
        outlines = {
            name: [[list(point) for point in outline] for outline in layer]
            for name, layer in cached.layer.layers.items()
        }
        layers: FloorLayers = {
            "entry_id": entry_id,
            "page_count": cached.layer.page_count,
            "truncated": cached.layer.truncated,
            "layers": {"carpet": outlines["carpet"], "vent": outlines["vent"]},
        }
        return self.json(layers, headers=PRIVATE_NO_STORE_HEADERS)


def _moving(runtime: MaticRuntimeData) -> bool:
    """Return whether the robot is cleaning or on its way back."""
    operational = runtime.session.state.value.operational
    return operational.cleaning or operational.returning


def _still_current(
    hass: HomeAssistant,
    entry_id: str,
    runtime: MaticRuntimeData,
    map_key: str,
) -> bool:
    """Return whether the entry still shows the map frame this request started on."""
    return (
        runtime_for_entry(hass, entry_id) is runtime
        and map_session_key(runtime) == map_key
    )


def _conflict() -> web.Response:
    return web.Response(status=HTTPStatus.CONFLICT, headers=PRIVATE_NO_STORE_HEADERS)


def _refresh_is_current(
    hass: HomeAssistant,
    entry_id: str,
    runtime: MaticRuntimeData,
    map_key: str,
    refresh: _RefreshState,
    owner: asyncio.Task[_CachedLayers | None] | None,
) -> bool:
    """Check ownership and frame identity before continuing a layer refresh."""
    return (
        refresh.task is owner
        and refresh.map_key == map_key
        and _still_current(hass, entry_id, runtime, map_key)
    )


def _merge(
    previous: _CachedLayers | None,
    pages: tuple[HermesCollectionEntry, ...],
    overrides: tuple[HermesCollectionEntry, ...],
    mission_id: int,
    map_key: str,
) -> _CachedLayers:
    """Add this read's pages to the frame's earlier ones and outline the result."""
    mission = mission_token(mission_id)
    merged_pages = _pages(previous.pages if previous else {}, pages, mission)
    merged_overrides = _pages(
        previous.overrides if previous else {}, overrides, mission
    )
    layer = floor_type_layer(
        merged_pages.values(), merged_overrides.values(), mission=mission
    )
    hazards = find_hazards(
        merged_pages.values(), merged_overrides.values(), mission=mission
    )
    ttl = (
        FLOOR_LAYERS_CACHE_SECONDS if merged_pages else FLOOR_LAYERS_EMPTY_RETRY_SECONDS
    )
    return _CachedLayers(
        map_key,
        monotonic() + ttl,
        layer,
        merged_pages,
        merged_overrides,
        hazards=hazards,
    )


def _pages(
    known: _Pages, entries: tuple[HermesCollectionEntry, ...], mission: str
) -> _Pages:
    """Return the floor's known pages updated with this read's copies."""
    merged = dict(known)
    for page in _decoded(entries):
        if page.mission_token == mission:
            merged[(page.page_x, page.page_y)] = page
    if len(merged) > MAX_SLAM_TILES:
        raise DecodeError("too many semantic pages")
    return merged


def _decoded(entries: tuple[HermesCollectionEntry, ...]) -> list[SlamSemanticTile]:
    """Decode the pages that parse; one damaged page must not hide the rest."""
    pages: list[SlamSemanticTile] = []
    for entry in entries:
        try:
            pages.append(decode_slam_semantic_tile(entry))
        except DecodeError:
            continue
    return pages
