"""Credit for rooms the robot cleaned before its queue changed.

When its queue changes, the robot's record of the clean keeps only the rooms on
the last list it was sent. A room it finished before that is in no record. It
counts as cleaned when Home Assistant saw the robot clean there and then move
on to the next room by itself.

To credit only what the robot's own record names, make `observed_credit`
return an empty dict.
"""

from __future__ import annotations

from collections.abc import Collection, Sequence
from typing import TYPE_CHECKING

from .client import CleaningSession, FinishedRooms, Room
from .plan_model import CleaningRoom

if TYPE_CHECKING:
    from .plan_repository import PlanRepository


def finished_room_recorder(
    repository: PlanRepository, serial_number: str
) -> FinishedRooms:
    """Return what saves the rooms a run finished before its queue changes."""

    async def async_record(rooms: tuple[Room, ...]) -> None:
        def mutate() -> bool:
            run = repository.last_run(serial_number)
            if run is None or not run.running:
                return False
            cleaned = repository.draft_run(serial_number).setdefault(
                "cleaned_room_ids", []
            )
            cleaned.extend(room.id for room in rooms if room.id not in cleaned)
            return True

        await repository.async_mutate_and_save(serial_number, mutate)

    return async_record


def cleaned_room_ids(
    repository: PlanRepository, serial_number: str, run_id: str | None
) -> frozenset[str]:
    """Return the rooms this run finished before its queue changed."""
    run = repository.run_record(serial_number, run_id) if run_id is not None else None
    return run.cleaned_room_ids if run is not None else frozenset()


def observed_credit(
    session: CleaningSession, rooms: Sequence[CleaningRoom], room_ids: Collection[str]
) -> dict[str, tuple[str, int | None]]:
    """Credit the ``room_ids`` that the clean's own record doesn't name.

    A room the record names is judged by the record alone. The robot gave no
    time for the others, so their credit has no duration.
    """
    ended_at = session.ended_at
    assert isinstance(ended_at, str)
    named = {name.strip().casefold() for name in session.rooms}
    return {
        room.room_id: (ended_at, None)
        for room in rooms
        if room.room_id in room_ids and room.name.strip().casefold() not in named
    }
