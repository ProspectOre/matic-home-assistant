"""Keep a drive to the dock from reading as idle while the robot waits."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace
from time import monotonic

from .models import RobotOperationalState

# On firmware v189.8 a robot on its way home reported 104 and 105, stood in
# front of its dock for two minutes with 105 alone, then drove on. The Matic
# app said "Docking" throughout.
CLEAN_ENDED = 105
_COUNTDOWN = 223
# Without a clean, parked (109), a stop's countdown and pauses are not that wait.
_STAYING_PUT = frozenset({109, 120, 200, _COUNTDOWN, 302})
# A robot that never drives on reads as idle again, so it can be sent home.
_LONGEST_WAIT_SECONDS = 300.0


def _heads_home(state: RobotOperationalState) -> bool:
    """Return whether the codes fit a robot between two drives home.

    After a clean that finished by itself, a robot kept its task flag and the
    countdown beside 105 on the way home, and dropped 104 for up to 21 seconds
    at a time. When it went back to cleaning, 105 and the countdown went too.
    """
    staying = _STAYING_PUT.intersection(state.state_codes)
    return (
        CLEAN_ENDED in state.state_codes
        and staying == ({_COUNTDOWN} if state.cleaning else set())
        and not state.is_charging
        and not state.blocking_error_codes
    )


class PausedReturns:
    """Remember a return the robot interrupted without ending it."""

    def __init__(self, clock: Callable[[], float] = monotonic) -> None:
        self._clock = clock
        self._last_driving: float | None = None

    def observe(self, state: RobotOperationalState) -> RobotOperationalState:
        """Record one report and return it, still returning during a wait."""
        if not _heads_home(state):
            self._last_driving = None
            return state
        if state.returning:
            self._last_driving = self._clock()
            return state
        if (
            self._last_driving is None
            or self._clock() - self._last_driving > _LONGEST_WAIT_SECONDS
        ):
            return state
        return replace(state, returning=True)
