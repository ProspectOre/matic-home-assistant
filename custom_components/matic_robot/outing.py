"""What the robot did since it left its dock."""

from __future__ import annotations

from enum import StrEnum
from time import monotonic

from .client import CLEAN_ENDED, RobotOperationalState
from .photo_tour_state import parked

# Every recorded drive home from a clean reported 105 within 8 seconds.
HOMEWARD_REPORT_SECONDS = 10.0


class Errand(StrEnum):
    """The last thing the robot was out for."""

    CLEAN = "clean"
    SINK = "sink"
    VISIT = "visit"


class Outing:
    """Follow the robot from its dock and back, whoever sent it.

    It reads what the robot reports, so an errand started in the Matic app, by
    a schedule or by the robot itself counts like one from Home Assistant.
    """

    def __init__(self) -> None:
        self._errand: Errand | None = None
        self._seen_docked = False
        # When the current drive began, if it may lead away from the dock.
        self._outbound_since: float | None = None

    def arrived(self, destination: str) -> None:
        """Note that the robot reached a place Home Assistant sent it to."""
        self._errand = Errand.SINK if destination == "sink" else Errand.VISIT
        # This drive is accounted for.
        self._outbound_since = None

    def observe(self, state: RobotOperationalState) -> None:
        """Take one report from the robot."""
        visited = self._ended_a_visit(state)
        if state.is_charging and not state.recharge_and_resume:
            # A finished clean can leave its task flag on at the dock.
            self._errand = None
            self._seen_docked = True
        elif state.cleaning:
            self._errand = Errand.CLEAN
        elif state.waiting_for_refill:
            self._errand = Errand.SINK
        elif visited or (self._errand is None and self._seen_docked and parked(state)):
            # It drove somewhere, or left its dock and stands somewhere without
            # having cleaned. Not seen docked, it may have stopped in a clean.
            self._errand = Errand.VISIT

    def _ended_a_visit(self, state: RobotOperationalState) -> bool:
        """Return whether a drive that didn't lead home just ended parked.

        One too short for the robot to have said that it goes home can be a
        drive home that somebody stopped.
        """
        if state.cleaning or state.paused or CLEAN_ENDED in state.state_codes:
            self._outbound_since = None
            return False
        if state.returning and not parked(state):
            if self._outbound_since is None:
                self._outbound_since = monotonic()
            return False
        since, self._outbound_since = self._outbound_since, None
        return (
            since is not None
            and parked(state)
            and monotonic() - since > HOMEWARD_REPORT_SECONDS
        )

    def returning_from(self, state: RobotOperationalState) -> Errand | None:
        """Return what a robot that drives home comes from, or None if unknown.

        The robot may be sent elsewhere before it docks, and says 105 only on
        its way home. Nobody recorded the drive home from the sink without a
        clean, so that one needs no 105: a trip the Matic app sends from the
        sink straight to a room reads as the way home.
        """
        if (
            self._errand is not Errand.SINK
            and not state.cleaning
            and CLEAN_ENDED not in state.state_codes
        ):
            return None
        return self._errand
