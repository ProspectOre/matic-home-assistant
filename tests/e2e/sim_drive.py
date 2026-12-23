"""A simulated robot whose trips to a room or a spot take time."""

from __future__ import annotations

from .hermes_sim import Phase, SimulatedRobot
from .sim_mission import Navigation

# Seen on a robot sent to a spot: "navigating" on the way, then these once it
# stood there. It named the room with an article, as in "the Dining Room".
_DRIVING = (104,)
_ARRIVED = (109, 212)


class DrivingRobot(SimulatedRobot):
    """Drives until ``finish_drive`` once ``hold_drive`` is called."""

    _holding = False
    _drive: Navigation | None = None

    def hold_drive(self) -> None:
        """Make the next trip last until ``finish_drive``."""
        self._holding = True

    def finish_drive(self) -> None:
        """Arrive where the held trip was going."""
        assert self._drive is not None
        navigation, self._drive = self._drive, None
        super()._navigate(navigation)
        if self.current_area is not None:
            self.current_area = f"the {self.current_area}"
        self.state_codes = _ARRIVED
        self._refresh_state()

    def _navigate(self, navigation: Navigation) -> None:
        if not self._holding:
            super()._navigate(navigation)
            return
        self._holding = False
        self._drive = navigation
        self.state_codes = _DRIVING
        self._refresh_state()

    def _set_phase(self, phase: Phase) -> None:
        self.state_codes = ()
        super()._set_phase(phase)
