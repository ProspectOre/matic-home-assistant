"""A mopping robot that runs out of water in the middle of a clean.

The codes are the ones a robot reported when it ran dry while mopping: error
220 when the water ran out, 104 and 301 on the drive to the sink, 300 alone
while it waited to be refilled, and 119 set the whole time. Once refilled it
went back to the room it was cleaning. The simulated robot stays in its
cleaning phase throughout.
"""

from __future__ import annotations

from .hermes_sim import Phase, SimulatedRobot

TO_SINK = (104, 119, 212, 301)
AT_SINK = (119, 212, 300)
WATER_UNAVAILABLE = 220


def _serve(robot: SimulatedRobot, states: tuple[int, ...], area: str) -> None:
    assert robot.phase is Phase.CLEANING
    robot.state_codes = states
    robot.current_area = area
    robot.set_errors(WATER_UNAVAILABLE)


def run_dry(robot: SimulatedRobot, sink_room: str) -> None:
    """Leave the room for the sink, keeping the clean."""
    _serve(robot, TO_SINK, sink_room)


def wait_at_sink(robot: SimulatedRobot, sink_room: str) -> None:
    """Wait at the sink until someone refills the tank."""
    _serve(robot, AT_SINK, sink_room)


def refill(robot: SimulatedRobot, room: str) -> None:
    """Take the refill and go back to cleaning ``room``."""
    robot.state_codes = ()
    robot.current_area = room
    robot.set_errors()
