"""Administrator-only photo controls for the selected Matic robot."""

from __future__ import annotations

import json
from hashlib import sha256
from typing import TYPE_CHECKING, Any, cast

from aiohttp import ContentTypeError, web
from homeassistant.components.http.decorators import require_admin
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.http import KEY_HASS, HomeAssistantView

from .const import (
    CONF_PHOTO_ALLOW_UNATTENDED,
    CONF_PHOTO_COOLDOWN_SECONDS,
    CONF_PHOTO_NO_PHOTO_ROOMS,
    DOMAIN,
)
from .http import PHOTO_GALLERY_API_URL, PRIVATE_NO_STORE_HEADERS, runtime_for_entry
from .occupancy import entry_vacuum_entity_id
from .photo_tours import DEFAULT_COOLDOWN_SECONDS, tour_wait_seconds
from .robot_controls import ensure_current_room_allows_photo

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from . import MaticConfigEntry


def _controls(hass: HomeAssistant, entry: MaticConfigEntry) -> dict[str, Any]:
    runtime = entry.runtime_data
    floor = runtime.session.floor.value
    current = floor is not None and runtime.slam_map.floor_plan_is_current(floor)
    rooms = {room.id: room.name for room in floor.rooms} if floor and current else {}
    options = entry.options
    settings = {
        "allowed": bool(options.get(CONF_PHOTO_ALLOW_UNATTENDED, False)),
        "blocked": sorted(options.get(CONF_PHOTO_NO_PHOTO_ROOMS, ())),
        "seconds": int(
            options.get(CONF_PHOTO_COOLDOWN_SECONDS, DEFAULT_COOLDOWN_SECONDS)
        ),
    }
    revision = json.dumps(
        [entry.entry_id, settings, rooms, floor.mission_id if floor else None],
        sort_keys=True,
    )
    registry = er.async_get(hass)
    button = registry.async_get_entity_id(
        "button", DOMAIN, f"{runtime.session.info.serial_number}_take_photo"
    )
    if button and (
        not (entity := registry.async_get(button))
        or entity.config_entry_id != entry.entry_id
        or not (button_state := hass.states.get(button))
        or button_state.state == "unavailable"
    ):
        button = None
    refusal = None
    try:
        ensure_current_room_allows_photo(entry)
    except HomeAssistantError as err:
        refusal = err.translation_key
    return {
        **settings,
        "refusal": refusal,
        "revision": sha256(revision.encode()).hexdigest(),
        "rooms": rooms,
        "vacuum": entry_vacuum_entity_id(hass, entry.entry_id),
        "button": button,
        "running": runtime.photo_tours.running,
        "wait": tour_wait_seconds(entry),
        "tasks": {
            state.entity_id: state.name
            for state in hass.states.async_all("ai_task")
            if state.state != "unavailable"
        },
    }


class MaticPhotoControlsView(HomeAssistantView):
    """Read controls and update only the photo options, guarding stale forms."""

    url = PHOTO_GALLERY_API_URL + "/controls"
    name = "api:matic_robot:photo_controls"

    @require_admin
    async def get(self, request: web.Request, entry_id: str) -> web.Response:
        hass = request.app[KEY_HASS]
        if runtime_for_entry(hass, entry_id) is None:
            return web.Response(status=404, headers=PRIVATE_NO_STORE_HEADERS)
        entry = cast("MaticConfigEntry", hass.config_entries.async_get_entry(entry_id))
        return self.json(_controls(hass, entry), headers=PRIVATE_NO_STORE_HEADERS)

    @require_admin
    async def put(self, request: web.Request, entry_id: str) -> web.Response:
        hass = request.app[KEY_HASS]
        if (
            request.content_type != "application/json"
            or (request.content_length or 0) > 65536
        ):
            return web.Response(status=400, headers=PRIVATE_NO_STORE_HEADERS)
        try:
            body = await request.json()
        except ContentTypeError, ValueError, UnicodeDecodeError:
            return web.Response(status=400, headers=PRIVATE_NO_STORE_HEADERS)
        if runtime_for_entry(hass, entry_id) is None:
            return web.Response(status=404, headers=PRIVATE_NO_STORE_HEADERS)
        entry = cast("MaticConfigEntry", hass.config_entries.async_get_entry(entry_id))
        current = _controls(hass, entry)
        if (
            not isinstance(body, dict)
            or set(body) != {"revision", "allowed", "blocked", "seconds"}
            or not isinstance(body["allowed"], bool)
            or type(body["seconds"]) is not int
            or not 0 <= body["seconds"] <= 86400
            or not isinstance(body["blocked"], list)
            or not all(
                isinstance(room, str) and room in current["rooms"]
                for room in body["blocked"]
            )
        ):
            return web.Response(status=400, headers=PRIVATE_NO_STORE_HEADERS)
        if body["revision"] != current["revision"] or not current["rooms"]:
            return self.json(
                {"error": "map_changed"},
                status_code=409,
                headers=PRIVATE_NO_STORE_HEADERS,
            )
        hass.config_entries.async_update_entry(
            entry,
            options={
                **entry.options,
                CONF_PHOTO_ALLOW_UNATTENDED: body["allowed"],
                CONF_PHOTO_NO_PHOTO_ROOMS: sorted(set(body["blocked"])),
                CONF_PHOTO_COOLDOWN_SECONDS: body["seconds"],
            },
        )
        return self.json(_controls(hass, entry), headers=PRIVATE_NO_STORE_HEADERS)
