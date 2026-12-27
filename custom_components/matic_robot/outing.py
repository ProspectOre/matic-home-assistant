"""What the robot did since it left its dock."""

from __future__ import annotations

from enum import StrEnum

from .client import CLEAN_ENDED, RobotOperationalState
from .photo_tour_state import parked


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

    def arrived(self, destination: str) -> None:
        """Note that the robot reached a place Home Assistant sent it to."""
        self._errand = Errand.SINK if destination == "sink" else Errand.VISIT

    def observe(self, state: RobotOperationalState) -> None:
        """Take one report from the robot."""
        if state.is_charging and not state.recharge_and_resume:
            # A finished clean can leave its task flag on at the dock.
            self._errand = None
            self._seen_docked = True
        elif state.cleaning:
            self._errand = Errand.CLEAN
        elif state.waiting_for_refill:
            self._errand = Errand.SINK
        elif self._errand is None and self._seen_docked and parked(state):
            # It left its dock and stands somewhere without having cleaned.
            # Not seen docked, it may have stopped there in a clean.
            self._errand = Errand.VISIT

    def returning_from(self, state: RobotOperationalState) -> Errand | None:
        """Return what a robot that drives home comes from, or None if unknown.

        After a clean the robot may be sent elsewhere before it docks. Every
        recorded drive home from a clean reported it, so without that report
        this drive can be another trip.
        """
        if (
            self._errand is Errand.CLEAN
            and not state.cleaning
            and CLEAN_ENDED not in state.state_codes
        ):
            return None
        return self._errand
