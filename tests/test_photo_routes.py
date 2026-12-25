"""Saved photo routes: what is stored, and the stops a run gets from it."""

from __future__ import annotations

import math
from types import SimpleNamespace
from typing import Any

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError

from custom_components.matic_robot import photo_routes, photo_tours, viewpoints
from custom_components.matic_robot.photo_routes import (
    MAX_ROUTES,
    PhotoRoute,
    PhotoRoutes,
    RouteStop,
    async_save_route,
    route_stops,
)
from custom_components.matic_robot.photo_tours import TourStop
from custom_components.matic_robot.viewpoints import (
    Viewpoints,
    async_save_viewpoint,
)
from tests.test_viewpoints import DESK, FLOOR, _tour_entry

KEY = "a" * 64
STUDY = (RouteStop("Study", "study"),)


@pytest.fixture
async def routes(hass: HomeAssistant) -> PhotoRoutes:
    return PhotoRoutes(hass, "e")


@pytest.fixture
def entry(monkeypatch: pytest.MonkeyPatch, routes: PhotoRoutes) -> SimpleNamespace:
    """A robot on the floor the viewpoint tests use, with a desk viewpoint."""
    for module in (photo_routes, photo_tours):
        monkeypatch.setattr(module, "map_session_key", lambda _runtime: KEY)
    entry = _tour_entry(DESK)
    entry.options = {}
    entry.runtime_data.viewpoints.all = (DESK,)
    entry.runtime_data.photo_routes = routes
    return entry


async def _refused(awaitable: Any) -> str | None:
    with pytest.raises(HomeAssistantError) as raised:
        await awaitable
    return raised.value.translation_key


async def test_a_saved_route_runs_the_same_stops_after_a_restart(
    hass: HomeAssistant, entry: SimpleNamespace, routes: PhotoRoutes
) -> None:
    pose = {"x": 3.0, "y": 1.0, "heading": 0.5 + math.tau, "map_session_key": KEY}
    saved = await async_save_route(
        entry,
        " Morning check ",
        [
            TourStop(room="Kitchen"),
            TourStop(viewpoint="Desk", look_around=3),
            TourStop(room="study", pose=pose, look_around=2),
        ],
    )

    assert saved.name == "Morning check"
    assert saved.mission_id == FLOOR.mission_id
    room, desk, spot = saved.stops
    assert room == RouteStop("Kitchen", "kitchen")
    assert desk == RouteStop("Desk", "study", DESK.viewpoint_id, None, 3)
    assert (spot.label, spot.look_around) == ("Study", 2)
    assert spot.spot is not None
    assert spot.spot.heading == pytest.approx(0.5)

    again = PhotoRoutes(hass, "e")
    await again.async_load()
    assert again.all == (saved,)
    first, second, third = route_stops(entry, again.find("morning CHECK"))
    assert first == TourStop(room="kitchen")
    assert second == TourStop(viewpoint=DESK.viewpoint_id, look_around=3)
    assert third.room == "study"
    # The key is the map's now, not the one the route was drawn on.
    assert third.pose is not None and third.pose["map_session_key"] == KEY


