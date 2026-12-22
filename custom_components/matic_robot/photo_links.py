"""Links to one saved photo and to its place in Matic Map."""

from __future__ import annotations

from urllib.parse import urlencode

from .const import DOMAIN, MATIC_MAP_URL_PATH


def photo_url(entry_id: str, photo_id: str) -> str:
    """Return the authenticated URL that serves one recent photo."""
    return f"/api/{DOMAIN}/photo/{entry_id}/{photo_id}"


def photo_preview_url(entry_id: str, photo_id: str) -> str:
    """Return the authenticated, pixelated URL safe for notifications."""
    return f"/api/{DOMAIN}/photo/{entry_id}/preview/{photo_id}"


def photo_map_url(entry_id: str, photo_id: str) -> str:
    """Return the Matic Map page that opens one photo in Photos."""
    return f"/{MATIC_MAP_URL_PATH}?{urlencode({'entry': entry_id, 'photo': photo_id})}"
