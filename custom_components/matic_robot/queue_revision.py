"""Tie a panel queue change to the exact run and floor that supplied its rows."""

from hashlib import sha256

from .client import FloorPlan
from .plan_model import plan_floor_token


def queue_revision(serial: str, floor: FloorPlan, run: str | None, tag: str) -> str:
    """A native queue additionally binds the active robot session."""
    scope = (str(serial), plan_floor_token(floor), run, tag)
    return ("r" if tag else "p") + sha256(repr(scope).encode()).hexdigest()
