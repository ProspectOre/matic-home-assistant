"""Read live coverage in the current floor frame without exposing session keys."""

from __future__ import annotations

import asyncio
from collections import deque
from typing import TYPE_CHECKING

import numpy as np
from google.protobuf.message import DecodeError

from .client import VOXEL_SCALE_METERS, MaticError, decode_coverage_tiles
from .slam_geometry import mask_contours
from .slam_view_data import map_session_key

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from . import MaticRuntimeData


type Tiles = dict[tuple[int, int], bytes]
type Layers = dict[str, list[list[tuple[float, float]]]]
type Evidence = dict[str, int | str]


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
    pages: Tiles, baseline: Tiles, previous: Tiles
) -> tuple[Tiles, Layers, Evidence]:
    """Retain proved increases and count raw evidence without revealing a map."""
    peak = previous.copy()
    raw_swept = raw_mopped = 0
    for key, cells in pages.items():
        initial = baseline[key]
        new = np.frombuffer(cells, dtype=np.uint8)
        raw_swept += int(np.count_nonzero(new & 15))
        raw_mopped += int(np.count_nonzero(new >> 4))
        earlier = peak.get(key, initial)
        if earlier == cells or initial == cells:
            continue
        old = np.frombuffer(earlier, dtype=np.uint8)
        sweep = np.maximum(old & 15, new & 15)
        mop = np.maximum(old >> 4, new >> 4)
        peak[key] = (sweep | (mop << 4)).tobytes()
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
        self._in_flight: tuple[str, asyncio.Future[dict[str, object]]] | None = None
        self._evidence: deque[Evidence] = deque(maxlen=12)

    def evidence(self) -> list[Evidence]:
        """Return bounded counts and fixed labels, never private data."""
        return [row.copy() for row in self._evidence]

    def _unavailable(self, status: str, **detail: str) -> dict[str, object]:
        self._evidence.append({"status": status, **detail})
        return {}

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

    async def read(
        self, hass: HomeAssistant, runtime: MaticRuntimeData
    ) -> dict[str, object]:
        """Share one bounded snapshot among simultaneous readers of its frame."""
        frame = self._current_frame(runtime)
        if not frame:
            return self._unavailable("no_current_frame")
        key, _ = frame
        if self._in_flight is not None:
            reading_key, pending = self._in_flight
            if reading_key != key:
                return self._unavailable("scope_changed")
            shared = await asyncio.shield(pending)
            return shared if self._current_frame(runtime) == frame else {}

        pending = asyncio.get_running_loop().create_future()
        self._in_flight = (key, pending)
        result: dict[str, object] = {}
        try:
            result = await self._read_once(hass, runtime, frame)
            return result
        finally:
            # A dropped follower cannot cancel the native read. If its owner
            # leaves, other readers receive no frame; no task outlives the owner.
            self._in_flight = None
            pending.set_result(result)

    async def _read_once(
        self, hass: HomeAssistant, runtime: MaticRuntimeData, frame: tuple[str, int]
    ) -> dict[str, object]:
        """Bracket one native read by active task and verified map identity."""
        key, mission_id = frame
        stage = "verify_start"
        try:
            async with asyncio.timeout(10):
                client = runtime.client
                run = await client.async_get_cleaning_session_identity()
                if not run:
                    return self._unavailable("no_active_run")
                # Coverage is a tracked collection: the robot can stop
                # after its first tile until that sequence is acknowledged.
                stage = "read_tiles"
                entries = await client.async_get_tracked_collection_entries(
                    "map_combined_coverage",
                    limit=4096,
                    first_timeout=2,
                    idle_timeout=0.5,
                )
                if not entries:
                    return self._unavailable("no_tile_entries")
                stage = "decode_tiles"
                pages = await hass.async_add_executor_job(
                    decode_coverage_tiles, tuple(entries), mission_id
                )
                # A bounded collection can be partial. A page first seen
                # later also needs a baseline before it proves a new pass.
                same_run = self._scope == (run, key)
                baseline = pages | self._baseline if same_run else pages
                if len(baseline) > 4096:
                    return self._unavailable("tile_limit")
                peak, layers, evidence = await hass.async_add_executor_job(
                    _coverage_snapshot, pages, baseline, self._peak if same_run else {}
                )
                stage = "verify_end"
                if (
                    await client.async_get_cleaning_session_identity() != run
                    or self._current_frame(runtime) != frame
                ):
                    return self._unavailable("scope_changed")
                self._scope, self._baseline, self._peak = (run, key), baseline, peak
                self._evidence.append(
                    {
                        "status": "current" if same_run else "baseline",
                        "decoded_tiles": len(pages),
                        **evidence,
                    }
                )
                return {"map_session_key": key, "layers": layers}
        except TimeoutError:
            return self._unavailable("timed_out", stage=stage)
        except MaticError:
            return self._unavailable("robot_read_failed", stage=stage)
        except ValueError, DecodeError:
            return self._unavailable("invalid_tile_frame")