async def test_a_renamed_viewpoint_renames_its_stops(
    hass: HomeAssistant,
    entry: SimpleNamespace,
    routes: PhotoRoutes,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = Viewpoints(hass, "e")
    entry.runtime_data.viewpoints = store
    monkeypatch.setattr(viewpoints, "readable_zones", lambda _entry: ())
    desk = await async_save_viewpoint(entry, FLOOR, "Desk", x=3.0, y=1.0, heading=0.0)
    stop = TourStop(viewpoint=desk.viewpoint_id, look_around=3)
    await async_save_route(entry, "Morning check", [TourStop(room="Study"), stop])
    calls: list[int] = []
    routes.async_add_listener(lambda: calls.append(1))

    async def replace(x: float) -> None:
        await async_save_viewpoint(
            entry,
            FLOOR,
            "Counter",
            x=x,
            y=1.0,
            heading=0.0,
            viewpoint_id=desk.viewpoint_id,
        )

    await replace(1.0)
    again = PhotoRoutes(hass, "e")
    await again.async_load()
    assert again.all == routes.all
    assert again.all[0].stops == (
        *STUDY,
        RouteStop("Counter", "kitchen", desk.viewpoint_id, None, 3),
    )
    # Moving it within its room changes nothing a trip stores.
    await replace(1.1)
    assert calls == [1]


async def test_names_are_unique_and_an_edit_keeps_the_id(routes: PhotoRoutes) -> None:
    calls: list[int] = []
    stop = routes.async_add_listener(lambda: calls.append(len(routes.all)))
    first = await routes.async_save("Morning check", 7, STUDY)
    second = await routes.async_save("Bedtime", 7, STUDY)

    taken = routes.async_save("morning check", 7, STUDY)
    assert await _refused(taken) == "photo_route_name_taken"
    taken = routes.async_save("Bedtime", 7, STUDY, route_id=first.route_id)
    assert await _refused(taken) == "photo_route_name_taken"
    for name in (" ", "x" * 65):
        invalid = routes.async_save(name, 7, STUDY)
        assert await _refused(invalid) == "photo_route_name_invalid"
    renamed = await routes.async_save("Dawn", 7, STUDY, route_id=first.route_id)
    assert routes.get(first.route_id) == renamed
    await routes.async_delete("bedtime")
    assert routes.get(second.route_id) is None
    assert await _refused(routes.async_delete("Bedtime")) == "photo_route_unknown"
    assert calls == [1, 2, 2, 1]

    stop()
    for number in range(MAX_ROUTES - 1):
        await routes.async_save(f"Route {number}", 7, STUDY)
    one_more = routes.async_save("One more", 7, STUDY)
    assert await _refused(one_more) == "photo_route_limit"
    assert len(calls) == 4


async def test_a_route_can_only_hold_stops_that_may_be_photographed(
    entry: SimpleNamespace,
) -> None:
    def save(*stops: TourStop) -> Any:
        return async_save_route(entry, "Morning check", list(stops))

    assert await _refused(save(TourStop(room="Attic"))) == "photo_tour_room_unknown"
    entry.options = {"photo_no_photo_rooms": ["study"]}
    for stop in (TourStop(room="Study"), TourStop(viewpoint="Desk")):
        assert await _refused(save(stop)) == "photo_route_room_no_photo"
    entry.runtime_data.session.floor.value = None
    unavailable = save(TourStop(room="Kitchen"))
    assert await _refused(unavailable) == "photo_route_map_unavailable"
    assert entry.runtime_data.photo_routes.all == ()


@pytest.mark.parametrize(
    ("route", "key"),
    [
        (PhotoRoute("r", "R", 8, STUDY), "photo_route_other_floor"),
        (
            PhotoRoute("r", "R", 7, (RouteStop("Attic", "attic"),)),
            "photo_route_stop_gone",
        ),
        (
            PhotoRoute("r", "R", 7, (RouteStop("Sofa", "study", "deleted"),)),
            "photo_route_stop_gone",
        ),
    ],
)
def test_a_route_the_map_no_longer_fits_is_refused(
    entry: SimpleNamespace, route: PhotoRoute, key: str
) -> None:
    with pytest.raises(HomeAssistantError) as raised:
        route_stops(entry, route)
    assert raised.value.translation_key == key


GOOD = {
    "route_id": "r",
    "name": "R",
    "mission_id": 7,
    "stops": [
        {
            "label": "Study",
            "room_id": "study",
            "viewpoint_id": None,
            "spot": {"x": 3, "y": 1, "heading": 0},
            "look_around": 1,
        }
    ],
}


@pytest.mark.parametrize(
    ("stored", "names"),
    [
        (None, []),
        ([], []),
        ({"routes": "broken"}, []),
        ({"routes": [GOOD]}, ["R"]),
        ({"routes": [{**GOOD, "stops": []}, GOOD]}, ["R"]),
        ({"routes": [{"route_id": "r"}]}, []),
        (
            {
                "routes": [
                    {
                        **GOOD,
                        "stops": [
                            {
                                **GOOD["stops"][0],
                                "spot": {"x": math.inf, "y": 1, "heading": 0},
                            }
                        ],
                    }
                ]
            },
            [],
        ),
    ],
)
async def test_unreadable_routes_are_left_out(
    routes: PhotoRoutes, monkeypatch: pytest.MonkeyPatch, stored: Any, names: list[str]
) -> None:
    async def load() -> Any:
        return stored

    monkeypatch.setattr(routes._store, "async_load", load)
    await routes.async_load()
    assert [route.name for route in routes.all] == names
