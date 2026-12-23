"""Matic Map's edits of the robot's no-go areas."""

from __future__ import annotations

from collections.abc import Awaitable
from http import HTTPStatus
from typing import cast

from aiohttp import web
from homeassistant.components.http.decorators import require_admin
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.http import KEY_HASS, HomeAssistantView

from .http import NO_GO_API_URL, NO_GO_AREA_API_URL, PRIVATE_NO_STORE_HEADERS
from .map_schema import NoGoAreaSave
from .no_go_areas import (
    NoGoEditError,
    async_add_no_go_area,
    async_remove_no_go_area,
)
from .viewpoint_view import async_json_body, loaded_entry, refused

_FIELDS = {"x", "y", "radius", "map_session_key"}


class MaticNoGoAreasView(HomeAssistantView):
    """Add a no-go area placed on the map Matic Map shows."""

    url = NO_GO_API_URL
    name = "api:matic_robot:no_go"

    @require_admin
    async def post(self, request: web.Request, entry_id: str) -> web.Response:
        hass = request.app[KEY_HASS]
        entry = loaded_entry(hass, entry_id)
        if entry is None:
            return _not_found()
        body = await async_json_body(request, _FIELDS, 1024)
        if isinstance(body, web.Response):
            return body
        if not isinstance(body["map_session_key"], str) or any(
            isinstance(body[name], bool) or not isinstance(body[name], int | float)
            for name in ("x", "y", "radius")
        ):
            return refused("invalid_request")
        area = cast(NoGoAreaSave, body)
        return await _answer(
            async_add_no_go_area(
                hass,
                entry,
                (area["x"], area["y"]),
                area["radius"],
                area["map_session_key"],
            )
        )


class MaticNoGoAreaView(HomeAssistantView):
    """Remove one no-go area by the token its outline was sent with."""

    url = NO_GO_AREA_API_URL
    name = "api:matic_robot:no_go_area"

    @require_admin
    async def delete(
        self, request: web.Request, entry_id: str, region: str
    ) -> web.Response:
        hass = request.app[KEY_HASS]
        entry = loaded_entry(hass, entry_id)
        if entry is None:
            return _not_found()
        return await _answer(async_remove_no_go_area(hass, entry, region))


def _not_found() -> web.Response:
    return web.Response(status=HTTPStatus.NOT_FOUND, headers=PRIVATE_NO_STORE_HEADERS)


async def _answer(edit: Awaitable[None]) -> web.Response:
    """Run an edit; no content means the robot's map shows it."""
    try:
        await edit
    except NoGoEditError as err:
        return refused(
            err.reason,
            HTTPStatus.BAD_REQUEST
            if err.reason == "invalid_request"
            else HTTPStatus.CONFLICT,
        )
    except HomeAssistantError:
        # The integration is unloading, so the command was not admitted.
        return refused("no_go_not_sent", HTTPStatus.CONFLICT)
    return web.Response(status=HTTPStatus.NO_CONTENT, headers=PRIVATE_NO_STORE_HEADERS)
