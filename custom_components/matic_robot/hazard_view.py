"""Matic Map's "picked up" for an item the robot marked on the floor."""

from __future__ import annotations

from http import HTTPStatus

from aiohttp import web
from homeassistant.components.http.decorators import require_admin
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.http import KEY_HASS, HomeAssistantView

from .http import (
    FLOOR_HAZARD_API_URL,
    PRIVATE_NO_STORE_HEADERS,
    runtime_for_entry,
    storage_error_response,
)
from .slam_view_data import map_session_key


class MaticFloorHazardView(HomeAssistantView):
    """Hide one item. The robot's own map is not changed."""

    url = FLOOR_HAZARD_API_URL
    name = "api:matic_robot:floor_hazard"

    @require_admin
    async def delete(
        self, request: web.Request, entry_id: str, hazard_id: str
    ) -> web.Response:
        runtime = runtime_for_entry(request.app[KEY_HASS], entry_id)
        map_key = map_session_key(runtime) if runtime is not None else None
        status = HTTPStatus.NOT_FOUND
        if runtime is not None and map_key is not None:
            try:
                if await runtime.hazards.async_dismiss(map_key, hazard_id):
                    status = HTTPStatus.NO_CONTENT
            except HomeAssistantError:
                return storage_error_response()
        return web.Response(status=status, headers=PRIVATE_NO_STORE_HEADERS)
