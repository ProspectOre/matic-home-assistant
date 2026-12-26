"""Keep the same leg while a managed start is waiting for Resume."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Iterator
from contextlib import contextmanager
from typing import TYPE_CHECKING

from .client import ConfirmationInterrupted, StartConfirmation
from .run_control import ManagedMotionReplacedError

if TYPE_CHECKING:
    from .run_control import RunControl


class ManagedStart(StartConfirmation):
    """A start registered before the leg takes its first history reading."""

    def __init__(self, token: int) -> None:
        super().__init__()
        self.token = token


@contextmanager
def preparing_start(
    control: RunControl, serial: str, token: int
) -> Iterator[asyncio.Event]:
    """Let Pause find the owner during history, Tiptoe and claim writes."""
    if not control.managed_motion_is_current(serial, token):
        yield control.confirmation_signal(serial)
    else:
        with control.confirming_start(serial, ManagedStart(token)) as start:
            yield start


async def async_start_when_ready(
    signal: asyncio.Event,
    send: Callable[[], Awaitable[None]],
    on_dispatch: Callable[[], None] | None,
) -> None:
    """Repeat preflight only when Pause prevented the transport write."""
    while True:
        if isinstance(signal, ManagedStart):
            await signal.wait_until_resumed()
        if signal.is_set():
            raise ManagedMotionReplacedError("Start interrupted before dispatch")
        if on_dispatch is not None:
            on_dispatch()
            on_dispatch = None
        try:
            await send()
        except ManagedMotionReplacedError as err:
            if (
                isinstance(signal, ManagedStart)
                and not signal.is_set()
                and not signal.transmitted
                and isinstance(err.__cause__, ConfirmationInterrupted)
            ):
                continue
            raise
        return
