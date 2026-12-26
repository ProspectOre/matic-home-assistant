"""Matic Map's route that deletes a photo from the robot and Home Assistant."""

from __future__ import annotations

from http import HTTPStatus
from uuid import NIL, UUID

from aiohttp import web
from homeassistant.components.http.decorators import require_admin
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.http import KEY_HASS, HomeAssistantView

from .client import MaticError
from .http import PHOTO_API_URL, PRIVATE_NO_STORE_HEADERS, runtime_for_entry


class MaticPhotoDeleteView(HomeAssistantView):
    """Delete one saved photo, for administrators: it can't be undone."""

    url = PHOTO_API_URL
    name = "api:matic_robot:photo_delete"

    @require_admin
    async def delete(
        self, request: web.Request, entry_id: str, photo_id: str
    ) -> web.Response:
        """Acknowledge removal only after both copies have gone."""
        runtime = runtime_for_entry(request.app[KEY_HASS], entry_id)
        if runtime is None or not _is_photo_id(photo_id):
            return web.Response(
                status=HTTPStatus.NOT_FOUND, headers=PRIVATE_NO_STORE_HEADERS
            )
        try:
            deleted = await runtime.photos.async_delete(photo_id)
        except MaticError:
            return self.json(
                {"error": "unconfirmed"},
                HTTPStatus.CONFLICT,
                headers=PRIVATE_NO_STORE_HEADERS,
            )
        except OSError, HomeAssistantError:
            deleted = False
        if not deleted:
            return self.json(
                {"error": "local_cleanup_failed"},
                HTTPStatus.SERVICE_UNAVAILABLE,
                headers=PRIVATE_NO_STORE_HEADERS,
            )
        return web.Response(
            status=HTTPStatus.NO_CONTENT, headers=PRIVATE_NO_STORE_HEADERS
        )


def _is_photo_id(text: str) -> bool:
    """Whether ``text`` is a photo ID as the library writes it.

    The all-zero ID would be sent to the robot as an empty one.
    """
    try:
        photo_id = UUID(text)
    except ValueError:
        return False
    return str(photo_id) == text and photo_id != NIL
