"""What the robot's reported state says about a photo check's hold on it."""

from __future__ import annotations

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


def free(state: RobotOperationalState, arrivals: list[str]) -> bool:
    """Return whether the robot is still where the check found or left it."""
    return left_parked(state, arrivals[-1]) if arrivals else not busy(state)


def never_left(state: RobotOperationalState, origin: str | None) -> bool:
    """Return whether a robot that reached no stop is still where it started.

    One parked anywhere else may have been sent there by someone else.
    """
    return not busy(state) and (
        state.is_charging or same_area(state.current_area, origin)
    )


def taken_over(
    state: RobotOperationalState, area: str | None, *, set_out: bool
) -> bool:
    """Return whether a robot a check has let go of was given something else.

    ``area`` is the last one the check reached. A robot that set out is parked
    there; one that is driving, home again or parked elsewhere was sent there
    by someone else.
    """
    return busy(state) or (
        set_out
        and (state.is_charging or (parked(state) and not left_parked(state, area)))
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
