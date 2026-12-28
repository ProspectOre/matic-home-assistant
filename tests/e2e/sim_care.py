"""How the simulated robot updates, restarts, plays music and asks about its brush.

The messages have the shapes the robot's app builds and reads. None has been
recorded from a robot.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from .sim_mission import bytes_field, read_fields, varint_field

if TYPE_CHECKING:
    from .hermes_sim import SimulatedRobot

UPDATE_IDLE = bytes_field(1, b"")
UPDATE_FAILED = bytes_field(4, b"")


def update_available(release: str = "v200.1") -> bytes:
    """Encode an update that waits, with the release's name."""
    return bytes_field(6, bytes_field(2, bytes_field(1, release.encode())))


def update_progress(total: int, received: int) -> bytes:
    """Encode an update of which ``received`` bytes have arrived."""
    return bytes_field(3, varint_field(1, total) + varint_field(2, received))


@dataclass
class SimCare:
    """What the robot reports beside its cleaning."""

    # The field of the question: 1 asks for a clean brush roll, 2 how it was.
    question: int | None = None
    holiday: bool = False
    # Take commands without acting on them.
    ignore: bool = False

    def state(self) -> bytes:
        """Encode the items of the robot's state that belong to these."""
        items = b""
        if self.question is not None:
            question = bytes_field(self.question, b"")
            items += bytes_field(18, bytes_field(16, question))
        if self.holiday:
            items += bytes_field(18, bytes_field(27, varint_field(1, 1)))
        return items


def apply_care(robot: SimulatedRobot, channel: str, payload: bytes) -> bool:
    """Act on one of these commands; return whether it was one."""
    if channel not in (
        "update_command",
        "reboot_command",
        "jukebox_command",
        "sweeper_maintenance_command",
    ):
        return False
    if robot.care.ignore:
        return True
    fields = {number: value for number, _, value in read_fields(payload)}
    if channel == "update_command":
        assert fields == {1: b""}
        robot.set_property("update_state", update_progress(200, 0))
    elif channel == "reboot_command":
        assert fields == {1: b""}
        robot.state_codes = (116,)
        robot._refresh_state()
    elif channel == "jukebox_command":
        robot.set_collection("jukebox_state", [(b"", payload)])
    else:
        # The robot asks how the brush roll was once it is clean.
        robot.care.question = 2 if 1 in fields else None
        robot._refresh_state()
    return True
