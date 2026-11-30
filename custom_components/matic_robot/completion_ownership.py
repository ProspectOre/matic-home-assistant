"""Ownership checks around a completion verifier's native history reads."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable

from .client import CleaningSessionRecord, MaticError, RobotActivity
from .managed_run import PlanCancelledError, RoomTakenOverError, async_unless_cancelled
from .robot_port import RobotPort, SessionHistory

_LOGGER = logging.getLogger(__name__)


async def async_read_owned_history(
    reader: SessionHistory,
    robot: RobotPort,
    cancel_event: asyncio.Event | None,
    *,
    allow_active_cleaning: bool,
    session_hash: str | None,
    read_identity: Callable[[], Awaitable[bytes | None]],
) -> tuple[CleaningSessionRecord, ...]:
    """Read native history while the verified run still owns the robot.

    Ownership is checked on both sides of the read, so a record that arrives
    after a takeover or cancellation is never matched. An unreadable history
    reads as empty.
    """
    ended_identity = read_identity if session_hash is not None else None
    await async_check_completion_ownership(
        robot, cancel_event, allow_active_cleaning, ended_identity
    )
    try:
        records = await async_unless_cancelled(
            reader(session_hash=session_hash), cancel_event
        )
    except MaticError as err:
        _LOGGER.debug("Native Matic history unavailable (%s)", type(err).__name__)
        records = ()
    await async_check_completion_ownership(
        robot, cancel_event, allow_active_cleaning, ended_identity
    )
    return records


async def async_check_completion_ownership(
    robot: RobotPort,
    cancel_event: asyncio.Event | None,
    allow_active_cleaning: bool,
    ended_identity: Callable[[], Awaitable[bytes | None]] | None,
) -> None:
    """Abort history verification if cancellation or a new task takes over.

    ``ended_identity`` is given only when the dispatched session's own record
    is required. Then a vacuum that still shows a cleaning or paused task the
    firmware has already ended is not a takeover: the robot must report no
    active session, and history matching still rejects any other session.
    """
    if cancel_event is not None and cancel_event.is_set():
        raise PlanCancelledError
    state = robot.observed()
    if (
        allow_active_cleaning
        or state is None
        or state.activity not in {RobotActivity.CLEANING, RobotActivity.PAUSED}
    ):
        return
    if ended_identity is not None:
        identity = await ended_identity()
        if cancel_event is not None and cancel_event.is_set():
            raise PlanCancelledError
        if identity == b"":
            return
    raise RoomTakenOverError(
        "Another cleaning task started while completion was being verified"
    )
