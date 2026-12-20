"""Collect acknowledged coverage batches without reopening the robot stream."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator, Awaitable, Callable
from contextlib import aclosing

from .client import HermesCollectionEntry, apply_coverage_tile

type Tiles = dict[tuple[int, int], bytes]

# Bounded staging, separate from the lifetime of the robot subscription.
_BATCH_SECONDS = 0.5
_BATCH_ENTRIES = 256
_BATCH_BYTES = 2 * 1024 * 1024


async def async_track_tiles(
    source: AsyncGenerator[HermesCollectionEntry],
    mission: int,
    accept: Callable[[Tiles, Tiles], Awaitable[bool]],
) -> None:
    """Offer bounded staged pages to an owner that verifies the active run.

    A quiet tick still calls the owner so a changed run can retire a stream
    even if no further tiles arrive. A tick never cancels the pending read.
    The first and latest observations are separate so a fast update cannot
    replace a new tile's baseline. A deletion ends that tile's staged history.
    """
    pending: asyncio.Task[HermesCollectionEntry] | None = None
    loop = asyncio.get_running_loop()
    async with aclosing(source):
        try:
            while True:
                deadline = loop.time() + _BATCH_SECONDS
                pages: Tiles = {}
                first_seen: Tiles = {}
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
                        first_seen.setdefault(position, pages[position])
                    else:
                        first_seen.pop(position, None)
                if not await accept(first_seen, pages) or ended:
                    return
        finally:
            if pending is not None:
                pending.cancel()
                await asyncio.gather(pending, return_exceptions=True)
