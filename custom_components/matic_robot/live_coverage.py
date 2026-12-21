"""Read live coverage in the current floor frame without exposing session keys."""

from __future__ import annotations

import asyncio
from collections import deque
from time import monotonic
from typing import TYPE_CHECKING

import numpy as np
from google.protobuf.message import DecodeError

from .client import VOXEL_SCALE_METERS, MaticError
from .coverage_stream import TilePosition, Tiles, async_track_tiles, coverage_maxima
from .slam_geometry import mask_contours
from .slam_view_data import map_session_key
from .stores import Store

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant

    from . import MaticRuntimeData


type Layers = dict[str, list[list[tuple[float, float]]]]
type Evidence = dict[str, int | str]

# The 500 ms tile batching tick is not a robot read schedule. A quiet
# interval still needs bounded ownership checks: two native cleans can
# replace each other on the same verified floor without new coverage.
_QUIET_IDENTITY_CHECK_SECONDS = 2.0


def _layers(pages: Tiles, baseline: Tiles) -> Layers:
    """Only increases since the first verified read count toward this clean."""
    if not pages:
        return {"vacuum": [], "mop": [], "both": []}
    xs, ys = zip(*pages, strict=True)
    left, top = min(xs), min(ys)
    width, height = max(xs) - left + 1, max(ys) - top + 1
    if width * height > 4096:
        raise ValueError
    grid = np.zeros((height * 32, width * 32), dtype=np.uint8)
    for (x, y), cells in pages.items():
        before = np.frombuffer(baseline.get((x, y), bytes(1024)), dtype=np.uint8)
        now = np.frombuffer(cells, dtype=np.uint8)
        modes = ((now & 15) > (before & 15)).astype(np.uint8)
        modes |= ((now >> 4) > (before >> 4)).astype(np.uint8) << 1
        i, j = (y - top) * 32, (x - left) * 32
        grid[i : i + 32, j : j + 32] = modes.reshape(32, 32).T
    result: Layers = {}
    for mode, name in enumerate(("vacuum", "mop", "both"), 1):
        mask = grid == mode
        if (
            np.count_nonzero(np.diff(mask, axis=0))
            + np.count_nonzero(np.diff(mask, axis=1))
            > 40000
        ):
            raise ValueError
        result[name] = [
            [
                (
                    (left * 32 + x) * VOXEL_SCALE_METERS,
                    (top * 32 + y) * VOXEL_SCALE_METERS,
                )
                for x, y in ring
            ]
            for ring in mask_contours(mask)
        ]
    return result


def _coverage_snapshot(
    pages: Tiles, maxima: Tiles, baseline: Tiles, previous: Tiles
) -> tuple[Tiles, Layers, Evidence]:
    """Retain proved increases and count raw evidence without revealing a map."""
    peak = previous.copy()
    raw_swept = raw_mopped = 0
    for key, cells in pages.items():
        initial = baseline[key]
        new = np.frombuffer(cells, dtype=np.uint8)
        raw_swept += int(np.count_nonzero(new & 15))
        raw_mopped += int(np.count_nonzero(new >> 4))
        peak[key] = coverage_maxima(peak.get(key, initial), maxima[key])
    confirmed = {key: cells for key, cells in peak.items() if cells != baseline[key]}
    layers = _layers(confirmed, baseline)
    return (
        confirmed,
        layers,
        {
            "raw_vacuum_cells": raw_swept,
            "raw_mop_cells": raw_mopped,
            "confirmed_tiles": len(confirmed),
            "vacuum_rings": len(layers["vacuum"]),
            "mop_rings": len(layers["mop"]),
            "combined_rings": len(layers["both"]),
        },
    )


