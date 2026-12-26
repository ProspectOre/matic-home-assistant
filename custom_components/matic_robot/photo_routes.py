"""Photo routes: a named list of stops for a photo check, saved per robot.

A route never holds an AI question, a consent or a result.
"""

from __future__ import annotations

import asyncio
import math
from collections.abc import Callable
from dataclasses import asdict, dataclass, replace
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
from homeassistant.exceptions import ServiceValidationError

from .client import FloorPlan, room_name_key
from .const import CONF_PHOTO_NO_PHOTO_ROOMS, DOMAIN
from .photo_tours import TourStop, tour_shots
from .plan_model import resolve_room_reference
from .raising_store import RaisingStore, serialized_write
from .slam_view_data import map_session_key
from .viewpoints import Viewpoint, current_floor_plan

if TYPE_CHECKING:
    from . import MaticConfigEntry

STORAGE_VERSION = 1
MAX_ROUTES = 20
MAX_NAME_LENGTH = 64


@dataclass(frozen=True, slots=True)
class RouteSpot:
    """An exact spot in metres on the route's floor, and a heading in radians."""

    x: float
    y: float
    heading: float


@dataclass(frozen=True, slots=True)
class RouteStop:
    """A room, a saved viewpoint or an exact spot, and how many photos to take.

    ``label`` is the room's name when the route was saved, or the viewpoint's
    latest name. It names the stop once the map or viewpoint is gone.
    """

    label: str
    room_id: str
    viewpoint_id: str | None = None
    spot: RouteSpot | None = None
    look_around: int = 1


@dataclass(frozen=True, slots=True)
class PhotoRoute:
    """A named route on one floor."""

    route_id: str
    name: str
    mission_id: int
    stops: tuple[RouteStop, ...]


class PhotoRoutes:
    """One robot's saved routes, kept in Home Assistant's private storage."""

    def __init__(self, hass: HomeAssistant, entry_id: str) -> None:
        self._write_lock = asyncio.Lock()
        self._store = RaisingStore(
            hass, STORAGE_VERSION, f"{DOMAIN}.photo_routes.{entry_id}", private=True
        )
        self._routes: dict[str, PhotoRoute] = {}
        self._listeners: set[Callable[[], None]] = set()

    @property
    def all(self) -> tuple[PhotoRoute, ...]:
        return tuple(self._routes.values())

    def get(self, route_id: str) -> PhotoRoute | None:
        return self._routes.get(route_id)

    @callback
    def async_add_listener(self, listener: Callable[[], None]) -> CALLBACK_TYPE:
        """Call ``listener`` after a route is saved or deleted."""
        self._listeners.add(listener)
        return lambda: self._listeners.discard(listener)

    async def async_load(self) -> None:
        stored = await self._store.async_load() or {}
        items = stored.get("routes") if isinstance(stored, dict) else None
        loaded = (_decode(item) for item in (items if isinstance(items, list) else ()))
        self._routes = {route.route_id: route for route in loaded if route}

    def find(self, reference: str) -> PhotoRoute:
        """Return the route with this ID or name, ignoring case."""
        route = self._routes.get(reference) or self._named(reference)
        if route is None:
            raise _error("photo_route_unknown", route=reference)
        return route

    @serialized_write
    async def async_save(
        self,
        name: str,
        mission_id: int,
        stops: tuple[RouteStop, ...],
        *,
        route_id: str | None = None,
    ) -> PhotoRoute:
        """Save a new route, or replace the one with ``route_id``."""
        name = name.strip()
        if not name or len(name) > MAX_NAME_LENGTH:
            raise _error("photo_route_name_invalid")
        named = self._named(name)
        if named is not None and named.route_id != route_id:
            raise _error("photo_route_name_taken", route=name)
        if route_id is None and len(self._routes) >= MAX_ROUTES:
            raise _error("photo_route_limit", limit=str(MAX_ROUTES))
        route = PhotoRoute(route_id or uuid4().hex, name, mission_id, stops)
        await self._async_replace({**self._routes, route.route_id: route})
        return route

    @serialized_write
    async def async_follow_viewpoint(self, viewpoint: Viewpoint) -> None:
        """Name the stops at a viewpoint as it is saved now."""
        routes = {
            route.route_id: replace(
                route,
                stops=tuple(
                    replace(stop, label=viewpoint.name, room_id=viewpoint.room_id)
                    if stop.viewpoint_id == viewpoint.viewpoint_id
                    else stop
                    for stop in route.stops
                ),
            )
            for route in self.all
        }
        if routes != self._routes:
            await self._async_replace(routes)

    @serialized_write
    async def async_delete(self, reference: str) -> None:
        route_id = self.find(reference).route_id
        await self._async_replace(
            {key: route for key, route in self._routes.items() if key != route_id}
        )

    async def async_remove(self) -> None:
        await self._store.async_remove()

    def _named(self, name: str) -> PhotoRoute | None:
        key = room_name_key(name)
        return next(
            (route for route in self.all if room_name_key(route.name) == key), None
        )

    async def _async_replace(self, routes: dict[str, PhotoRoute]) -> None:
        await self._store.async_save(
            {"routes": [asdict(route) for route in routes.values()]}
        )
        self._routes = routes
        for listener in tuple(self._listeners):
            listener()


