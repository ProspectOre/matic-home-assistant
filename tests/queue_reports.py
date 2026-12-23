"""State reports that tell the client which queued room the robot is on."""

from __future__ import annotations

from dataclasses import replace

from custom_components.matic_robot.client import queue_progress
from custom_components.matic_robot.client.models import RobotOperationalState
from custom_components.matic_robot.client.queue_progress import QueueProgress

CLEANING_PHASE = 130


def report(
    area: str | None = None, *, phase: bool = False, **flags: bool
) -> RobotOperationalState:
    """One report of a robot cleaning in ``area``, or in the state ``flags`` name."""
    state = RobotOperationalState(
        battery_percentage=80,
        state_codes=(CLEANING_PHASE,) if phase else (),
        error_codes=(),
        charging_idle=False,
        charging=False,
        low_charge=False,
        paused=False,
        cleaning=False,
        returning=False,
        current_area=area,
    )
    return replace(state, **(flags or {"cleaning": True}))


def room_reached(progress: QueueProgress, identity: bytes, area: str | None) -> None:
    """Report a phase in ``area`` for long enough to count as cleaning there."""
    progress.observe(report(area, phase=True))
    progress.identify(identity)
    if progress._stay is not None:
        progress._stay.phase = True
        progress._stay.since -= queue_progress.SETTLED_SECONDS
    progress.identify(identity)
