"""What lies on the floor that a robot can tangle in or spread, per map.

The robot's map is the only source: each complete read made while the robot
is idle is compared with the items already known. The first read of a map, or
of a stretch of floor, lists what is there without an alert, since a cable
that has always been behind the television is not news.
"""

from __future__ import annotations

import asyncio
import logging
from collections import Counter
from collections.abc import Callable, Iterable
from dataclasses import asdict, dataclass, replace
from typing import Any
from uuid import uuid4

from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import device_registry as dr
from homeassistant.util import dt as dt_util

from .client import FloorPlan
from .const import DOMAIN, EVENT_HAZARD_DETECTED
from .floor_hazards import (
    HAZARD_CELLS,
    MAX_HAZARDS,
    HazardCluster,
    HazardKind,
    cell_meters,
    cell_page,
    hazard_room,
)
from .raising_store import RaisingStore, serialized_write

_LOGGER = logging.getLogger(__name__)

STORAGE_VERSION = 1
MAX_MAPS = 8
# What it takes to list an item. One already listed stays down to
# MIN_HAZARD_CELLS, so an outline that changes a little from clean to clean
# does not alert twice. Pet waste is listed at once: missing it is worse.
_NEW_CELLS: dict[HazardKind, int] = {"pet_waste": 4, "cord": 10, "cloth": 10}
# Items this many cells apart (15 cm) or closer are the same one, moved a bit.
_SAME_CELLS = 10

type _Page = tuple[int, int]


@dataclass(frozen=True, slots=True)
class FloorHazard:
    """One item on a map. Dismissed ones stay hidden until the map drops them."""

    hazard_id: str
    kind: HazardKind
    center: tuple[int, int]
    box: tuple[int, int, int, int]
    found_at: str
    dismissed: bool = False

    @property
    def point(self) -> tuple[float, float]:
        """Return where the item lies, in map metres."""
        return cell_meters(self.center[0]), cell_meters(self.center[1])


@dataclass(frozen=True, slots=True)
class _MapHazards:
    """The items on one map and the pages of it ever read."""

    pages: frozenset[_Page]
    hazards: tuple[FloorHazard, ...]


class HazardTracker:
    """One robot's floor items, kept in Home Assistant's private storage."""

    def __init__(self, hass: HomeAssistant, entry_id: str, serial_number: str) -> None:
        self._hass = hass
        self._entry_id = entry_id
        self._serial_number = serial_number
        self._write_lock = asyncio.Lock()
        self._store = RaisingStore(
            hass, STORAGE_VERSION, f"{DOMAIN}.floor_hazards.{entry_id}", private=True
        )
        # Least recently read map first.
        self._maps: dict[str, _MapHazards] = {}
        self._listeners: set[Callable[[], None]] = set()

    async def async_load(self) -> None:
        stored = await self._store.async_load() or {}
        maps = stored.get("maps") if isinstance(stored, dict) else None
        self._maps = {
            str(key): decoded
            for key, value in (maps if isinstance(maps, dict) else {}).items()
            if (decoded := _decode(value)) is not None
        }

    async def async_remove(self) -> None:
        await self._store.async_remove()

    @callback
    def async_add_listener(self, listener: Callable[[], None]) -> CALLBACK_TYPE:
        """Call ``listener`` after the items change."""
        self._listeners.add(listener)
        return lambda: self._listeners.discard(listener)

    def on_map(self, map_key: str | None) -> tuple[FloorHazard, ...] | None:
        """Return the items to pick up on a map, or None if it was never read."""
        known = self._maps.get(map_key) if map_key is not None else None
        if known is None:
            return None
        return tuple(item for item in known.hazards if not item.dismissed)

    @serialized_write
    async def async_observe(
        self,
        map_key: str,
        floor_plan: FloorPlan,
        pages: Iterable[_Page],
        clusters: tuple[HazardCluster, ...],
    ) -> None:
        """Compare a read with the known items and announce the new ones.

        A failed save is logged: hearing about a cord twice after a restart is
        better than not hearing about it. A read without a page says nothing.
        """
        read = frozenset(pages)
        if not read:
            return
        before = self._maps.pop(map_key, None)
        after, new = _compare(before, read, clusters)
        self._maps[map_key] = after
        while len(self._maps) > MAX_MAPS:
            self._maps.pop(next(iter(self._maps)))
        if after == before:
            return
        self._announce(new, floor_plan)
        self._notify()
        try:
            await self._async_save(self._maps)
        except HomeAssistantError:
            _LOGGER.error("Could not save the items on the floor")

    @serialized_write
    async def async_dismiss(self, map_key: str, hazard_id: str) -> bool:
        """Hide an item someone picked up; return whether the map has it."""
        known = self._maps.get(map_key)
        if known is None or all(
            item.hazard_id != hazard_id or item.dismissed for item in known.hazards
        ):
            return False
        hazards = tuple(
            replace(item, dismissed=True) if item.hazard_id == hazard_id else item
            for item in known.hazards
        )
        maps = {**self._maps, map_key: replace(known, hazards=hazards)}
        await self._async_save(maps)
        self._maps = maps
        self._notify()
        return True

    async def _async_save(self, maps: dict[str, _MapHazards]) -> None:
        await self._store.async_save(
            {
                "maps": {
                    key: {
                        "pages": sorted(known.pages),
                        "hazards": [asdict(item) for item in known.hazards],
                    }
                    for key, known in maps.items()
                }
            }
        )

    def _notify(self) -> None:
        for listener in tuple(self._listeners):
            listener()

    def _announce(self, new: list[FloorHazard], floor_plan: FloorPlan) -> None:
        """Fire one event for each kind and room, most urgent first."""
        device = dr.async_get(self._hass).async_get_device_by_identifier(
            (DOMAIN, self._serial_number), self._entry_id
        )
        found = Counter(
            (item.kind, *hazard_room(floor_plan, *item.point)) for item in new
        )
        for (kind, room_id, room), count in found.items():
            self._hass.bus.async_fire(
                EVENT_HAZARD_DETECTED,
                {
                    "entry_id": self._entry_id,
                    "device_id": device.id if device is not None else None,
                    "kind": kind,
                    "room_id": room_id,
                    "room": room,
                    "count": count,
                },
            )


