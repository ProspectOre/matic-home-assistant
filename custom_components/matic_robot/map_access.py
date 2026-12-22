"""Decide who may read a robot's live map."""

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
    user = request[KEY_HASS_USER]
    if user.is_admin:
        return True
    registry = er.async_get(request.app[KEY_HASS])
    camera = registry.async_get_entity_id(
        Platform.CAMERA, DOMAIN, f"{runtime.session.info.serial_number}_map"
    )
    entry = registry.async_get(camera) if camera is not None else None
    return (
        entry is not None
        and not entry.disabled
        and user.permissions.check_entity(entry.entity_id, POLICY_READ)
    )
