"""Matic Map's edits of the robot's no-go and pass-through areas."""

from __future__ import annotations

from collections.abc import Awaitable
from http import HTTPStatus
from typing import cast

from aiohttp import web
from homeassistant.components.http.decorators import require_admin
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.http import KEY_HASS, HomeAssistantView

from .http import PRIVATE_NO_STORE_HEADERS, ZONE_API_URL, ZONES_API_URL, async_finish
from .map_schema import MapZoneSave, MapZoneSaved
from .viewpoint_view import async_json_body, loaded_entry, refused
from .zone_edits import (
    EDITABLE_ZONE_KINDS,
    ZoneEditError,
    async_add_zone,
    async_remove_zone,
)

_FIELDS = {"kind", "circles", "map_session_key"}
_CIRCLE_FIELDS = {"x", "y", "radius"}
# 512 circles, each with three full-length numbers.
_MAX_BODY_BYTES = 64 * 1024


class MaticZonesView(HomeAssistantView):
    """Add a zone drawn on the map Matic Map shows."""

    url = ZONES_API_URL
    name = "api:matic_robot:zones"

    @require_admin
    async def post(self, request: web.Request, entry_id: str) -> web.Response:
        hass = request.app[KEY_HASS]
        entry = loaded_entry(hass, entry_id)
        if entry is None:
            return _not_found()
        body = await async_json_body(request, _FIELDS, _MAX_BODY_BYTES)
        if isinstance(body, web.Response):
            return body
        if (
            body["kind"] not in EDITABLE_ZONE_KINDS
            or not isinstance(body["map_session_key"], str)
            or not isinstance(body["circles"], list)
            or not all(map(_is_circle, body["circles"]))
        ):
            return refused("invalid_request")
        area = cast(MapZoneSave, body)
        edit = async_add_zone(
            hass,
            entry,
            area["kind"],
            [
                (circle["x"], circle["y"], circle["radius"])
                for circle in area["circles"]
            ],
            area["map_session_key"],
        )
        return await async_finish(hass, _answer(edit), "Matic zone added")


class MaticZoneView(HomeAssistantView):
    """Remove one area by the token its outline was sent with."""

    url = ZONE_API_URL
    name = "api:matic_robot:zone"

    @require_admin
    async def delete(
        self, request: web.Request, entry_id: str, region: str
    ) -> web.Response:
        hass = request.app[KEY_HASS]
        entry = loaded_entry(hass, entry_id)
        if entry is None:
            return _not_found()
        edit = async_remove_zone(hass, entry, region)
        return await async_finish(hass, _answer(edit), "Matic zone removed")


def _is_circle(value: object) -> bool:
    return (
        isinstance(value, dict)
        and set(value) == _CIRCLE_FIELDS
        and all(
            isinstance(number, int | float) and not isinstance(number, bool)
            for number in value.values()
        )
    )


def _not_found() -> web.Response:
    return web.Response(status=HTTPStatus.NOT_FOUND, headers=PRIVATE_NO_STORE_HEADERS)


async def _answer(edit: Awaitable[bool | None]) -> web.Response:
    """Run an edit and answer once the robot's map shows it."""
    try:
        as_drawn = await edit
    except ZoneEditError as err:
        return refused(
            err.reason,
            HTTPStatus.BAD_REQUEST
            if err.reason == "invalid_request"
            else HTTPStatus.CONFLICT,
        )
    except HomeAssistantError:
        # The integration is unloading, so the command was not admitted.
        return refused("zone_not_sent", HTTPStatus.CONFLICT)
    if as_drawn is None:
        return web.Response(
            status=HTTPStatus.NO_CONTENT, headers=PRIVATE_NO_STORE_HEADERS
        )
    saved: MapZoneSaved = {"as_drawn": as_drawn}
    return web.json_response(saved, headers=PRIVATE_NO_STORE_HEADERS)
