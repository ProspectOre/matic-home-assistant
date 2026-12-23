"""Keep a drive to the dock from reading as idle while the robot waits."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace
from time import monotonic

from .models import RobotOperationalState

# On firmware v189.8 a robot on its way home reported 104 and 105, stood in
# front of its dock for two minutes with 105 alone, then drove on. The Matic
# app said "Docking" throughout.
_CLEAN_ENDED = 105
# Parked (109), a stop's countdown (223) and pauses are not that wait.
_STAYING_PUT = frozenset({109, 120, 200, 223, 302})
# A robot that never drives on reads as idle again, so it can be sent home.
_LONGEST_WAIT_SECONDS = 300.0


class PausedReturns:
    """Remember a return the robot interrupted without ending it."""

    def __init__(self, clock: Callable[[], float] = monotonic) -> None:
        self._clock = clock
        self._last_driving: float | None = None

    def observe(self, state: RobotOperationalState) -> RobotOperationalState:
        """Record one report and return it, still returning during a wait."""
        if (
            _CLEAN_ENDED not in state.state_codes
            or state.cleaning
            or state.is_charging
            or state.blocking_error_codes
            or not _STAYING_PUT.isdisjoint(state.state_codes)
        ):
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
