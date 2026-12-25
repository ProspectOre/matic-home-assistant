"""A lid opened in the middle of a clean.

Recorded on a robot on December 24, 2026, in the first room of a plan run. It
cleaned with 101, 119, 212 and 131. With the lid open it stood still, kept 101,
119 and 212, dropped 131 and sent error 207. Fifty-two seconds later the lid was
closed: 207 went, 131 came back within a second and it cleaned on by itself.
"""

from __future__ import annotations

from .hermes_sim import SimulatedRobot

LID_OPEN = 207


def clean_edges(robot: SimulatedRobot) -> None:
    robot.state_codes = (101, 119, 212, 131)
    robot.set_errors()


def open_lid(robot: SimulatedRobot) -> None:
    robot.state_codes = (101, 119, 212)
    robot.set_errors(LID_OPEN)


def lose_task_flag(robot: SimulatedRobot) -> None:
    """Drop 119 with the lid open; no recording shows this."""
    robot.state_codes = (101, 212)
    robot.set_errors(LID_OPEN)


def leave_recording(robot: SimulatedRobot) -> None:
    """Report the simulator's own codes again, so the clean can go on and end."""
    robot.state_codes = ()
    robot.set_errors()
