"""End a multi-room leg's mission after its current room on a Smart Stop."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable

from homeassistant.exceptions import HomeAssistantError

from .client import MaticError, QueueChangeError, Room
from .plan_model import CleaningRoom

_LOGGER = logging.getLogger(__name__)

ROOM_RETRY_SECONDS = 5.0
# A drive between rooms and the stay that confirms the next one fit in this.
ROOM_WAIT_SECONDS = 120.0


async def async_end_after_current_room(
    finish_room_event: asyncio.Event,
    end: Callable[[bytes], Awaitable[Room]],
    identity: Callable[[], bytes | None],
    current_room: Callable[[], CleaningRoom],
    on_ended: Callable[[CleaningRoom, str | None], None],
) -> None:
    """Wait for a finish-current-room request, then skip every waiting room.

    ``end`` asks the robot to drop the waiting rooms of the mission it is
    given. The robot finishes the room it is on and ends the mission itself,
    so no STOP has to land between rooms. Once the robot holds no waiting room,
    ``on_ended`` gets the room that was current when the request came and the
    ID of the room the robot kept, if it said. While the robot is between rooms
    the request is repeated for up to two minutes. When the change fails, the leg's
    STOP at the next room boundary still applies.
    """
    await finish_room_event.wait()
    room = current_room()
    native = identity()
    if not native:
        return
    kept: str | None = None
    waited = 0.0
    while True:
        try:
            kept = (await end(native)).id
        except QueueChangeError as err:
            if err.reason == "current_room_unknown" and waited < ROOM_WAIT_SECONDS:
                # Between rooms: ask again until the robot has settled in one.
                await asyncio.sleep(ROOM_RETRY_SECONDS)
                waited += ROOM_RETRY_SECONDS
                continue
            if err.reason != "last_room":
                _LOGGER.debug("Matic kept the rooms after %s (%s)", room.room_id, err)
                return
        except (HomeAssistantError, MaticError) as err:
            _LOGGER.debug(
                "Matic kept the rooms after %s (%s)", room.room_id, type(err).__name__
            )
            return
        break
    on_ended(room, kept)
