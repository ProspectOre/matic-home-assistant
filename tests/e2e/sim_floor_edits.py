"""What the simulated robot makes of a merge or a split.

A real robot's result has not been recorded. This one gives rooms it draws
again new IDs, as the Matic app's edits were seen to, leaves a new part
unnamed, and draws a merged room as one box around the rooms.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import replace
from uuid import UUID, uuid5

from .sim_mission import SimFloor, SimRoom

type Point = tuple[float, float]


def merged(floor: SimFloor, rooms: Sequence[SimRoom], name: str) -> SimFloor:
    """Make ``rooms`` one room."""
    xs, ys = zip(*(corner for room in rooms for corner in room.outline), strict=True)
    outline = (
        (min(xs), min(ys)),
        (max(xs), min(ys)),
        (max(xs), max(ys)),
        (min(xs), max(ys)),
    )
    whole = SimRoom(_new_id(rooms[0].id, "merged"), name, outline)
    return replace(
        floor, rooms=(*(room for room in floor.rooms if room not in rooms), whole)
    )


def divided(floor: SimFloor, room: SimRoom, start: Point, end: Point) -> SimFloor:
    """Cut a convex room along the line through two points."""

    def side(at: Point) -> float:
        return (end[0] - start[0]) * (at[1] - start[1]) - (end[1] - start[1]) * (
            at[0] - start[0]
        )

    parts: tuple[list[Point], list[Point]] = ([], [])
    corners = room.outline
    for a, b in zip(corners, corners[1:] + corners[:1], strict=True):
        parts[side(a) > 0].append(a)
        if (side(a) > 0) != (side(b) > 0):
            share = side(a) / (side(a) - side(b))
            cut = (a[0] + share * (b[0] - a[0]), a[1] + share * (b[1] - a[1]))
            for part in parts:
                part.append(cut)
    halves = tuple(
        SimRoom(_new_id(room.id, label), name, tuple(part))
        for label, name, part in zip(
            ("one", "other"), (room.name, ""), parts, strict=True
        )
    )
    return replace(
        floor,
        rooms=(*(other for other in floor.rooms if other is not room), *halves),
    )


def _new_id(room_id: UUID, change: str) -> UUID:
    return uuid5(room_id, change)
