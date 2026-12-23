"""One task that keeps the robot connection open."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncGenerator, Awaitable, Callable
from contextlib import aclosing, suppress
from random import uniform
from time import monotonic
from typing import Literal, cast

from .exceptions import MaticError, TransportError
from .transport import PinnedChannel

_LOGGER = logging.getLogger(__name__)

# How the robot's server treats pings is not known, and servers commonly end
# a connection that pings more often than they allow. One ping a minute keeps
# a silent link from going unnoticed for long; each refusal doubles it.
KEEPALIVE_SECONDS = 60.0
_FIRST_DELAY = 1.0
_MAX_DELAY = 30.0
# The robot also ends a connection that is an hour old.
MAX_LINK_SECONDS = 3500.0
_RENEW_RETRY_SECONDS = 10.0
_MAX_RETIRED = 2

# A watch is ``connecting`` from the start of each subscription, ``connected``
# from its first value and ``retrying`` once the subscription has ended. A
# status is reported with the error that ended the subscription, if one did.
WatchStatus = Literal["connecting", "connected", "retrying"]
OnWatchStatus = Callable[[WatchStatus, Exception | None], object]
LinkEnd = Literal["lost", "replaced"]


async def _async_wait(event: asyncio.Event, seconds: float) -> None:
    """Wait for ``event``, for ``seconds`` at most."""
    with suppress(TimeoutError):
        async with asyncio.timeout(seconds):
            await event.wait()


async def _async_first(seconds: float | None, *events: asyncio.Event) -> None:
    """Wait for any of ``events``, for ``seconds`` at most."""
    waits = [asyncio.create_task(event.wait()) for event in events]
    try:
        await asyncio.wait(waits, timeout=seconds, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for wait in waits:
            wait.cancel()


async def async_watch[T](
    keep_subscribed: Callable[[Callable[[], Awaitable[object]]], Awaitable[None]],
    subscribe: Callable[[], AsyncGenerator[T]],
    on_value: Callable[[T], Awaitable[object]],
    on_status: OnWatchStatus | None = None,
) -> None:
    """Give ``on_value`` each value of a subscription that reopens when it ends.

    ``keep_subscribed`` is a supervisor's ``async_keep_subscribed``, which
    paces the subscriptions and returns when the supervisor closes.
    """

    def report(status: WatchStatus, error: Exception | None = None) -> None:
        if on_status is not None:
            on_status(status, error)

    async def consume() -> None:
        report("connecting")
        connected = False
        try:
            async with aclosing(subscribe()) as values:
                async for value in values:
                    if not connected:
                        connected = True
                        report("connected")
                    await on_value(value)
        except Exception as err:
            report("retrying", err)
            raise
        report("retrying")

    await keep_subscribed(consume)


class Backoff:
    """Jittered exponential delays between attempts."""

    def __init__(self) -> None:
        self._delay = 0.0

    def delay(self, worked_for: float) -> float:
        """Return the wait after an attempt that worked for ``worked_for`` seconds.

        An attempt that outlasted the longest delay was healthy: the next one
        follows at once and the delays start over.
        """
        if worked_for >= _MAX_DELAY:
            self._delay = 0.0
            return 0.0
        self._delay = min(_MAX_DELAY, self._delay * 2 or _FIRST_DELAY)
        return self._delay * uniform(0.5, 1.0)


class _Link:
    """A dialed channel and when it opened."""

    def __init__(self, channel: PinnedChannel) -> None:
        self.channel = channel
        self._opened_at = monotonic()

    @property
    def age(self) -> float:
        """Seconds since the dial finished."""
        return monotonic() - self._opened_at


class ConnectionSupervisor:
    """Dial, watch, replace and redial the robot connection.

    ``open_channel`` dials with the given keepalive interval, pins the
    certificate and completes the Hermes handshake. The task starts with the
    first request; it and the drain tasks it starts are the only code that
    opens or closes a channel.
    """

    def __init__(
        self,
        open_channel: Callable[[float], Awaitable[PinnedChannel]],
        on_link_end: Callable[[LinkEnd, str, int, int], None] | None = None,
    ) -> None:
        self._open = open_channel
        self._on_link_end = on_link_end
        self._keepalive_seconds = KEEPALIVE_SECONDS
        self._task: asyncio.Task[None] | None = None
        self._channel: PinnedChannel | None = None
        # Tasks that each close a replaced link once it is idle, oldest first.
        self._retired: list[asyncio.Task[None]] = []
        # Why requests fail now: the last dial's error, or the close.
        self._error: Exception | None = None
        self._closed = asyncio.Event()
        self._changed = asyncio.Event()
        self._redial = asyncio.Event()
        self._listeners: list[Callable[[], None]] = []

    @property
    def connected(self) -> bool:
        """Whether the published connection is still open at the transport."""
        channel = self._channel
        return channel is not None and not channel.lost.is_set()

    @property
    def error(self) -> Exception | None:
        """Why the last dial failed; None while connected or about to redial."""
        return self._error

    def add_listener(self, listener: Callable[[], None]) -> Callable[[], None]:
        """Call ``listener`` after each dial and each loss; return its removal."""
        self._listeners.append(listener)
        return lambda: self._listeners.remove(listener)

    async def async_channel(self) -> PinnedChannel:
        """Return the open channel; without one, have the task dial now.

        A request does not wait out the pause before a redial. It raises that
        dial's failure, or the close.
        """
        asked = self._closed.is_set()
        # A lost channel stays published until the task next runs.
        while (channel := self._channel) is None or channel.lost.is_set():
            if asked and self._error is not None:
                raise self._error
            self._redial.set()
            await self._async_next_change()
            asked = True
        return channel

    async def async_keep_subscribed(
        self, consume: Callable[[], Awaitable[object]]
    ) -> None:
        """Run ``consume`` again whenever it ends, until this supervisor closes.

        ``consume`` reads one subscription. It runs only while a channel is
        open, and a run that ends early delays the next one.
        """
        backoff = Backoff()
        while await self._async_connected():
            started = monotonic()
            try:
                await consume()
            except MaticError as err:
                _LOGGER.debug("Hermes subscription interrupted: %s", err)
            # A closed channel can turn a task's cancellation into a transport
            # error, so the close must end this wait and the loop.
            await _async_wait(self._closed, backoff.delay(monotonic() - started))

    async def async_close(self) -> None:
        """Stop for good: close the channel and fail every later request."""
        self._closed.set()
        self._publish(None, TransportError("Hermes client is closed"))
        if self._task is not None:
            self._task.cancel()
            await asyncio.wait([self._task])

    async def _async_connected(self) -> bool:
        """Wait for an open channel; return False once closed."""
        while not self.connected and not self._closed.is_set():
            await self._async_next_change()
        return not self._closed.is_set()

    async def _async_next_change(self) -> None:
        if self._task is None:
            self._task = asyncio.create_task(
                self._async_run(), name="Hermes connection supervisor"
            )
        await self._changed.wait()

    def _publish(self, channel: PinnedChannel | None, error: Exception | None) -> None:
        self._channel, self._error = channel, error
        self._changed.set()
        self._changed = asyncio.Event()
        for listener in tuple(self._listeners):
            listener()

    async def _async_pause(self, seconds: float) -> None:
        """Wait before the next dial, or until a request asks for it."""
        self._redial.clear()
        await _async_wait(self._redial, seconds)

    async def _async_run(self) -> None:
        backoff = Backoff()
        try:
            while True:
                try:
                    channel = await self._open(self._keepalive_seconds)
                except Exception as err:  # Whatever fails a dial is its result.
                    _LOGGER.debug("Hermes connection attempt failed: %s", err)
                    self._publish(None, err)
                    await self._async_pause(backoff.delay(0.0))
                    continue
                link = await self._async_hold(_Link(channel))
                self._publish(None, None)
                self._note_lost(link)
                await self._async_pause(backoff.delay(link.age))
        finally:
            for retiring in self._retired:
                retiring.cancel()
            await asyncio.gather(*self._retired, return_exceptions=True)

    async def _async_hold(self, link: _Link) -> _Link:
        """Publish ``link`` and each replacement; return the one that is lost.

        A replacement is dialed before the robot's own limit ends the link, so
        no request is in flight when that happens. If the dial fails, the link
        serves on while the dial is tried again.
        """
        self._publish(link.channel, None)
        try:
            while True:
                channel = link.channel
                await _async_first(
                    MAX_LINK_SECONDS - link.age, channel.lost, channel.worn
                )
                if channel.lost.is_set():
                    return link
                try:
                    newer = _Link(await self._open(self._keepalive_seconds))
                except Exception as err:
                    _LOGGER.debug("Hermes replacement connection failed: %s", err)
                    await _async_wait(channel.lost, _RENEW_RETRY_SECONDS)
                    continue
                self._retire(link)
                link = newer
                self._publish(link.channel, None)
        finally:
            link.channel.close()

    def _retire(self, link: _Link) -> None:
        """Let what is open on ``link`` finish; new requests go elsewhere."""
        if not link.channel.lost.is_set():
            reason = "requests" if link.channel.worn.is_set() else "age"
            self._note_end("replaced", reason, link)
        # Started now, so that even an immediate cancel closes the channel.
        self._retired.append(
            asyncio.create_task(self._async_drain(link), eager_start=True)
        )
        if len(self._retired) > _MAX_RETIRED:
            # Only watches last this long. They reopen on the newest link.
            self._retired[0].cancel()

    async def _async_drain(self, link: _Link) -> None:
        """Close ``link`` once nothing is open on it."""
        channel = link.channel
        try:
            await _async_first(None, channel.lost, channel.idle)
            if channel.lost.is_set():
                self._note_lost(link)
        finally:
            channel.close()
            self._retired.remove(cast(asyncio.Task[None], asyncio.current_task()))

    def _note_lost(self, link: _Link) -> None:
        self._note_end("lost", link.channel.end_reason, link)
        if link.channel.too_many_pings:
            self._keepalive_seconds *= 2
            _LOGGER.debug(
                "The robot refused keepalive pings; now one every %.0f s",
                self._keepalive_seconds,
            )

    def _note_end(self, kind: LinkEnd, reason: str, link: _Link) -> None:
        if self._on_link_end is not None:
            self._on_link_end(
                kind, reason, round(link.age * 1000), link.channel.requests
            )
