"""Collect acknowledged coverage batches without reopening the robot stream."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator, Awaitable, Callable
from contextlib import aclosing

import numpy as np

from .client import HermesCollectionEntry, apply_coverage_tile

type TilePosition = tuple[int, int]
type Tiles = dict[TilePosition, bytes]

# Bounded staging, separate from the lifetime of the robot subscription. Each
# batch with tiles costs one ownership read, and a link carries only so many.
_BATCH_SECONDS = 1.0
_BATCH_ENTRIES = 256
_BATCH_BYTES = 2 * 1024 * 1024


def coverage_maxima(previous: bytes, current: bytes) -> bytes:
    """Combine independent vacuum and mop counters at each cell."""
    if previous == current:
        return previous
    old = np.frombuffer(previous, dtype=np.uint8)
    new = np.frombuffer(current, dtype=np.uint8)
    sweep = np.maximum(old & 15, new & 15)
    mop = np.maximum(old >> 4, new >> 4)
    return bytes((sweep | (mop << 4)).tobytes())


async def async_track_tiles(
    source: AsyncGenerator[HermesCollectionEntry],
    mission: int,
    accept: Callable[[Tiles, Tiles, Tiles, set[TilePosition]], Awaitable[bool]],
) -> None:
    """Offer bounded staged pages to an owner that verifies the active run.

    A quiet tick still calls the owner so a changed run can retire a stream
    even if no further tiles arrive. A tick never cancels the pending read.
    Keep the first observation for the baseline, the latest for diagnostics,
    and the high-water marks so batching never hides a verified mode increase.
    A deletion ends that tile's history, even if recreated in this batch.
    """
    pending: asyncio.Task[HermesCollectionEntry] | None = None
    loop = asyncio.get_running_loop()
    async with aclosing(source):
        try:
            while True:
                deadline = loop.time() + _BATCH_SECONDS
                pages: Tiles = {}
                first_seen: Tiles = {}
                maxima: Tiles = {}
                deleted: set[TilePosition] = set()
                total_bytes = 0
                ended = False
                for _ in range(_BATCH_ENTRIES):
                    if pending is None:
                        pending = loop.create_task(anext(source))
                    done, _ = await asyncio.wait(
                        (pending,), timeout=max(0, deadline - loop.time())
                    )
                    if not done:
                        break
                    try:
                        entry = pending.result()
                    except StopAsyncIteration:
                        ended = True
                        break
                    finally:
                        pending = None
                    total_bytes += len(entry.key) + len(entry.value)
                    if total_bytes > _BATCH_BYTES:
                        raise ValueError
                    position = apply_coverage_tile(pages, entry, mission)
                    if position is None:
                        continue
                    if position in pages:
                        cells = pages[position]
                        first_seen.setdefault(position, cells)
                        maxima[position] = coverage_maxima(
                            maxima.get(position, cells), cells
                        )
                    else:
                        first_seen.pop(position, None)
                        maxima.pop(position, None)
                        deleted.add(position)
                if not await accept(first_seen, pages, maxima, deleted) or ended:
                    return
        finally:
            if pending is not None:
                pending.cancel()
                await asyncio.gather(pending, return_exceptions=True)
