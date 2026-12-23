"""Decide who may read a robot's live map and saved photos."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.auth.permissions.const import POLICY_READ
from homeassistant.components.http.const import KEY_HASS_USER
from homeassistant.const import Platform
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.http import KEY_HASS

from .const import DOMAIN

if TYPE_CHECKING:
    from aiohttp import web
    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant

    from . import MaticRuntimeData


def may_read_map(request: web.Request, runtime: MaticRuntimeData) -> bool:
    """Return whether this request's user may see the robot's live map.

    Administrators always may. Anyone else follows the robot's Map camera:
    whoever may read it sees the live map, and an administrator who disables
    it, or whose permissions leave it out, closes the map with it.

    Callers answer a refusal with 403. Home Assistant counts `Unauthorized`, a
    401, as a failed sign-in, and a panel that asks every second would get its
    own address banned.
    """
    return _may_read(
        request.app[KEY_HASS], request[KEY_HASS_USER], runtime, Platform.CAMERA, "map"
    )


def may_read_photos(request: web.Request, runtime: MaticRuntimeData) -> bool:
    """Return whether this request may open the robot's saved photos.

    The rule of ``may_read_map``, with the Latest photo image in place of the
    Map camera. Home Assistant's own content user holds the links a photo check
    signs, each for one photo and one day, so those open for whoever has one.
    """
    return user_may_read_photos(request.app[KEY_HASS], request[KEY_HASS_USER], runtime)


def user_may_read_photos(
    hass: HomeAssistant, user: User, runtime: MaticRuntimeData
) -> bool:
    """Apply the rule of ``may_read_photos`` to a user outside a web request."""
    return user.system_generated or _may_read(
        hass, user, runtime, Platform.IMAGE, "latest_photo"
    )


def _may_read(
    hass: HomeAssistant,
    user: User,
    runtime: MaticRuntimeData,
    platform: Platform,
    key: str,
) -> bool:
    if user.is_admin:
        return True
    registry = er.async_get(hass)
    entity_id = registry.async_get_entity_id(
        platform, DOMAIN, f"{runtime.session.info.serial_number}_{key}"
    )
    entry = registry.async_get(entity_id) if entity_id is not None else None
    return (
        entry is not None
        and not entry.disabled
        and user.permissions.check_entity(entry.entity_id, POLICY_READ)
    )
