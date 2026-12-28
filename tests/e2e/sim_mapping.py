"""How the simulated robot maps floors, finds itself and labels rooms.

The messages have the shapes the robot's app builds and reads. None has been
recorded from a robot.
"""

from __future__ import annotations

from dataclasses import replace
from typing import TYPE_CHECKING, Any

from .sim_mission import SimFloor, displayed_mission, read_fields, read_uuid

if TYPE_CHECKING:
    from .hermes_sim import SimulatedRobot

EXPLORING = 103
LABELING_ROOMS = 117


def stand_on(
    robot: SimulatedRobot,
    active: SimFloor | None,
    *,
    shown: SimFloor | None = None,
    explored: bool = True,
) -> None:
    """Put the robot on a floor, or where it knows none, beside its saved maps."""
    robot.set_collection(
        "displayed_mission",
        [
            (
                b"current",
                displayed_mission(
                    robot._mapped_floors, active, shown=shown, explored=explored
                ),
            )
        ],
    )


def apply_mapping(robot: SimulatedRobot, channel: str, payload: bytes) -> bool:
    """Act on one of these commands; return whether it was one."""
    fields = {number: value for number, _, value in read_fields(payload)}
    if channel == "floor_command":
        # The robot keeps the map it makes next; nothing shows that it does.
        return 1 in fields
    if channel == "build_regions":
        assert robot.floor is not None
        partition = fields[2]
        assert isinstance(partition, bytes)
        robot.floor = replace(robot.floor, partition_id=read_uuid(partition))
        robot._mapped_floors = tuple(
            robot.floor if floor.mission_id == robot.floor.mission_id else floor
            for floor in robot._mapped_floors
        )
        robot._refresh_plan()
        robot.state_codes = (LABELING_ROOMS,)
        robot._refresh_state()
        return True
    task = fields.get(15)
    if channel != "user_command" or not isinstance(task, bytes):
        return False
    work: Any = {number: value for number, _, value in read_fields(task)}.get(1)
    steps = {number for number, _, _ in read_fields(work)} if work else set()
    if 5 in steps:
        robot.state_codes = (EXPLORING,)
    elif 4 in steps and robot.state_codes == (EXPLORING,):
        # Stop ends the mapping where the robot stands.
        robot.state_codes = ()
    else:
        return False
    robot._refresh_state()
    return True
