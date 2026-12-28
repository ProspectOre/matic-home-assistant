"""Send a command at most once, and trust only what the robot shows after it."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import TYPE_CHECKING, Final

from .exceptions import MaticError
from .models import PARKED, RobotActivity
from .readback import async_confirm_readback

if TYPE_CHECKING:
    from .hermes_commands import HermesCommands

READBACK_TIMEOUT_SECONDS = 20.0
READBACK_INTERVAL_SECONDS = 1.0

EXPLORING: Final = 103
NAVIGATING: Final = 104
LABELING_ROOMS: Final = 117
CLEARING_MAP: Final = 118
_BUSY_CODES = frozenset({EXPLORING, LABELING_ROOMS, CLEARING_MAP})
IDLE_ACTIVITIES: Final = frozenset(
    {
        RobotActivity.CHARGING,
        RobotActivity.DOCKED,
        RobotActivity.ERROR,
        RobotActivity.READY,
    }
)


class RobotBusyError(MaticError):
    """The robot is cleaning, driving, mapping or updating, so nothing was sent."""


async def async_require_idle(client: HermesCommands) -> None:
    """Refuse a robot whose work a command would interrupt.

    An error is no reason to refuse, because the command may be what clears it.
    A robot that charges to go on with its clean still has that clean. One that
    waits where Go to room parked it still reports that drive, but is idle.
    """
    state = await client.async_get_state()
    driving = NAVIGATING in state.state_codes and PARKED not in state.state_codes
    if (
        state.activity not in IDLE_ACTIVITIES
        or driving
        or state.returning
        or state.recharge_and_resume
        or not _BUSY_CODES.isdisjoint(state.state_codes)
    ):
        raise RobotBusyError("The robot is cleaning, driving or mapping")


async def async_send_once(
    client: HermesCommands,
    channel: str,
    payload: bytes,
    shown: Callable[[], Awaitable[bool]],
    failure: str,
    before_send: Callable[[], Awaitable[None]] | None = None,
    *,
    ends_answers: bool = False,
) -> None:
    """Send one command at most once, then wait for the robot to show it.

    With ``ends_answers``, a robot that took the command and then stops
    answering shows it too. After a send that failed, silence proves nothing.
    """
    attempted = False
    taken = False

    def on_attempted() -> None:
        nonlocal attempted
        attempted = True

    try:
        await client._connection._async_send_channel_payload(
            channel, payload, on_attempted=on_attempted, before_send=before_send
        )
        taken = True
    except MaticError:
        # From here on only the robot can tell whether it got the command.
        if not attempted:
            raise

    async def seen() -> bool:
        try:
            return await shown()
        except MaticError:
            if ends_answers and taken:
                return True
            raise

    await async_confirm_readback(
        seen,
        within=READBACK_TIMEOUT_SECONDS,
        interval=READBACK_INTERVAL_SECONDS,
        failure=failure,
    )
