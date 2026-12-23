"""Wait for an acknowledged write to show up in the robot's own data."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable

from .exceptions import RequestTimeoutError, TransportError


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
