"""The regions a simulated robot makes from a shape drawn as circles."""

from __future__ import annotations

import math
from collections.abc import Iterable, Iterator

type Ring = tuple[tuple[float, float], ...]
type Region = tuple[Ring, tuple[Ring, ...]]
type _Cell = tuple[int, int]

# Matic redraws what was drawn on its own grid.
_CELL_METERS = 0.015


def drawn_regions(circles: Iterable[tuple[float, float, float]]) -> list[Region]:
    """Return an outline and its holes for each separate part of the drawing."""
    cells: set[_Cell] = set()
    for x, y, radius in circles:
        reach = math.ceil(radius / _CELL_METERS) + 1
        column, row = (math.floor(value / _CELL_METERS) for value in (x, y))
        cells.update(
            (cx, cy)
            for cx in range(column - reach, column + reach + 1)
            for cy in range(row - reach, row + reach + 1)
            if math.hypot((cx + 0.5) * _CELL_METERS - x, (cy + 0.5) * _CELL_METERS - y)
            <= radius
        )
    regions = []
    while cells:
        part = _connected(cells)
        cells -= part
        outline, *holes = sorted(_rings(part), key=_area, reverse=True)
        regions.append((outline, tuple(holes)))
    return regions


def _connected(cells: set[_Cell]) -> set[_Cell]:
    first = min(cells)
    part, waiting = {first}, [first]
    while waiting:
        x, y = waiting.pop()
        for cell in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
            if cell in cells and cell not in part:
                part.add(cell)
                waiting.append(cell)
    return part


def _rings(cells: set[_Cell]) -> Iterator[Ring]:
    """Follow the edges of the cells, with the cells always on the left."""
    ahead: dict[_Cell, list[_Cell]] = {}
    for x, y in cells:
        for beside, start, end in (
            ((x, y - 1), (x, y), (x + 1, y)),
            ((x + 1, y), (x + 1, y), (x + 1, y + 1)),
            ((x, y + 1), (x + 1, y + 1), (x, y + 1)),
            ((x - 1, y), (x, y + 1), (x, y)),
        ):
            if beside not in cells:
                ahead.setdefault(start, []).append(end)
    while ahead:
        start = at = next(iter(ahead))
        corners: list[_Cell] = []
        while True:
            ends = ahead[at]
            end = ends.pop()
            if not ends:
                del ahead[at]
            corners.append(at)
            at = end
            if at == start:
                break
        yield tuple(
            (x * _CELL_METERS, y * _CELL_METERS)
            for (before, (x, y), after) in zip(
                corners[-1:] + corners[:-1],
                corners,
                corners[1:] + corners[:1],
                strict=True,
            )
            if not (before[0] == x == after[0] or before[1] == y == after[1])
        )


def _area(ring: Ring) -> float:
    return abs(
        sum(
            x * next_y - next_x * y
            for (x, y), (next_x, next_y) in zip(ring, ring[1:] + ring[:1], strict=True)
        )
    )
