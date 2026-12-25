"""Credit for rooms the robot cleaned before its queue changed.

When its queue changes, the robot's record of the clean keeps only the rooms on
the last list it was sent. A room it finished before that is in no record. It
counts as cleaned when Home Assistant saw the robot clean there and then move
on to the next room by itself.

To credit only what the robot's own record names, make `cleaned_before_change`
return False.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from .client import CleaningSession, FinishedRooms, Room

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


def cleaned_before_change(session: CleaningSession, room_name: str) -> bool:
    """Return whether a room the run noted counts, going by the clean's record.

    A room the record names is judged by the record alone.
    """
    named = {name.strip().casefold() for name in session.rooms}
    return bool(named) and room_name.strip().casefold() not in named
