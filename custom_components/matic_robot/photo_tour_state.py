"""What the robot's reported state says about a photo check's hold on it."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime

from .client import RobotOperationalState, room_name_key

# The robot reports this code while it waits at a Go to room destination,
# and starts a ten-minute countdown to dock on its own.
PARKED_STATE_CODE = 109


def parked(state: RobotOperationalState) -> bool:
    return PARKED_STATE_CODE in state.state_codes


def busy(state: RobotOperationalState) -> bool:
    """Return whether the robot has a task that a tour would interrupt.

    The robot reports returning (104) during every Go to room trip, so that
    flag only counts while it isn't parked.
    """
    return state.cleaning or state.paused or (state.returning and not parked(state))


@dataclass(slots=True)
class TourObservations:
    """Track the starting location, departures and unanswered snaps for one trip."""

    start: RobotOperationalState
    set_out: bool = False
    unanswered: list[datetime] = field(default_factory=list)

    def may_visit(self, state: RobotOperationalState, arrivals: list[str]) -> bool:
        """Check control just before every drive, including the first."""
        if arrivals:
            return left_parked(state, arrivals[-1])
        return not self.set_out and at_origin(state, self.start)

    def observe(self, state: RobotOperationalState) -> None:
        """A whole trip can fall between polls. Keep any evidence of departure."""
        self.set_out |= not at_origin(state, self.start)

    def never_left(self, state: RobotOperationalState) -> bool:
        """A second drive needs a confirmed starting place after a miss."""
        return (
            not self.set_out
            and at_origin(state, self.start)
            and (state.is_charging or _area(state.current_area) is not None)
        )

    def is_late(self, captured_at: datetime) -> bool:
        """An older snap ends halfway to the next, allowing for clock skew."""
        if len(self.unanswered) < 2:
            return False
        earlier, latest = self.unanswered[-2:]
        return captured_at < earlier + (latest - earlier) / 2


def at_origin(
    state: RobotOperationalState, start: RobotOperationalState | None
) -> bool:
    """Require the same idle state and place as before the schedule read.

    The last known room can still be named on the dock. Parking in that
    room, leaving a stop or docking are each evidence of another task.
    """
    if start is None or busy(state):
        return False
    if start.is_charging or state.is_charging:
        return start.is_charging and state.is_charging
    if parked(start) or parked(state):
        return parked(start) and left_parked(state, start.current_area)
    # Stop can clear the area. An idle robot still accepts a first drive
    # without a room name. A parked arrival always needs a named room.
    return _area(state.current_area) == _area(start.current_area)


def arrived_at(state: RobotOperationalState, room: str) -> bool:
    """Require a parked state whose reported area names the requested room."""
    return left_parked(state, room)


def left_parked(state: RobotOperationalState, area: str | None) -> bool:
    """Return whether the robot still waits, with no task, where it arrived.

    A clean paused near a room can also report 109, and so does a Go to room
    someone else sent once it arrives, but in another area.
    """
    return (
        parked(state)
        and not (state.is_charging or state.cleaning or state.paused)
        and same_area(state.current_area, area)
    )


def _area(name: str | None) -> str | None:
    key = room_name_key(name)
    return None if key in {"unknown", "unavailable"} else key


def same_area(first: str | None, second: str | None) -> bool:
    """Missing names cannot prove the robot waited in the same place."""
    key = _area(first)
    return key is not None and key == _area(second)