async def async_save_route(
    entry: MaticConfigEntry,
    name: str,
    stops: list[TourStop],
    *,
    route_id: str | None = None,
) -> PhotoRoute:
    """Save a route after checking that every stop may be photographed."""
    floor_plan = _floor_plan(entry)
    names = {room.id: room.name for room in floor_plan.rooms}
    no_photo = set(entry.options.get(CONF_PHOTO_NO_PHOTO_ROOMS, ()))
    # A look-around's shots share the stop's index; the first one is enough.
    shots = {shot.index: shot for shot in reversed(tour_shots(entry, stops))}
    saved: list[RouteStop] = []
    for index, stop in enumerate(stops):
        shot = shots[index]
        try:
            room_id, room = resolve_room_reference(shot.room, names)
        except ValueError:
            raise _error("photo_tour_room_unknown", room=shot.room) from None
        if room_id in no_photo:
            raise _error("photo_route_room_no_photo", room=room)
        spot = viewpoint_id = None
        label = room
        if shot.viewpoint is not None:
            if stop.viewpoint is None:
                spot = RouteSpot(
                    shot.viewpoint.x,
                    shot.viewpoint.y,
                    math.remainder(shot.viewpoint.heading, math.tau),
                )
            else:
                viewpoint_id = shot.viewpoint.viewpoint_id
                label = shot.viewpoint.name
        saved.append(RouteStop(label, room_id, viewpoint_id, spot, stop.look_around))
    return await entry.runtime_data.photo_routes.async_save(
        name, floor_plan.mission_id, tuple(saved), route_id=route_id
    )


def route_stops(entry: MaticConfigEntry, route: PhotoRoute) -> list[TourStop]:
    """Return the route's stops on the robot's map now."""
    floor_plan = _floor_plan(entry)
    if floor_plan.mission_id != route.mission_id:
        raise _error("photo_route_other_floor", route=route.name)
    rooms = {room.id for room in floor_plan.rooms}
    viewpoints = {item.viewpoint_id for item in entry.runtime_data.viewpoints.all}
    stops: list[TourStop] = []
    for stop in route.stops:
        if stop.viewpoint_id is not None:
            if stop.viewpoint_id not in viewpoints:
                raise _error("photo_route_stop_gone", route=route.name, stop=stop.label)
            stops.append(
                TourStop(viewpoint=stop.viewpoint_id, look_around=stop.look_around)
            )
            continue
        if stop.room_id not in rooms:
            raise _error("photo_route_stop_gone", route=route.name, stop=stop.label)
        pose = (
            None
            if stop.spot is None
            else {
                **asdict(stop.spot),
                "map_session_key": map_session_key(entry.runtime_data),
            }
        )
        stops.append(
            TourStop(room=stop.room_id, look_around=stop.look_around, pose=pose)
        )
    return stops


def _floor_plan(entry: MaticConfigEntry) -> FloorPlan:
    try:
        return current_floor_plan(entry)
    except ServiceValidationError:
        raise _error("photo_route_map_unavailable") from None


def _decode(data: Any) -> PhotoRoute | None:
    try:
        stops = tuple(_decode_stop(stop) for stop in data["stops"])
        route = PhotoRoute(
            str(data["route_id"]), str(data["name"]), int(data["mission_id"]), stops
        )
    except KeyError, OverflowError, TypeError, ValueError:
        return None
    return route if stops else None


def _decode_stop(data: dict[str, Any]) -> RouteStop:
    spot = data["spot"]
    if spot is not None:
        spot = RouteSpot(*(float(spot[key]) for key in ("x", "y", "heading")))
        if not all(math.isfinite(value) for value in (spot.x, spot.y, spot.heading)):
            raise ValueError("a spot is not on the map")
    viewpoint_id = data["viewpoint_id"]
    return RouteStop(
        str(data["label"]),
        str(data["room_id"]),
        None if viewpoint_id is None else str(viewpoint_id),
        spot,
        int(data["look_around"]),
    )


def _error(key: str, **placeholders: str) -> ServiceValidationError:
    return ServiceValidationError(
        key,
        translation_domain=DOMAIN,
        translation_key=key,
        translation_placeholders=placeholders or None,
    )
