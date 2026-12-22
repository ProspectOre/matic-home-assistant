"""Tell a warning the robot carries around from an error that stopped it."""

from __future__ import annotations

from dataclasses import replace

from .models import OBSERVED_ERROR_NAMES, RobotOperationalState


class StandingErrors:
    """Track the unnamed error codes a robot already reports on its dock.

    Firmware v189.8 kept code 323 on the dock and through a clean. Off the
    dock such a code made an idle robot read as failed, so a stopped robot was
    not sent home. Two docked reports in a row make a code standing. Only a
    docked report without it ends that, because the robot can drop the code for
    a moment on the floor. Codes with a known meaning never stand.
    """

    def __init__(self) -> None:
        self._standing: frozenset[int] = frozenset()
        self._docked: frozenset[int] = frozenset()

    def observe(self, state: RobotOperationalState) -> RobotOperationalState:
        """Record one report and return it with its standing codes marked."""
        if state.is_charging:
            codes = frozenset(state.error_codes) - OBSERVED_ERROR_NAMES.keys()
            self._standing = codes & (self._docked | self._standing)
            self._docked = codes
        else:
            self._docked = frozenset()
        if not self._standing:
            return state
        # Marked even when this report lacks the code: Home Assistant shows
        # error codes from its last health sample beside newer reports.
        return replace(state, standing_error_codes=self._standing)
