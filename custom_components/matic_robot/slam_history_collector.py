"""Capture complete, stable map revisions into private SLAM history."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from functools import partial
from hashlib import sha256
from time import monotonic

from google.protobuf.message import DecodeError
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError

from .client import (
    FloorPlan,
    SlamStructureTile,
    SlamTile,
)
from .scene_encoding import (
    encode_slam_scene,
)
from .slam_decoded_map import SlamMapIdentity
from .slam_history import MIN_HISTORY_INTERVAL_SECONDS, SlamHistoryStore
from .slam_history_format import SlamHistorySnapshot, map_session_key_for_frame
from .slam_map_store import MAP_SETTLE_SECONDS, SlamMapStore

_LOGGER = logging.getLogger(__name__)


async def async_collect_slam_history(
    hass: HomeAssistant,
    slam_map: SlamMapStore,
    history: SlamHistoryStore,
    floor_plan: Callable[[], FloorPlan | None],
    floor_plan_listener: Callable[[Callable[[], None]], Callable[[], None]]
    | None = None,
) -> None:
    """Capture complete floors, coalescing continuous same-floor refinements."""
    changed = asyncio.Event()
    changed.set()
    remove_listeners = [slam_map.async_add_listener(changed.set)]
    if floor_plan_listener is not None:
        observed_floor_plan = floor_plan()

        def _floor_plan_changed() -> None:
            nonlocal observed_floor_plan
            current_floor_plan = floor_plan()
            if current_floor_plan is observed_floor_plan:
                return
            floor_plan_changed = current_floor_plan != observed_floor_plan
            observed_floor_plan = current_floor_plan
            if floor_plan_changed:
                changed.set()

        remove_listeners.append(floor_plan_listener(_floor_plan_changed))
    last_attempt: tuple[SlamMapIdentity, FloorPlan] | None = None
    next_capture = 0.0
    try:
        while True:
            await changed.wait()
            changed.clear()
            revision = slam_map.revision
            await asyncio.sleep(MAP_SETTLE_SECONDS)
            if not slam_map.map_complete:
                continue
            identity = slam_map.mission_identity
            current_floor_plan = floor_plan()
            # ``map_complete`` is false until both live collections have
            # revalidated a persisted map for this process. Once complete,
            # retain only a mission-correlated snapshot.
            if not _mission_matches_floor_plan(identity, current_floor_plan):
                continue
            assert identity is not None and current_floor_plan is not None
            # Pixel updates can continue while a stationary robot scans. Save the
            # first complete frame, then limit captures until the stream settles.
            frame = (identity, current_floor_plan)
            if (
                revision != slam_map.revision
                and frame == last_attempt
                and monotonic() < next_capture
            ):
                continue
            last_attempt = frame
            next_capture = monotonic() + MIN_HISTORY_INTERVAL_SECONDS
            changed.clear()
            revision = slam_map.revision
            topology = slam_map.topology_changed_at
            try:
                scene = await _async_history_scene(hass, slam_map, current_floor_plan)
            except DecodeError:
                continue
            if (
                topology != slam_map.topology_changed_at
                or not slam_map.map_complete
                or identity != slam_map.mission_identity
                or current_floor_plan != floor_plan()
            ):
                changed.set()
                continue
            map_key = map_session_key_for_frame(
                identity.mission_id, current_floor_plan.partition_id_wire
            )
            try:
                await history.async_add(
                    scene,
                    revision,
                    mission_token=identity.mission_token,
                    map_session_key=map_key,
                )
            except HomeAssistantError:
                _LOGGER.warning("Could not save map history; retrying later")
                last_attempt = None
                # A stationary map may never emit another update. Retry after
                # the normal interval, or sooner if the map changes.
                try:
                    await asyncio.wait_for(
                        changed.wait(), timeout=MIN_HISTORY_INTERVAL_SECONDS
                    )
                except TimeoutError:
                    changed.set()
    finally:
        for remove_listener in remove_listeners:
            remove_listener()


async def _async_history_scene(
    hass: HomeAssistant, slam_map: SlamMapStore, floor_plan: FloorPlan | None
) -> bytes:
    # Scoped so the decoded map is released before the collector waits again.
    decoded = await slam_map.async_decoded_map()
    return await hass.async_add_executor_job(
        partial(
            _encode_history_scene,
            decoded.tiles,
            decoded.structure_tiles,
            floor_plan,
        )
    )


def _encode_history_scene(
    tiles: tuple[SlamTile, ...],
    structure_tiles: tuple[SlamStructureTile, ...],
    floor_plan: FloorPlan | None,
) -> bytes:
    return encode_slam_scene(
        tiles, floor_plan=floor_plan, structure_tiles=structure_tiles
    )


def _mission_matches_floor_plan(
    identity: SlamMapIdentity | None, floor_plan: FloorPlan | None
) -> bool:
    return identity is not None and identity.matches_floor_plan(floor_plan)


async def async_capture_current_slam_history(
    hass: HomeAssistant,
    slam_map: SlamMapStore,
    history: SlamHistoryStore,
    read_floor_plan: Callable[[], FloorPlan | None],
) -> tuple[SlamHistorySnapshot, bool] | None:
    """Persist one stable, complete live map for an explicit user request.

    Equivalent content in the same frame reuses its original timestamp.
    The scene bytes never leave the existing authenticated scene route.
    """
    floor_plan = read_floor_plan()
    if (
        floor_plan is None
        or not slam_map.map_complete
        or not slam_map.floor_plan_is_current(floor_plan)
    ):
        return None
    revision = slam_map.revision
    topology = slam_map.topology_changed_at
    identity = slam_map.mission_identity
    if identity is None or not _mission_matches_floor_plan(identity, floor_plan):
        return None
    map_key = map_session_key_for_frame(
        identity.mission_id, floor_plan.partition_id_wire
    )
    if map_key is None:
        return None

    def still_current() -> bool:
        return (
            topology == slam_map.topology_changed_at
            and floor_plan == read_floor_plan()
            and identity == slam_map.mission_identity
            and slam_map.map_complete
            and slam_map.floor_plan_is_current(floor_plan)
        )

    try:
        scene = await _async_history_scene(hass, slam_map, floor_plan)
        if not still_current():
            return None
        digest = await hass.async_add_executor_job(sha256, scene)
        snapshot_id = digest.hexdigest()[:24]
        snapshot = await history.async_retained_snapshot(
            snapshot_id, identity.mission_token, map_key
        )
        created = False
        if snapshot is None and still_current():
            created = await history.async_add(
                scene,
                revision,
                mission_token=identity.mission_token,
                explicit=True,
                map_session_key=map_key,
            )
            snapshot = await history.async_retained_snapshot(
                snapshot_id, identity.mission_token, map_key
            )
    except DecodeError:
        return None
    return (snapshot, created) if snapshot is not None and still_current() else None