def _compare(
    before: _MapHazards | None,
    pages: frozenset[_Page],
    clusters: tuple[HazardCluster, ...],
) -> tuple[_MapHazards, list[FloorHazard]]:
    """Return a map's items after a read, and those that are news.

    An item keeps its ID and its time while the robot marks something in the
    same place. One the robot no longer marks is gone, unless this read did not
    reach its page.
    """
    known = before.hazards if before is not None else ()
    seen_pages = before.pages if before is not None else frozenset()
    now = dt_util.utcnow().isoformat()
    after: list[FloorHazard] = []
    new: list[FloorHazard] = []
    matched: set[str] = set()
    kept: set[str] = set()
    for cluster in clusters:
        same = [item for item in known if _same(item, cluster)]
        matched.update(item.hazard_id for item in same)
        # One still to pick up comes first when two grew together.
        left = sorted(
            (item for item in same if item.hazard_id not in kept),
            key=lambda item: item.dismissed,
        )
        if left:
            kept.add(left[0].hazard_id)
            after.append(
                replace(
                    left[0], kind=cluster.kind, center=cluster.center, box=cluster.box
                )
            )
            continue
        if cluster.cells < _NEW_CELLS[cluster.kind]:
            continue
        item = FloorHazard(uuid4().hex, cluster.kind, cluster.center, cluster.box, now)
        if same:
            # Part of an item that came apart, not another one.
            item = replace(item, found_at=same[0].found_at, dismissed=same[0].dismissed)
        elif cell_page(cluster.center) in seen_pages:
            new.append(item)
        after.append(item)
    after.extend(
        item
        for item in known
        if item.hazard_id not in matched and cell_page(item.center) not in pages
    )
    return _MapHazards(seen_pages | pages, tuple(after[:MAX_HAZARDS])), new


def _same(item: FloorHazard, cluster: HazardCluster) -> bool:
    """Return whether a cluster is an item already known.

    The robot can change its mind between a cord and cloth. Pet waste where a
    cord was is another matter.
    """
    if (item.kind == "pet_waste") != (cluster.kind == "pet_waste"):
        return False
    left, top, right, bottom = item.box
    return (
        cluster.box[0] <= right + _SAME_CELLS
        and cluster.box[2] >= left - _SAME_CELLS
        and cluster.box[1] <= bottom + _SAME_CELLS
        and cluster.box[3] >= top - _SAME_CELLS
    )


def _decode(data: Any) -> _MapHazards | None:
    try:
        pages = frozenset((int(x), int(y)) for x, y in data["pages"])
        hazards = tuple(_decode_hazard(item) for item in data["hazards"])
    except KeyError, OverflowError, TypeError, ValueError:
        return None
    return _MapHazards(pages, hazards)


def _decode_hazard(data: dict[str, Any]) -> FloorHazard:
    if data["kind"] not in HAZARD_CELLS:
        raise ValueError("not a kind of item this version knows")
    x, y = (int(value) for value in data["center"])
    left, top, right, bottom = (int(value) for value in data["box"])
    return FloorHazard(
        str(data["hazard_id"]),
        data["kind"],
        (x, y),
        (left, top, right, bottom),
        str(data["found_at"]),
        data["dismissed"] is True,
    )
