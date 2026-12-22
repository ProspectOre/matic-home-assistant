"""Local API for the cleaning options Matic Map's Robot settings shows."""

from __future__ import annotations

from http import HTTPStatus
from typing import TYPE_CHECKING, cast

from aiohttp import ContentTypeError, web
from homeassistant.components.http.decorators import require_admin
from homeassistant.helpers.http import KEY_HASS, HomeAssistantView

from .const import CONF_INCLUDE_NATIVE_CLEANINGS
from .http import (
    CLEANING_OPTIONS_API_URL,
    PRIVATE_NO_STORE_HEADERS,
    runtime_for_entry,
)

if TYPE_CHECKING:
    from . import MaticConfigEntry


class MaticCleaningOptionsView(HomeAssistantView):
    """Read and change whether app-started cleans count toward shared routines.

    The value is the config entry option the integration's own settings also
    write, so both places show the same choice.
    """

    url = CLEANING_OPTIONS_API_URL
    name = "api:matic_robot:cleaning_options"

    @require_admin
    async def get(self, request: web.Request, entry_id: str) -> web.Response:
        """Return the current choice."""
        hass = request.app[KEY_HASS]
        if runtime_for_entry(hass, entry_id) is None:
            return self._refuse(HTTPStatus.NOT_FOUND)
        return self._options(self._entry(request, entry_id))

    @require_admin
    async def put(self, request: web.Request, entry_id: str) -> web.Response:
        """Save the choice; the entry's update listener applies it."""
        hass = request.app[KEY_HASS]
        if (
            request.content_type != "application/json"
            or (request.content_length or 0) > 1024
        ):
            return self._refuse(HTTPStatus.BAD_REQUEST)
        try:
            body = await request.json()
        except ContentTypeError, ValueError, UnicodeDecodeError:
            return self._refuse(HTTPStatus.BAD_REQUEST)
        if (
            not isinstance(body, dict)
            or set(body) != {"count_app_cleans"}
            or not isinstance(body["count_app_cleans"], bool)
        ):
            return self._refuse(HTTPStatus.BAD_REQUEST)
        if runtime_for_entry(hass, entry_id) is None:
            return self._refuse(HTTPStatus.NOT_FOUND)
        entry = self._entry(request, entry_id)
        hass.config_entries.async_update_entry(
            entry,
            options={
                **entry.options,
                CONF_INCLUDE_NATIVE_CLEANINGS: body["count_app_cleans"],
            },
        )
        return self._options(entry)

    def _entry(self, request: web.Request, entry_id: str) -> MaticConfigEntry:
        config_entries = request.app[KEY_HASS].config_entries
        return cast("MaticConfigEntry", config_entries.async_get_entry(entry_id))

    def _options(self, entry: MaticConfigEntry) -> web.Response:
        count = bool(entry.options.get(CONF_INCLUDE_NATIVE_CLEANINGS, True))
        return self.json({"count_app_cleans": count}, headers=PRIVATE_NO_STORE_HEADERS)

    def _refuse(self, status: HTTPStatus) -> web.Response:
        return web.Response(status=status, headers=PRIVATE_NO_STORE_HEADERS)
