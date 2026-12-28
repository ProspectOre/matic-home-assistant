"""Where the robot is driving, and what it comes home from.

The robot reports the same returning state on the way to a room or a spot as
on the way to its dock, so only the sender knows which trip it is.
"""

from __future__ import annotations

from collections.abc import Callable
from time import monotonic

from homeassistant.core import callback

from .client import RobotOperationalState, mapping_stage
from .outing import Outing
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
        self._outing = Outing()
        self._departed = False
        self._departs_by = 0.0

    @property
    def going_to(self) -> str | None:
        """Return the kind of place the robot is driving to, or None."""
        if not self._driving():
            return None
        if self.destination.value is None and self._state().heading_to_sink:
            # The one destination the robot names itself, whoever sent it.
            return "sink"
        return self.destination.value

    @property
    def returning_from(self) -> str | None:
        """Return what the robot drives home from, or None."""
        if not self._driving() or self.going_to is not None:
            return None
        errand = self._outing.returning_from(self._state())
        return None if errand is None else errand.value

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
        state = self._state()
        if self._departed:
            if not self._driving():
                if self.destination.value is not None and _arrived(state):
                    self._outing.arrived(self.destination.value)
                self.end()
        elif monotonic() > self._departs_by:
            self.end()
        else:
            self._departed = self._driving()
        self._outing.observe(state)

    def _driving(self) -> bool:
        # A robot that maps drives around, but no longer to a place.
        state = self._state()
        mapping = mapping_stage(state, None) == "mapping"
        return state.returning and not parked(state) and not mapping


def _arrived(state: RobotOperationalState) -> bool:
    """Return whether a robot that stopped driving got where it was going."""
    return not state.paused and state.asks_only_for_care
