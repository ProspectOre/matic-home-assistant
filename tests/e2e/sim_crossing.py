"""A simulated robot that drives through rooms on its way to the next one."""

from __future__ import annotations

from .hermes_sim import Phase, SimulatedRobot

# Real cleans name the room crossed and leave the cleaning phase out.
_ON_THE_WAY = (101, 119, 209, 212)


class CrossingRobot(SimulatedRobot):
    """Starts each clean on its way through ``crosses``, if set."""

    crosses: str | None = None

    def drive_through(self, area: str) -> None:
        """Report ``area`` on the way to the room next in the queue."""
        self.state_codes = _ON_THE_WAY
        self.set_current_area(area)

    def _set_phase(self, phase: Phase) -> None:
        self.state_codes = ()
        if phase is Phase.CLEANING and self.crosses is not None:
            self.state_codes = _ON_THE_WAY
            self.current_area = self.crosses
        super()._set_phase(phase)

    def reach(self, area: str) -> None:
        """Begin cleaning ``area``."""
        self.crosses = None
        self.state_codes = ()
        self.set_current_area(area)
