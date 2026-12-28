"""Cords, cloth and pet waste the robot marks on its semantic map.

The robot gives every 1.5 cm cell of its floor a class. Cells of one class
that lie close together are one item, such as a cable or a sock.
"""

from __future__ import annotations

import math
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Literal

import numpy as np

from .client import TILE_SIDE, VOXEL_SCALE_METERS, FloorPlan, SlamSemanticTile
from .floor_types import SemanticKind, merged_semantic_pages

type HazardKind = Literal["cord", "cloth", "pet_waste"]

# Most urgent first: the order a full list keeps items in.
HAZARD_CELLS: dict[HazardKind, SemanticKind] = {
    "pet_waste": SemanticKind.PET_WASTE,
    "cord": SemanticKind.WIRE,
    "cloth": SemanticKind.CLOTH,
}
# Marks this many cells apart (4.5 cm) or closer are the same item: the robot
# leaves small breaks along one cable.
_JOIN_CELLS = 3
# Fewer cells than this (9 cm²) say nothing.
MIN_HAZARD_CELLS = 4
# A class with more cells than this (about 11 m²) is not household clutter.
MAX_HAZARD_CELLS = 50_000
MAX_HAZARDS = 100
# How finely an item's place is kept from one read to the next (12 cm).
SQUARE_CELLS = 8
# Room outlines stop short of the wall, where cords often lie.
_ROOM_MARGIN_METERS = 0.3


@dataclass(frozen=True, slots=True)
class HazardCluster:
    """One item: its point, in cells of the map frame, and the floor it covers."""

    kind: HazardKind
    cells: int
    # A cell of the item itself, the nearest to its middle.
    center: tuple[int, int]
    # Each square of SQUARE_CELLS a side that holds some of it, in order.
    squares: tuple[tuple[int, int], ...]


def cell_meters(cell: int) -> float:
    """Return where the middle of a cell lies, in map metres."""
    return round((cell + 0.5) * VOXEL_SCALE_METERS, 3)


def cell_page(cell: tuple[int, int]) -> tuple[int, int]:
    """Return the semantic page that holds a cell."""
    return cell[0] // TILE_SIDE, cell[1] // TILE_SIDE


def find_hazards(
    pages: Iterable[SlamSemanticTile],
    overrides: Iterable[SlamSemanticTile] = (),
    *,
    mission: str,
) -> tuple[HazardCluster, ...]:
    """Return the items on one floor, most urgent and then largest first."""
    merged = merged_semantic_pages(pages, overrides, mission=mission)
    found: list[HazardCluster] = []
    for kind, value in HAZARD_CELLS.items():
        cells: set[tuple[int, int]] = set()
        for (page_x, page_y), page in merged.items():
            rows, columns = np.nonzero(page == value)
            cells.update(
                zip(
                    (columns + page_x * TILE_SIDE).tolist(),
                    (rows + page_y * TILE_SIDE).tolist(),
                    strict=True,
                )
            )
        if len(cells) > MAX_HAZARD_CELLS:
            continue
        found.extend(
            sorted(
                (
                    _cluster(kind, item)
                    for item in _items(cells)
                    if len(item) >= MIN_HAZARD_CELLS
                ),
                key=lambda cluster: (-cluster.cells, cluster.center),
            )
        )
    return tuple(found[:MAX_HAZARDS])


def _items(cells: set[tuple[int, int]]) -> list[list[tuple[int, int]]]:
    """Split cells into groups that no gap wider than the join separates."""
    reach = range(-_JOIN_CELLS, _JOIN_CELLS + 1)
    items: list[list[tuple[int, int]]] = []
    while cells:
        item = [cells.pop()]
        for x, y in item:
            near = {(x + dx, y + dy) for dx in reach for dy in reach} & cells
            cells -= near
            item.extend(near)
        items.append(item)
    return items


def _cluster(kind: HazardKind, item: list[tuple[int, int]]) -> HazardCluster:
    middle = (sum(x for x, _ in item) / len(item), sum(y for _, y in item) / len(item))
    return HazardCluster(
        kind,
        len(item),
        min(item, key=lambda cell: (math.dist(cell, middle), cell)),
        tuple(sorted({(x // SQUARE_CELLS, y // SQUARE_CELLS) for x, y in item})),
    )


def hazard_rooms(
    floor_plan: FloorPlan, points: Iterable[tuple[float, float]]
) -> list[tuple[str | None, str | None]]:
    """Return the ID and name of the room each point is in or beside.

    An outline can have hundreds of corners, so only the rooms whose bounds
    reach a point are measured.
    """
    rooms = [
        (_reach(room.boundary), room)
        for room in floor_plan.rooms
        if len(room.boundary) >= 3
    ]
    found: list[tuple[str | None, str | None]] = []
    for x, y in points:
        distance, room = min(
            (
                (_distance((x, y), room.boundary), room)
                for (left, bottom, right, top), room in rooms
                if left <= x <= right and bottom <= y <= top
            ),
            key=lambda near: near[0],
            default=(math.inf, None),
        )
        if room is None or distance > _ROOM_MARGIN_METERS:
            found.append((None, None))
        else:
            found.append((room.id, room.name))
    return found


def _reach(
    boundary: tuple[tuple[float, float], ...],
) -> tuple[float, float, float, float]:
    """Return the box that holds every point in a room or beside it."""
    xs, ys = zip(*boundary, strict=True)
    return (
        min(xs) - _ROOM_MARGIN_METERS,
        min(ys) - _ROOM_MARGIN_METERS,
        max(xs) + _ROOM_MARGIN_METERS,
        max(ys) + _ROOM_MARGIN_METERS,
    )


def _distance(
    point: tuple[float, float], boundary: tuple[tuple[float, float], ...]
) -> float:
    """Return how far a point is outside a room: 0 inside it."""
    x, y = point
    inside = False
    nearest = math.inf
    for (x1, y1), (x2, y2) in zip(boundary, boundary[1:] + boundary[:1], strict=True):
        if (y1 <= y) != (y2 <= y) and x < x1 + (y - y1) * (x2 - x1) / (y2 - y1):
            inside = not inside
        length = (x2 - x1) ** 2 + (y2 - y1) ** 2
        along = ((x - x1) * (x2 - x1) + (y - y1) * (y2 - y1)) / length if length else 0
        along = min(1.0, max(0.0, along))
        nearest = min(
            nearest,
            math.dist(point, (x1 + along * (x2 - x1), y1 + along * (y2 - y1))),
        )
    return 0.0 if inside else nearest
