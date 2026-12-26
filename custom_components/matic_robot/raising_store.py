"""Home Assistant storage that reports failed writes to the caller."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from functools import wraps
from typing import Any, Concatenate, Protocol, override

from homeassistant.core import Event
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.storage import Store
from homeassistant.util.file import WriteError
from homeassistant.util.json import SerializationError

_LOGGER = logging.getLogger(__name__)


class RaisingStore(Store[dict[str, Any]]):
    """Preserve Store's writer while propagating failed commits."""

    write_error_message = "Matic state could not be saved"

    def _write_error(self) -> HomeAssistantError:
        """Return the error exposed to callers after a failed write."""
        return HomeAssistantError(self.write_error_message)

    @override
    async def _async_write_data(self, data: dict[str, Any]) -> None:
        try:
            await super()._async_write_data(data)
        except SerializationError, WriteError, OSError:
            raise self._write_error() from None

    @override
    async def _async_callback_delayed_write(self) -> None:
        """Report background failures without leaving a failed task."""
        try:
            await super()._async_callback_delayed_write()
        except HomeAssistantError:
            _LOGGER.error("Could not save Matic state in background")

    @override
    async def _async_callback_final_write(self, event: Event) -> None:
        """Report final-write failures without exposing storage details."""
        try:
            await super()._async_callback_final_write(event)
        except HomeAssistantError:
            _LOGGER.error("Could not save Matic state in background")


class _WriteOwner(Protocol):
    _write_lock: asyncio.Lock


def serialized_write[T: _WriteOwner, **P, R](
    method: Callable[Concatenate[T, P], Awaitable[R]],
) -> Callable[Concatenate[T, P], Awaitable[R]]:
    """Serialize changes through the durable write and publication."""

    @wraps(method)
    async def wrapped(self: T, /, *args: P.args, **kwargs: P.kwargs) -> R:
        async with self._write_lock:
            return await method(self, *args, **kwargs)

    return wrapped
