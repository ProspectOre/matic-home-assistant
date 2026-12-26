"""Matic Map's saves and deletes of photo routes."""

from __future__ import annotations

from http import HTTPStatus

import probatio
from aiohttp import web
from homeassistant.components.http.decorators import require_admin
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers.http import KEY_HASS, HomeAssistantView

from .http import (
    PHOTO_ROUTE_API_URL,
    PHOTO_ROUTES_API_URL,
    PRIVATE_NO_STORE_HEADERS,
    storage_error_response,
)
from .photo_gallery_view import route_json
from .photo_routes import async_save_route
from .photo_tours import TourStop
from .service_schemas import PHOTO_STOPS_SCHEMA
from .viewpoint_view import async_json_body, loaded_entry, refused

_FIELDS = {"name", "stops"}
# Twelve stops with positions and 128-character names.
_MAX_BODY_BYTES = 16 * 1024


async def _async_save(
    request: web.Request, entry_id: str, route_id: str | None
) -> web.Response:
    entry = loaded_entry(request.app[KEY_HASS], entry_id)
    if entry is None or (
        route_id is not None and entry.runtime_data.photo_routes.get(route_id) is None
    ):
        return web.Response(
            status=HTTPStatus.NOT_FOUND, headers=PRIVATE_NO_STORE_HEADERS
        )
    body = await async_json_body(request, _FIELDS, _MAX_BODY_BYTES)
    if isinstance(body, web.Response):
        return body
    try:
        stops = PHOTO_STOPS_SCHEMA(body["stops"])
    except probatio.Invalid:
        return refused("invalid_request")
    if not isinstance(body["name"], str):
        return refused("invalid_request")
    try:
        route = await async_save_route(
            entry, body["name"], [TourStop(**stop) for stop in stops], route_id=route_id
        )
    except HomeAssistantError as err:
        if err.translation_key is None:
            return storage_error_response()
        return refused(err.translation_key)
    return web.json_response(
        route_json(route),
        status=HTTPStatus.CREATED if route_id is None else HTTPStatus.OK,
        headers=PRIVATE_NO_STORE_HEADERS,
    )


class MaticPhotoRoutesView(HomeAssistantView):
    """Save a new route."""

    url = PHOTO_ROUTES_API_URL
    name = "api:matic_robot:photo_routes"

    @require_admin
    async def post(self, request: web.Request, entry_id: str) -> web.Response:
        return await _async_save(request, entry_id, None)


class MaticPhotoRouteView(HomeAssistantView):
    """Replace or delete one saved route, by ID only."""

    url = PHOTO_ROUTE_API_URL
    name = "api:matic_robot:photo_route"

    @require_admin
    async def put(
        self, request: web.Request, entry_id: str, route_id: str
    ) -> web.Response:
        return await _async_save(request, entry_id, route_id)

    @require_admin
    async def delete(
        self, request: web.Request, entry_id: str, route_id: str
    ) -> web.Response:
        entry = loaded_entry(request.app[KEY_HASS], entry_id)
        if entry is None or entry.runtime_data.photo_routes.get(route_id) is None:
            return web.Response(
                status=HTTPStatus.NOT_FOUND, headers=PRIVATE_NO_STORE_HEADERS
            )
        try:
            await entry.runtime_data.photo_routes.async_delete(route_id)
        except ServiceValidationError:
            raise
        except HomeAssistantError:
            return storage_error_response()
        return web.Response(
            status=HTTPStatus.NO_CONTENT, headers=PRIVATE_NO_STORE_HEADERS
        )
