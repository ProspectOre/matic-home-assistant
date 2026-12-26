"""Wait for an acknowledged write to show up in the robot's own data."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable

from .exceptions import ConfirmationInterrupted, RequestTimeoutError, TransportError
from .start_confirmation import StartConfirmation


async def async_interruptible_read[T](
    read: Callable[[], Awaitable[T]], cancel: asyncio.Event | None
) -> T:
    """Restart managed reads after Pause, and abort all reads on Stop."""
    if not isinstance(cancel, StartConfirmation):
        return await async_stop_interruptible_read(read, cancel)
    while True:
        if cancel.is_set():
            raise ConfirmationInterrupted("Robot confirmation was interrupted")
        changed = cancel.changed
        revision = cancel.revision
        if cancel.paused:
            await _wait_for_change(changed, cancel)
            continue
        reading = asyncio.ensure_future(read())
        change = asyncio.create_task(changed.wait())
        stopped = asyncio.create_task(cancel.wait())
        try:
            await asyncio.wait(
                (reading, change, stopped), return_when=asyncio.FIRST_COMPLETED
            )
            if cancel.is_set():
                raise ConfirmationInterrupted("Robot confirmation was interrupted")
            if cancel.revision == revision:
                return await reading
        finally:
            for task in (reading, change, stopped):
                if not task.done():
                    task.cancel()
            await asyncio.gather(reading, change, stopped, return_exceptions=True)


async def _wait_for_change(changed: asyncio.Event, cancel: StartConfirmation) -> None:
    change = asyncio.create_task(changed.wait())
    stopped = asyncio.create_task(cancel.wait())
    try:
        await asyncio.wait((change, stopped), return_when=asyncio.FIRST_COMPLETED)
    finally:
        for task in (change, stopped):
            if not task.done():
                task.cancel()
        await asyncio.gather(change, stopped, return_exceptions=True)


async def async_stop_interruptible_read[T](
    read: Callable[[], Awaitable[T]], cancel: asyncio.Event | None
) -> T:
    """Cancel a read on Stop without restarting a transport acknowledgement."""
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
