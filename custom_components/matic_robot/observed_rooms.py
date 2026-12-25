"""Credit for rooms the robot cleaned before its queue changed.

When its queue changes, the robot's record of the clean keeps only the rooms on
the last list it was sent. A room it finished before that is in no record. It
counts as cleaned when Home Assistant saw the robot clean there and then move
on to the next room by itself.

To credit only what the robot's own record names, make `cleaned_before_change`
return False.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING

from homeassistant.core import HomeAssistant, callback
from homeassistant.util import dt as dt_util

from .client import CleaningSession, FinishedRoom, FinishedRooms, RoomsLeft
from .const import DOMAIN

if TYPE_CHECKING:
    from . import MaticConfigEntry
    from .plan_repository import PlanRepository


def finished_room_recorder(
    repository: PlanRepository, serial_number: str
) -> FinishedRooms:
    """Return what saves the rooms a run finished before its queue changes."""

    async def async_record(rooms: tuple[FinishedRoom, ...]) -> None:
        def mutate() -> bool:
            run = repository.last_run(serial_number)
            if run is None or not run.running:
                return False
            cleaned = repository.draft_run(serial_number).setdefault(
                "cleaned_rooms", {}
            )
            cleaned.update((item.room.id, item.left_at.isoformat()) for item in rooms)
            return True

        await repository.async_mutate_and_save(serial_number, mutate)

    return async_record


def cleaned_rooms(
    repository: PlanRepository, serial_number: str, run_id: str | None
) -> Mapping[str, str]:
    """Return the rooms this run finished before its queue changed.

    Each room ID maps to when the robot was last seen cleaning there.
    """
    run = repository.run_record(serial_number, run_id) if run_id is not None else None
    return run.cleaned_rooms if run is not None else {}


def cleaned_at(left_at: str, ended_at: str) -> str:
    """Return when a noted room was finished: never after its clean ended."""
    left, ended = dt_util.parse_datetime(left_at), dt_util.parse_datetime(ended_at)
    return (
        left_at if left is not None and ended is not None and left < ended else ended_at
    )


@callback
def async_keep_rooms_left(
    hass: HomeAssistant, entry: MaticConfigEntry, serial_number: str
) -> None:
    """Save the rooms a run's robot has left, so a restart doesn't lose them."""
    runtime = entry.runtime_data
    repository = runtime.cleaning_plans.repository
    progress = runtime.session.client.queue_progress
    run = repository.last_run(serial_number)
    saved = run.rooms_left if run is not None and run.running else None
    if saved is not None:
        progress.keep(saved)

    async def async_save(rooms: RoomsLeft) -> None:
        def mutate() -> bool | None:
            run = repository.last_run(serial_number)
            if run is None or not run.running:
                return None
            repository.draft_run(serial_number)["rooms_left"] = {
                "session_hash": rooms.session_hash,
                "areas": {area: at.isoformat() for area, at in rooms.areas.items()},
            }
            return True

        await repository.async_mutate_and_save(serial_number, mutate)

    @callback
    def rooms_left(rooms: RoomsLeft) -> None:
        nonlocal saved
        run = repository.last_run(serial_number)
        if rooms == saved or run is None or not run.running:
            return
        saved = rooms
        entry.async_create_background_task(
            hass, async_save(rooms), f"{DOMAIN} rooms left"
        )

    progress.on_left = rooms_left


def cleaned_before_change(session: CleaningSession, room_name: str) -> bool:
    """Return whether a room the run noted counts, going by the clean's record.

    A room the record names is judged by the record alone.
    """
    named = {name.strip().casefold() for name in session.rooms}
    return bool(named) and room_name.strip().casefold() not in named
