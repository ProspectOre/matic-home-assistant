"""Matic Map's saves and deletes of photo routes."""

from __future__ import annotations

import json
from dataclasses import replace
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest
from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)

from custom_components.matic_robot import (
    photo_route_view,
    photo_routes,
    photo_tours,
    viewpoint_view,
)
from custom_components.matic_robot.photo_route_view import (
    MaticPhotoRoutesView,
    MaticPhotoRouteView,
)
from custom_components.matic_robot.photo_routes import PhotoRoute, RouteStop
from custom_components.matic_robot.photo_tours import TourStop
from tests.test_viewpoint_view import _Request
from tests.test_viewpoints import DESK, FLOOR, _tour_entry

ROUTE = PhotoRoute("r-1", "Morning check", 7, (RouteStop("Kitchen", "kitchen"),))
BODY = {"name": "Morning check", "stops": [{"room": "kitchen"}]}


def _entry() -> SimpleNamespace:
    routes = SimpleNamespace(
        get=lambda route_id: ROUTE if route_id == "r-1" else None,
        async_delete=AsyncMock(),
    )
    return SimpleNamespace(runtime_data=SimpleNamespace(photo_routes=routes))


@pytest.fixture(autouse=True)
def save():
    with (
        patch.object(
            viewpoint_view,
            "runtime_for_entry",
            side_effect=lambda hass, entry_id: hass.config_entries.async_get_entry(
                entry_id
            ),
        ),
        patch.object(
            photo_route_view, "async_save_route", AsyncMock(return_value=ROUTE)
        ) as saved,
    ):
        yield saved


async def _post(request: _Request) -> tuple[int, Any]:
    response = await MaticPhotoRoutesView().post(request, "e")
    assert response.headers["Cache-Control"] == "private, no-store, max-age=0"
    return response.status, response.body and json.loads(response.body)


async def test_saves_a_new_route(save: AsyncMock) -> None:
    entry = _entry()
    status, body = await _post(_Request(entry, BODY))

    assert status == 201
    assert body["route_id"] == "r-1"
    assert body["stops"][0]["room_id"] == "kitchen"
    save.assert_awaited_once_with(
        entry, "Morning check", [TourStop(room="kitchen")], route_id=None
    )


async def test_replaces_a_route_by_its_id(save: AsyncMock) -> None:
    entry = _entry()
    response = await MaticPhotoRouteView().put(_Request(entry, BODY), "e", "r-1")

    assert response.status == 200
    assert save.await_args.kwargs == {"route_id": "r-1"}
    # A name is not an ID.
    request = _Request(entry, BODY)
    response = await MaticPhotoRouteView().put(request, "e", "Morning check")
    assert response.status == 404


@pytest.mark.parametrize(
    "body",
    [
        [],
        {"name": "Morning check"},
        {**BODY, "name": 3},
        {**BODY, "stops": []},
        {**BODY, "stops": [{"room": "kitchen", "viewpoint": "Stove"}]},
        {**BODY, "stops": [{"viewpoint": "Stove", "look_around": 4}] * 4},
        # A question is never part of a route.
        {**BODY, "question": "Is the stove on?"},
    ],
)
async def test_refuses_a_malformed_route(save: AsyncMock, body: Any) -> None:
    assert await _post(_Request(_entry(), body)) == (400, {"error": "invalid_request"})
    save.assert_not_awaited()


@pytest.mark.parametrize(
    ("reason", "status"),
    [("photo_route_name_taken", 400), ("photo_route_map_unavailable", 409)],
)
async def test_passes_on_a_refused_save(
    save: AsyncMock, reason: str, status: int
) -> None:
    save.side_effect = ServiceValidationError(translation_key=reason)
    assert await _post(_Request(_entry(), BODY)) == (status, {"error": reason})


@pytest.mark.parametrize(
    ("stop", "status", "reason"),
    [
        # A pose from a map the robot no longer uses.
        (
            {
                "room": "study",
                "pose": {"x": 3, "y": 1, "heading": 0, "map_session_key": "b" * 64},
            },
            409,
            "photo_tour_rooms_unavailable",
        ),
        ({"viewpoint": "Desk"}, 400, "viewpoint_other_floor"),
    ],
)
async def test_a_stop_the_robot_refuses_is_named(
    monkeypatch, save: AsyncMock, stop: dict[str, Any], status: int, reason: str
) -> None:
    save.side_effect = photo_routes.async_save_route
    monkeypatch.setattr(photo_tours, "map_session_key", lambda _runtime: "a" * 64)
    entry = _tour_entry(replace(DESK, mission_id=FLOOR.mission_id + 1))
    entry.options = {}

    body = {"name": "Morning check", "stops": [stop]}
    assert await _post(_Request(entry, body)) == (status, {"error": reason})


async def test_a_failure_without_a_reason_is_not_a_refusal(save: AsyncMock) -> None:
    save.side_effect = HomeAssistantError("disk full")
    with pytest.raises(HomeAssistantError, match="disk full"):
        await _post(_Request(_entry(), BODY))


async def test_deletes_a_route_by_its_id() -> None:
    entry = _entry()
    delete = entry.runtime_data.photo_routes.async_delete
    view = MaticPhotoRouteView()

    assert (await view.delete(_Request(entry), "e", "r-1")).status == 204
    delete.assert_awaited_once_with("r-1")
    assert (await view.delete(_Request(entry), "e", "r-2")).status == 404
    assert (await view.delete(_Request(None), "e", "r-1")).status == 404
    assert (await _post(_Request(None, BODY)))[0] == 404


async def test_is_for_administrators_only() -> None:
    request = _Request(_entry(), BODY, admin=False)
    with pytest.raises(Unauthorized):
        await MaticPhotoRoutesView().post(request, "e")
    with pytest.raises(Unauthorized):
        await MaticPhotoRouteView().put(request, "e", "r-1")
    with pytest.raises(Unauthorized):
        await MaticPhotoRouteView().delete(request, "e", "r-1")
