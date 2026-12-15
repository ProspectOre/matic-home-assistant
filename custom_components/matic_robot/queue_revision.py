"""Tie a panel queue change to the exact run and floor that supplied its rows."""

from hashlib import sha256

from .client import FloorPlan
from .plan_model import plan_floor_token
from .plan_records import RecoveryCheckpoint


def queue_revision(
    serial: str,
    floor: FloorPlan,
    run: str | None,
    tag: str,
    checkpoint: RecoveryCheckpoint | None = None,
) -> str:
    """A native queue additionally binds the active robot session."""
    # A waiting area can become a running mission without a new run ID.
    # Ignore unrelated telemetry so it cannot invalidate a displayed action.
    generation = (
        None
        if checkpoint is None
        else (
            checkpoint.leg_index,
            checkpoint.phase,
            checkpoint.entries,
            checkpoint.rooms,
            sorted(checkpoint.completed_room_ids),
            checkpoint.stop_intent,
        )
    )
    scope = (str(serial), plan_floor_token(floor), run, tag, generation)
    return ("r" if tag else "p") + sha256(repr(scope).encode()).hexdigest()
