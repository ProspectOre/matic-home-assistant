"""Guards shared by coverage dispatches."""

import asyncio
from collections.abc import Awaitable, Callable
from typing import NotRequired, TypedDict

from .exceptions import ConfirmationInterrupted
from .models import FloorPlan
from .readback import async_stop_interruptible_read
from .start_confirmation import StartChecksChanged, StartConfirmation


class _DispatchOptions(TypedDict):
    before_send: NotRequired[Callable[[], Awaitable[None]]]
    on_transmitted: NotRequired[Callable[[], None]]
    on_attempted: NotRequired[Callable[[], None]]
    confirmation_cancel: NotRequired[asyncio.Event]


def dispatch_options(
    cancel: asyncio.Event | None,
    require_current: Callable[[], None] | None,
    on_transmitted: Callable[[], None] | None = None,
    *,
    revision: int | None = None,
    on_attempted: Callable[[], None] | None = None,
    recheck: Callable[[], Awaitable[None]] | None = None,
) -> _DispatchOptions:
    """Guard the transport's final send after channel acquisition.

    Getting a channel can take a while after a lost connection. ``recheck``
    reads the robot again once there is one, and Stop doesn't wait for it.
    """
    options: _DispatchOptions = {}
    if cancel is not None:
        options["confirmation_cancel"] = cancel
    if cancel is not None or recheck is not None:

        async def before_send() -> None:
            if recheck is not None:
                await async_stop_interruptible_read(recheck, cancel)
            if cancel is not None and cancel.is_set():
                raise ConfirmationInterrupted("Robot confirmation was interrupted")
            if isinstance(cancel, StartConfirmation):
                if revision is not None and cancel.revision != revision:
                    raise StartChecksChanged
                if cancel.paused:
                    raise ConfirmationInterrupted(
                        "Robot start was paused before transmission"
                    )
            if require_current is not None:
                require_current()

        options["before_send"] = before_send
    if on_transmitted is not None:
        options["on_transmitted"] = on_transmitted
    if on_attempted is not None:
        options["on_attempted"] = on_attempted
    return options


def floor_command_identity(floor: FloorPlan) -> tuple[object, ...]:
    """Identify the native floor/partition/room set bound to one command."""
    return (
        floor.mission_id,
        floor.partition_protocol_id,
        floor.partition_id_wire,
        frozenset((room.id, room.protocol_id, room.id_wire) for room in floor.rooms),
    )
