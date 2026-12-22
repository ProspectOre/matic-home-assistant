"""Remember which rooms the Matic app re-created under a new ID."""

from __future__ import annotations

from collections.abc import Mapping
from typing import TypedDict

from .client import FloorPlan
from .room_identity import recreated_rooms

_MAX_FLOORS = 12


class _Floor(TypedDict):
    present: dict[str, str]
    gone: dict[str, str]
    moved: dict[str, str]


class RoomMoves:
    """Follow each floor's rooms from one complete map to the next.

    The names of removed rooms are kept, so a room counts as re-created also
    when it returns on a later map, or when a plan can move only later.
    """

    def __init__(self, stored: dict[str, _Floor] | None = None) -> None:
        self.stored: dict[str, _Floor] = stored or {}

    def update(
        self, scope: str, floor_plan: FloorPlan, seed: Mapping[str, str]
    ) -> bool:
        """Record the rooms of a map; return whether that changed anything.

        ``seed`` names the rooms last known on a floor with no record yet. A
        map that is missing a room's outline cannot show that a room is gone.
        """
        if not floor_plan.room_inventory_complete:
            return False
        # A name made up from the room's place in the list identifies no room.
        live = {room.id: room.name if room.named else "" for room in floor_plan.rooms}
        last = self.stored.get(scope) or _Floor(
            present=dict(seed) or live, gone={}, moved={}
        )
        moved = {old: new for old, new in last["moved"].items() if old not in live}
        # Any room that was there beside a removed one is another room. A
        # re-created room is in neither list, so undoing the edit is followed.
        known = last["gone"] | last["present"]
        gone = {room_id: name for room_id, name in known.items() if room_id not in live}
        names = {name.casefold() for name in live.values()}
        found = recreated_rooms(gone, live, known)
        floor = _Floor(
            present=live,
            # A room that left another of its name behind never matches later, so
            # it does not compete with that one.
            gone={
                room_id: "" if name.casefold() in names else name
                for room_id, name in gone.items()
                if room_id not in found
            },
            moved={old: found.get(new, new) for old, new in moved.items()} | found,
        )
        if floor == self.stored.get(scope):
            return False
        self.stored.pop(scope, None)
        self.stored[scope] = floor
        while len(self.stored) > _MAX_FLOORS:
            self.stored.pop(next(iter(self.stored)))
        return True

    def moves(self, scope: str, floor_plan: FloorPlan) -> dict[str, str]:
        """Return the re-created rooms on this map, old ID to new."""
        if not floor_plan.room_inventory_complete:
            return {}
        live = {room.id for room in floor_plan.rooms}
        return {
            old: new for old, new in self.stored[scope]["moved"].items() if new in live
        }
