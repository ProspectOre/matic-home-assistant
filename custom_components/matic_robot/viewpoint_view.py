"""Matic Map's saves and deletes of photo viewpoints."""

from __future__ import annotations

import json
from http import HTTPStatus
from typing import TYPE_CHECKING, Any, cast

from aiohttp import ContentTypeError, web
from homeassistant.components.http.decorators import require_admin
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers.http import KEY_HASS, HomeAssistantView

from .http import (
    PRIVATE_NO_STORE_HEADERS,
    VIEWPOINT_API_URL,
    VIEWPOINTS_API_URL,
    runtime_for_entry,
    storage_error_response,
)
from .photo_gallery_view import viewpoint_json
from .slam_view_data import map_session_key
from .viewpoints import async_save_viewpoint, current_floor_plan

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from . import MaticConfigEntry

_FIELDS = {"name", "x", "y", "heading", "map_session_key"}
# Refusals that mean the map Matic Map placed the spot on is not the robot's now.
_MAP_REFUSALS = {
    "map_changed",
    "photo_route_map_unavailable",
    "photo_tour_rooms_unavailable",
    "viewpoint_map_unavailable",
}


async def _async_save(
    request: web.Request, entry_id: str, viewpoint_id: str | None
) -> web.Response:
    entry = loaded_entry(request.app[KEY_HASS], entry_id)
    if entry is None or (viewpoint_id is not None and not _saved(entry, viewpoint_id)):
        return web.Response(
            status=HTTPStatus.NOT_FOUND, headers=PRIVATE_NO_STORE_HEADERS
        )
    body = await async_json_body(request, _FIELDS, 4096)
    if isinstance(body, web.Response):
        return body
    name, key = body["name"], body["map_session_key"]
    spot = (body["x"], body["y"], body["heading"])
    if (
        not isinstance(name, str)
        or not isinstance(key, str)
        or any(
            isinstance(value, bool) or not isinstance(value, int | float)
            for value in spot
        )
    ):
        return refused("invalid_request")
    x, y, heading = (float(value) for value in spot)
    try:
        floor_plan = current_floor_plan(entry)
        # The spot is in the coordinates of the map Matic Map showed.
        if map_session_key(entry.runtime_data) != key:
            return refused("map_changed")
        viewpoint = await async_save_viewpoint(
            entry,
            floor_plan,
            name,
            x=x,
            y=y,
            heading=heading,
            viewpoint_id=viewpoint_id,
        )
    except ServiceValidationError as err:
        return refused(str(err.translation_key))
    except HomeAssistantError:
        return storage_error_response()
    return web.json_response(
        viewpoint_json(viewpoint),
        status=HTTPStatus.CREATED if viewpoint_id is None else HTTPStatus.OK,
        headers=PRIVATE_NO_STORE_HEADERS,
    )


def _saved(entry: MaticConfigEntry, viewpoint_id: str) -> bool:
    """By ID only: the action's name lookup could match a different viewpoint."""
    return any(
        item.viewpoint_id == viewpoint_id for item in entry.runtime_data.viewpoints.all
    )


class MaticViewpointsView(HomeAssistantView):
    """Save a viewpoint placed on the map Matic Map shows."""

    url = VIEWPOINTS_API_URL
    name = "api:matic_robot:viewpoints"

    @require_admin
    async def post(self, request: web.Request, entry_id: str) -> web.Response:
        return await _async_save(request, entry_id, None)


class MaticViewpointView(HomeAssistantView):
    """Replace or delete one saved viewpoint."""

    url = VIEWPOINT_API_URL
    name = "api:matic_robot:viewpoint"

    @require_admin
    async def put(
        self, request: web.Request, entry_id: str, viewpoint_id: str
    ) -> web.Response:
        return await _async_save(request, entry_id, viewpoint_id)

    @require_admin
    async def delete(
        self, request: web.Request, entry_id: str, viewpoint_id: str
    ) -> web.Response:
        entry = loaded_entry(request.app[KEY_HASS], entry_id)
        if entry is None or not _saved(entry, viewpoint_id):
            return web.Response(
                status=HTTPStatus.NOT_FOUND, headers=PRIVATE_NO_STORE_HEADERS
            )
        try:
            await entry.runtime_data.viewpoints.async_delete(viewpoint_id)
        except ServiceValidationError:
            raise
        except HomeAssistantError:
            return storage_error_response()
        return web.Response(
            status=HTTPStatus.NO_CONTENT, headers=PRIVATE_NO_STORE_HEADERS
        )


def loaded_entry(hass: HomeAssistant, entry_id: str) -> MaticConfigEntry | None:
    if runtime_for_entry(hass, entry_id) is None:
        return None
    return cast("MaticConfigEntry", hass.config_entries.async_get_entry(entry_id))


async def async_json_body(
    request: web.Request, fields: set[str], limit: int
) -> dict[str, Any] | web.Response:
    """Return a JSON object with exactly ``fields``, or the refusal to send."""
    if request.content_length is not None and request.content_length > limit:
        return refused("invalid_request", HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
    try:
        body = await request.json()
    except ContentTypeError, json.JSONDecodeError, UnicodeDecodeError, ValueError:
        return refused("invalid_request")
    if not isinstance(body, dict) or set(body) != fields:
        return refused("invalid_request")
    return body


def refused(reason: str, status: HTTPStatus = HTTPStatus.BAD_REQUEST) -> web.Response:
    if reason in _MAP_REFUSALS:
        status = HTTPStatus.CONFLICT
    return web.json_response(
        {"error": reason}, status=status, headers=PRIVATE_NO_STORE_HEADERS
    )
