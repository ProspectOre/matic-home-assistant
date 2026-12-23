"""How the simulated robot changes its schedules when it is sent an edit."""

from __future__ import annotations

from typing import TYPE_CHECKING

from .sim_mission import bytes_field

if TYPE_CHECKING:
    from .hermes_sim import SimulatedRobot

_REMOVE, _TOGGLE = 0x1A, 0x22
_ON, _OFF = bytes_field(8, b""), bytes_field(9, b"")


def edit_schedule(robot: SimulatedRobot, payload: bytes) -> None:
    """Remove (field 3) or flip (field 4) the schedule under the sent key."""
    if robot.ignore_schedule_edits:
        return
    tag, length, key = payload[0], payload[1], payload[2:]
    assert tag in (_REMOVE, _TOGGLE) and length == len(key)
    kept = []
    for stored, value in robot.entries("schedule_events") or []:
        if stored == key:
            if tag == _REMOVE:
                continue
            old, new = (_ON, _OFF) if _ON in value else (_OFF, _ON)
            value = value.replace(old, new)
        kept.append((stored, value))
    robot.set_native_schedules(kept)