class LiveCoverage:
    """Keep private coverage evidence for one verified run and map frame."""

    def __init__(self) -> None:
        self._scope: tuple[bytes, str] | None = None
        self._baseline: Tiles = {}
        self._peak: Tiles = {}
        self._evidence: deque[Evidence] = deque(maxlen=12)
        self._publisher: Store[tuple[tuple[str, int], dict[str, object]] | None] = (
            Store(None)
        )

    def subscribe(self, listener: Callable[[], None]) -> Callable[[], None]:
        """Notify only when the published geometry or its authority changes."""
        return self._publisher.subscribe(listener)

    def evidence(self) -> list[Evidence]:
        """Return bounded counts and fixed labels, never private data."""
        return [row.copy() for row in self._evidence]

    def _unavailable(self, status: str, **detail: str) -> None:
        self._evidence.append({"status": status, **detail})

    @staticmethod
    def _current_frame(runtime: MaticRuntimeData) -> tuple[str, int] | None:
        mission = runtime.slam_map.mission_identity
        if (
            mission is not None
            and mission.mission_id is not None
            and runtime.session.state.value.session_active is True
            and runtime.slam_map.floor_plan_is_current(runtime.session.floor.value)
        ):
            key = map_session_key(runtime)
            return (key, mission.mission_id) if key else None
        return None

    def snapshot(self, runtime: MaticRuntimeData) -> dict[str, object]:
        """Return only the current entry-owned snapshot, without robot I/O."""
        published = self._publisher.value
        if (
            published is not None
            and runtime.client.connected
            and self._current_frame(runtime) == published[0]
        ):
            return published[1]
        return {}

    async def async_collect(
        self, hass: HomeAssistant, runtime: MaticRuntimeData
    ) -> None:
        """Own one authenticated tracked stream independently of all viewers."""
        changed = asyncio.Event()
        frame = None
        generation = 0

        def observe() -> None:
            nonlocal frame, generation
            current = self._current_frame(runtime) if runtime.client.connected else None
            if current != frame:
                frame = current
                generation += 1
                self._publisher.set(None)
                changed.set()

        remove = (
            runtime.session.state.subscribe(observe),
            runtime.session.floor.subscribe(observe),
            runtime.slam_map.async_add_listener(observe),
            runtime.client.add_connection_listener(observe),
        )
        try:
            observe()
            while True:
                changed.clear()
                if frame is None:
                    await changed.wait()
                    continue
                observed_generation = generation
                current_frame = frame

                def current(owner: int = observed_generation) -> bool:
                    return owner == generation

                try:
                    await self._collect_frame(hass, runtime, current_frame, current)
                finally:
                    self._publisher.set(None)
                if observed_generation == generation:
                    # A stream that ends immediately must not create a busy loop.
                    try:
                        async with asyncio.timeout(1):
                            await changed.wait()
                    except TimeoutError:
                        pass
        finally:
            for unsubscribe in remove:
                unsubscribe()

    async def _collect_frame(
        self,
        hass: HomeAssistant,
        runtime: MaticRuntimeData,
        frame: tuple[str, int],
        current: Callable[[], bool],
    ) -> None:
        client = runtime.client
        key, mission = frame
        stage = "verify_start"
        run = b""
        last_identity_check = 0.0

        async def accept(
            first_seen: Tiles, pages: Tiles, maxima: Tiles, deleted: set[TilePosition]
        ) -> bool:
            nonlocal last_identity_check, stage
            if not current():
                return False
            has_tiles = bool(pages or deleted)
            if (
                not has_tiles
                and monotonic() - last_identity_check < _QUIET_IDENTITY_CHECK_SECONDS
            ):
                return True
            same_run = self._scope == (run, key)
            if has_tiles:
                stage = "decode_tiles"
                baseline = first_seen.copy()
                previous: Tiles = {}
                if same_run:
                    baseline.update(
                        (tile, cells)
                        for tile, cells in self._baseline.items()
                        if tile not in deleted
                    )
                    previous = {
                        tile: cells
                        for tile, cells in self._peak.items()
                        if tile not in deleted
                    }
                if len(baseline) > 4096:
                    raise ValueError
                peak, layers, evidence = await hass.async_add_executor_job(
                    _coverage_snapshot,
                    pages,
                    maxima,
                    baseline,
                    previous,
                )
            stage = "verify_end"
            async with asyncio.timeout(3):
                verified = await client.async_get_cleaning_session_identity()
            if verified != run or not current():
                # Invalidate before the socket finishes cancelling its pending read.
                self._publisher.set(None)
                self._unavailable("scope_changed")
                return False
            last_identity_check = monotonic()
            if has_tiles:
                self._scope, self._baseline, self._peak = (run, key), baseline, peak
                self._publisher.set((frame, {"map_session_key": key, "layers": layers}))
                self._evidence.append(
                    {
                        "status": "current" if same_run else "baseline",
                        "decoded_tiles": len(pages),
                        **evidence,
                    }
                )
            stage = "read_tiles"
            return True

        try:
            async with asyncio.timeout(3):
                initial_run = await client.async_get_cleaning_session_identity()
            if not initial_run or not current():
                self._unavailable("no_active_run")
                return
            run = initial_run
            last_identity_check = monotonic()
            stage = "read_tiles"
            await async_track_tiles(
                client.async_subscribe_collection_entries("map_combined_coverage"),
                mission,
                accept,
            )
        except TimeoutError:
            self._unavailable("timed_out", stage=stage)
        except MaticError:
            self._unavailable("robot_read_failed", stage=stage)
        except ValueError, DecodeError:
            self._unavailable("invalid_tile_frame")
