"""Which rooms can receive credit for a mission that ended early."""

from collections.abc import Collection, Sequence

from .plan_model import CleaningRoom


def withheld_room_ids(
    skipped: Collection[str],
    leg: Sequence[CleaningRoom],
    started: Collection[str] | None,
) -> set[str]:
    """Return the leg's rooms the run kept the robot from.

    The owner's skips, and on a mission ending early, a Smart Stop or a STOP,
    each room not in ``started``: the robot dropped those from its mission.
    ``started`` is None while the mission is not ending early.
    """
    withheld = set(skipped)
    if started is not None:
        withheld |= {room.room_id for room in leg} - set(started)
    return withheld
