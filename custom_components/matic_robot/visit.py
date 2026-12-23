"""Where Home Assistant sent the robot, while it drives there.

The robot reports the same returning state on the way to a room or a spot as
on the way to its dock, so only the sender knows which trip it is.
"""

from __future__ import annotations

from collections.abc import Callable
from time import monotonic

from homeassistant.core import callback

from .client import RobotOperationalState
from .photo_tour_state import parked
from .stores import Store

# A robot sets off within seconds. One that drives home later than this
# without having been seen on its way is not on the trip that was sent.
DEPARTURE_SECONDS = 30.0


class Visit:
    """The robot's current trip to a place, from its command to its arrival."""

    def __init__(self, state: Callable[[], RobotOperationalState]) -> None:
        self.destination: Store[str | None] = Store(None)
        self._state = state
        self._departed = False
        self._departs_by = 0.0

    @property
    def going_to(self) -> str | None:
        """Return the kind of place the robot is driving to, or None."""
        return self.destination.value if self._driving() else None

    @callback
    def begin(self, destination: str) -> None:
        """Follow the trip of a navigation command the robot accepted."""
        self._departed = self._driving()
        self._departs_by = monotonic() + DEPARTURE_SECONDS
        self.destination.set(destination)

    @callback
    def end(self) -> None:
        """Forget the trip: the robot arrived or was sent home."""
        self.destination.set(None)

    @callback
    def async_state_changed(self) -> None:
        """End the trip once the robot stops driving or never set off."""
        if self._departed:
            if not self._driving():
                self.end()
        elif monotonic() > self._departs_by:
            self.end()
        else:
            self._departed = self._driving()

    def _driving(self) -> bool:
        state = self._state()
        return state.returning and not parked(state)
