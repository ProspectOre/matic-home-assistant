"""Read live coverage in the current floor frame without exposing session keys."""

from __future__ import annotations

import asyncio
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


def _layers(pages: Tiles, baseline: Tiles) -> Layers:
    """Only increases since the first verified read count toward this clean."""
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


class LiveCoverage:
    """Keep one private baseline for the lifetime of this runtime and run."""

    def __init__(self) -> None:
        self._scope: tuple[bytes, str] | None = None
        self._baseline: Tiles = {}
        self._lock = asyncio.Lock()

    async def read(
        self, hass: HomeAssistant, runtime: MaticRuntimeData
    ) -> dict[str, object]:
        """Bracket each read by active task and verified map identity."""

        def frame() -> str | None:
            if (
                runtime.session.state.value.session_active is True
                and runtime.slam_map.floor_plan_is_current(runtime.session.floor.value)
            ):
                return map_session_key(runtime)
            return None

        try:
            async with asyncio.timeout(10), self._lock:
                key = frame()
                mission = runtime.slam_map.mission_identity
                if not key or mission is None or mission.mission_id is None:
                    return {}
                client = runtime.client
                run = await client.async_get_cleaning_session_identity()
                if not run:
                    return {}
                entries = await client.async_get_collection_entries(
                    "map_combined_coverage",
                    limit=4096,
                    first_timeout=2,
                    idle_timeout=0.5,
                )
                pages = await hass.async_add_executor_job(
                    decode_coverage_tiles, tuple(entries), mission.mission_id
                )
                # A bounded collection can be partial. A page first seen
                # later also needs a baseline before it proves a new pass.
                baseline = (
                    pages | self._baseline if self._scope == (run, key) else pages
                )
                if len(baseline) > 4096:
                    return {}
                layers = await hass.async_add_executor_job(_layers, pages, baseline)
                if (
                    await client.async_get_cleaning_session_identity() != run
                    or frame() != key
                ):
                    return {}
                self._scope, self._baseline = (run, key), baseline
                return {"map_session_key": key, "layers": layers}
        except TimeoutError, MaticError, ValueError, DecodeError:
            return {}
