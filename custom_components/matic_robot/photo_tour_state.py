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

    origin: str | None = None
    parked_origin: str | None = None
    set_out: bool = False
    unanswered: list[datetime] = field(default_factory=list)
    _started: bool = False

    def may_visit(self, state: RobotOperationalState, arrivals: list[str]) -> bool:
        """Check control again just before each drive, including after a miss."""
        if arrivals:
            return left_parked(state, arrivals[-1])
        if self._started:
            return self.never_left(state)
        if busy(state) or (
            self.parked_origin is not None
            and not left_parked(state, self.parked_origin)
        ):
            return False
        self._started = True
        self.origin = state.current_area or self.origin
        if parked(state):
            self.parked_origin = state.current_area
        return True

    def observe(self, state: RobotOperationalState) -> None:
        """A different parked location also proves departure between polls."""
        self.set_out |= not (
            state.is_charging or left_parked(state, self.parked_origin)
        )

    def never_left(self, state: RobotOperationalState) -> bool:
        """Only retry from the original area or a dock the robot never left."""
        area = None if self.set_out else self.parked_origin
        return not taken_over(state, area, set_out=self.set_out) and (
            state.is_charging or same_area(state.current_area, self.origin)
        )

    def is_late(self, captured_at: datetime) -> bool:
        """An older snap ends halfway to the next, allowing for clock skew."""
        if len(self.unanswered) < 2:
            return False
        earlier, latest = self.unanswered[-2:]
        return captured_at < earlier + (latest - earlier) / 2


def taken_over(
    state: RobotOperationalState, area: str | None, *, set_out: bool
) -> bool:
    """Refuse a new task when the robot left the check's last known stop.

    A whole trip can fall between polls. A new parked location is evidence
    on its own, even if no sample ever showed the robot driving.
    """
    return (
        busy(state)
        or ((set_out or area is not None) and state.is_charging)
        or (parked(state) and not left_parked(state, area))
    )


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
        and not (state.cleaning or state.paused)
        and same_area(state.current_area, area)
    )


def same_area(first: str | None, second: str | None) -> bool:
    """Compare known room names using the firmware's canonical area rules."""
    first_key = room_name_key(first)
    second_key = room_name_key(second)
    return (
        first_key is not None
        and second_key is not None
        and first_key not in {"unknown", "unavailable"}
        and second_key not in {"unknown", "unavailable"}
        and first_key == second_key
    )
