"""End a multi-room leg's mission after its current room on a Smart Stop."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable

from homeassistant.exceptions import HomeAssistantError

from .client import (
    MaticError,
    QueueChange,
    QueueChangeError,
    RobotActivity,
    RobotOperationalState,
)
from .managed_observation import area_matches_room, async_read_session_identity
from .plan_model import CleaningRoom
from .robot_port import RobotPort

_LOGGER = logging.getLogger(__name__)

_CLEANING = frozenset({RobotActivity.CLEANING, RobotActivity.PAUSED})
ROOM_RETRY_SECONDS = 5.0
# A drive between rooms and the stay that confirms the next one fit in this.
ROOM_WAIT_SECONDS = 120.0


async def async_end_after_current_room(
    finish_room_event: asyncio.Event,
    end: Callable[[bytes], Awaitable[QueueChange]],
    identity: Callable[[], bytes | None],
    on_ended: Callable[[QueueChange | None], None],
    robot: RobotPort,
    deferred: asyncio.Event,
) -> None:
    """Wait for a finish-current-room request, then skip every waiting room.

    ``end`` asks the robot to drop the waiting rooms of the mission it is
    given. The robot finishes the room it is on and ends the mission itself,
    so no STOP has to land between rooms. Once the robot holds no waiting room,
    ``on_ended`` gets the confirmed change, or None if none was waiting. While
    the robot is between rooms the request is repeated for up to two minutes.
    ``deferred`` is set while a request that gave way to a Pause waits for the
    robot to go on.
    When the change fails, the leg's STOP at the next room still applies.
    """
    await finish_room_event.wait()
    native = identity()
    if not native:
        return
    change: QueueChange | None = None
    waited = 0.0
    while True:
        try:
            change = await end(native)
        except QueueChangeError as err:
            if err.reason == "current_room_unknown" and waited < ROOM_WAIT_SECONDS:
                # Between rooms: ask again until the robot has settled in one.
                await asyncio.sleep(ROOM_RETRY_SECONDS)
                waited += ROOM_RETRY_SECONDS
                continue
            if err.reason == "robot_paused":
                deferred.set()
                await _async_goes_on(robot)
                deferred.clear()
                continue
            if err.reason != "last_room":
                _LOGGER.debug("Matic kept its waiting rooms (%s)", err)
                return
        except (HomeAssistantError, MaticError) as err:
            _LOGGER.debug("Matic kept its waiting rooms (%s)", type(err).__name__)
            return
        break
    on_ended(change)


async def _async_goes_on(robot: RobotPort) -> None:
    """Return once the robot reports that it is no longer paused."""
    changed = asyncio.Event()
    unsubscribe = robot.subscribe(changed.set)
    try:
        while (state := robot.observed()) is None or state.paused:
            changed.clear()
            await changed.wait()
    finally:
        unsubscribe()


async def async_request_settled(
    task: asyncio.Task[None] | None,
    finish_room_event: asyncio.Event | None,
    deferred: asyncio.Event,
) -> None:
    """Wait while a finish request is under way, but not while it is deferred.

    The robot can reach its room while it still takes the request.
    """
    if (
        task is not None
        and finish_room_event is not None
        and finish_room_event.is_set()
    ):
        paused = asyncio.create_task(deferred.wait())
        try:
            await asyncio.wait({task, paused}, return_when=asyncio.FIRST_COMPLETED)
        finally:
            paused.cancel()


def back_in_room(state: RobotOperationalState | None, room: CleaningRoom) -> bool:
    """Return whether the robot, after naming another room, cleans ``room`` again."""
    return (
        state is not None
        and not state.recharge_and_resume
        and state.activity in _CLEANING
        and area_matches_room(state.current_area, room)
    )


async def async_still_cleaning(robot: RobotPort) -> bool:
    """Return whether the mission still runs, so ending it needs a STOP."""
    state = robot.observed()
    if (
        state is not None
        and not state.recharge_and_resume
        and state.activity not in _CLEANING
    ):
        return False
    # The last report can trail the end of the mission.
    return await async_read_session_identity(robot.session_identity) != b""
