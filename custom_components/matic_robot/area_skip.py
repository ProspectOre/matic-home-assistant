"""Skip the custom area a plan run is cleaning, and go on with the run.

An area is a native mission of its own, so skipping it while the robot cleans
it ends that mission with STOP. The skip is saved with the run before STOP is
sent, so a restart between the two still finds the area skipped. This STOP
is not the owner's Stop: it arms no stop fence, sends no DOCK and does not
cancel the run, which hands off to its next leg once the area's mission ends,
as it does after a natural end. The area gets no credit.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from typing import Protocol

from homeassistant.exceptions import HomeAssistantError

from .client import MaticError, QueueChangeError, native_session_hash
from .plan_model import AreaLeg, PlanLeg
from .plan_records import RecoveryCheckpoint
from .run_control import ManagedMotionReplacedError
from .run_machine import Run, RunPhase, RunProgress

_LOGGER = logging.getLogger(__name__)

# The phases in which the area leg's own mission has been sent.
_SENT = frozenset({RunPhase.STARTING, RunPhase.ACCEPTED})


@dataclass(eq=False, slots=True)
class RunningAreaSkip:
    """The owner's skip of one area leg, shared by that leg and the editor.

    ``lock`` is the run's checkpoint lock: the editor holds it while it saves
    a skip, and the leg takes it to decide the area's result, so a skip is
    either saved before that decision or refused.
    """

    leg_index: int
    lock: asyncio.Lock
    requested: asyncio.Event = field(default_factory=asyncio.Event)
    # False once the area's end decided its result.
    open: bool = True

    @classmethod
    def for_leg(cls, progress: RunProgress, leg_index: int) -> RunningAreaSkip:
        """Return the skip of area leg ``leg_index``, set if the run saved one."""
        skip = cls(leg_index, progress.lock)
        if leg_index in progress.run.skipped_area_legs:
            # Saved before a restart; its STOP may not have been sent.
            skip.requested.set()
        return skip

    async def async_settle(self) -> bool:
        """Close the area to skips and return whether it was skipped."""
        async with self.lock:
            self.open = False
            return self.requested.is_set()

    async def async_stop_when_skipped(
        self, stop: Callable[[], Awaitable[bool]]
    ) -> None:
        """Wait for the skip, then end the area's mission.

        A STOP the robot refused, or one the mission no longer needs, leaves
        the area to end on its own; it is still settled as skipped.
        """
        await self.requested.wait()
        try:
            if not await stop():
                _LOGGER.debug("The skipped area's mission had already ended")
        except (HomeAssistantError, MaticError, ManagedMotionReplacedError) as err:
            _LOGGER.warning(
                "Unable to stop the skipped Matic area (%s)", type(err).__name__
            )


def running_area_skip(
    skip: RunningAreaSkip | None, legs: Sequence[PlanLeg], run: Run, area_id: str
) -> RunningAreaSkip | None:
    """Return the skip of the area the run is on, or None if it names another.

    Raises QueueChangeError when that area can't be skipped: its mission is
    not sent yet (``area_starting``), it already ended or was skipped
    (``area_not_queued``), or no leg follows it (``last_area``).
    """
    index = run.leg_index
    leg = legs[index] if 0 <= index < len(legs) else None
    if not isinstance(leg, AreaLeg) or leg.area_id != area_id:
        return None
    if skip is None or skip.leg_index != index or run.phase not in _SENT:
        raise QueueChangeError("area_starting")
    if not skip.open or skip.requested.is_set():
        raise QueueChangeError("area_not_queued")
    if index + 1 >= len(legs):
        raise QueueChangeError("last_area")
    return skip


class RestartedRun(Protocol):
    """A run restart recovery found, at the leg it stopped in."""

    @property
    def checkpoint(self) -> RecoveryCheckpoint: ...

    @property
    def restarted(self) -> Run: ...


class SessionKeys(Protocol):
    """Reads the robot's retained history keys."""

    async def async_get_cleaning_session_keys(self) -> frozenset[bytes]: ...


async def async_skipped_area_ended(
    identity: bytes, client: SessionKeys, recovery: RestartedRun
) -> bool:
    """Whether a restarted run's skipped area ended with nothing else run since.

    The area's STOP can end its mission while Home Assistant is down. The run
    goes on only if the robot's history holds nothing new since the area was
    sent but the area's own record, so no other clean ran in between. An area
    sent as the run's first leg kept no history to compare with.
    """
    checkpoint, run = recovery.checkpoint, recovery.restarted
    baseline, session_hash = checkpoint.history_baseline, checkpoint.session_hash
    if (
        identity != b""
        or run.phase is not RunPhase.ACCEPTED
        or run.leg_index not in run.skipped_area_legs
        or not isinstance(baseline, list)
        or session_hash is None
    ):
        return False
    return all(
        hashlib.sha256(key).hexdigest() in baseline
        or native_session_hash(key) == session_hash
        for key in await client.async_get_cleaning_session_keys()
    )
