"""Wait for an acknowledged write to show up in the robot's own data."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable

from .exceptions import ConfirmationInterrupted, RequestTimeoutError, TransportError


async def async_interruptible_read[T](
    read: Callable[[], Awaitable[T]], cancel: asyncio.Event | None
) -> T:
    """Cancel only a read, never a command write, when Stop or Pause arrives."""
    if cancel is None:
        return await read()
    if cancel.is_set():
        raise ConfirmationInterrupted("Robot confirmation was interrupted")
    reading = asyncio.ensure_future(read())
    interrupted = asyncio.create_task(cancel.wait())
    try:
        await asyncio.wait((reading, interrupted), return_when=asyncio.FIRST_COMPLETED)
        if cancel.is_set():
            raise ConfirmationInterrupted("Robot confirmation was interrupted")
        return await reading
    finally:
        for task in (reading, interrupted):
            if not task.done():
                task.cancel()
        await asyncio.gather(reading, interrupted, return_exceptions=True)


async def async_confirm_readback(
    shown: Callable[[], Awaitable[bool]],
    *,
    within: float,
    interval: float,
    failure: str,
) -> None:
    """Read until ``shown`` is true, or raise ``failure`` after ``within`` seconds."""
    retried = False
    try:
        async with asyncio.timeout(within):
            while True:
                try:
                    if await shown():
                        return
                except TransportError:
                    # One read may land on a connection that just ended.
                    if retried:
                        raise
                    retried = True
                await asyncio.sleep(interval)
    except TimeoutError as err:
        raise RequestTimeoutError(failure) from err
