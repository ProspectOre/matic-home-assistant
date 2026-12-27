"""A bag that fills up in the middle of a clean.

The codes are the ones a robot reported around a paused clean (issue 246): 109,
200 and 119 with error 206, then 206 and 207 with the lid open, then cleaning
again with no error. A robot watched through a bag change on December 26, 2026
kept 206 with the new bag in and the lid closed until its clean was resumed.
A second robot's plan went through a full bag the same way,
seen only as Home Assistant's own states: paused, bag full, resumed, bag clear.
"""

from __future__ import annotations

from .hermes_sim import Phase, SimulatedRobot

BAG_FULL = 206
LID_OPEN = 207


def fill_bag(robot: SimulatedRobot) -> None:
    """Stop where it is on a full bag, keeping the clean."""
    robot.set_errors(BAG_FULL)
    robot._set_phase(Phase.PAUSED)


def lose_task_flag(robot: SimulatedRobot) -> None:
    """Drop 119 from the pause; no recording shows this."""
    robot.state_codes = (109, 200)
    robot._refresh_state()


def pause_on_dock(robot: SimulatedRobot) -> None:
    """Wait on the dock with the clean kept."""
    robot.state_codes = (106, 200, 119)
    robot._set_phase(Phase.PAUSED)


def leave_dock_pause(robot: SimulatedRobot) -> None:
    """Report the plain pause again, so a Resume can start the robot."""
    robot.state_codes = ()
    robot._refresh_state()


def open_lid(robot: SimulatedRobot) -> None:
    robot.set_errors(BAG_FULL, LID_OPEN)


def replace_bag(robot: SimulatedRobot) -> None:
    """Take the new bag, lid closed, and stay where it is, still reporting it full."""
    robot.set_errors(BAG_FULL)


def carry_on(robot: SimulatedRobot) -> None:
    """Go back to cleaning, on its own or resumed in the Matic app."""
    robot.set_errors()
    robot.state_codes = ()
    robot._set_phase(Phase.CLEANING)
