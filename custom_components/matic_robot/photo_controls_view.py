"""Administrator-only photo controls for the selected robot."""

from __future__ import annotations

import json
from hashlib import sha256
from typing import TYPE_CHECKING, Any, cast

from aiohttp import ContentTypeError, web
from homeassistant.components.http.decorators import require_admin
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.http import KEY_HASS, HomeAssistantView

from .camera_ai import (
    MAX_QUESTION_LENGTH,
    async_answer_about_photo,
    validate_ai_task_entity,
)
from .const import (
    CONF_PHOTO_ALLOW_UNATTENDED,
    CONF_PHOTO_CLEAR_ROBOT,
    CONF_PHOTO_COOLDOWN_SECONDS,
    CONF_PHOTO_NO_PHOTO_ROOMS,
    DOMAIN,
)
from .http import PHOTO_GALLERY_API_URL, PRIVATE_NO_STORE_HEADERS, runtime_for_entry
from .media_source import PhotoAttachmentUnavailable, photo_attachment_source
from .occupancy import entry_vacuum_entity_id
from .photo_tours import DEFAULT_COOLDOWN_SECONDS, tour_wait_seconds
from .robot_controls import ensure_current_room_allows_photo

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from . import MaticConfigEntry


def _image_tasks(hass: HomeAssistant) -> dict[str, str]:
    tasks = {}
    for state in hass.states.async_all("ai_task"):
        if state.state == "unavailable":
            continue
        try:
            validate_ai_task_entity(hass, state.entity_id)
        except HomeAssistantError:
            continue
        tasks[state.entity_id] = state.name
    return tasks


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
        # None until someone chooses: the page then suggests it with trips.
        "clear": options.get(CONF_PHOTO_CLEAR_ROBOT),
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
        "progress": runtime.photo_tours.progress,
        "wait": tour_wait_seconds(entry),
        "tasks": _image_tasks(hass),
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
    async def post(self, request: web.Request, entry_id: str) -> web.Response:
        """Answer one explicit question about an existing library photo."""
        hass = request.app[KEY_HASS]
        headers = PRIVATE_NO_STORE_HEADERS
        if (
            request.content_type != "application/json"
            or (request.content_length or 0) > 8192
        ):
            return web.Response(status=400, headers=headers)
        try:
            body = await request.json()
        except ContentTypeError, ValueError, UnicodeDecodeError:
            return web.Response(status=400, headers=headers)
        if (
            not isinstance(body, dict)
            or set(body) != {"photo_id", "question", "ai_task_entity_id", "consent"}
            or body["consent"] is not True
            or not isinstance(photo_id := body["photo_id"], str)
            or not 0 < len(photo_id) <= 128
            or not isinstance(question := body["question"], str)
            or not 0 < len(question.strip()) <= MAX_QUESTION_LENGTH
            or not isinstance(task := body["ai_task_entity_id"], str)
            or not task.startswith("ai_task.")
        ):
            return web.Response(status=400, headers=headers)
        runtime = runtime_for_entry(hass, entry_id)
        if runtime is None or (record := runtime.photos.photo(photo_id)) is None:
            return web.Response(status=404, headers=headers)
        entry = cast("MaticConfigEntry", hass.config_entries.async_get_entry(entry_id))
        try:
            generation = photo_attachment_source(hass).capture_entry_generation(
                entry_id
            )
            image = await runtime.photos.async_image(photo_id)
            if (
                not image
                or runtime_for_entry(hass, entry_id) is not runtime
                or runtime.photos.photo(photo_id) is not record
            ):
                return web.Response(status=404, headers=headers)
            if not (state := hass.states.get(task)) or state.state == "unavailable":
                return web.Response(status=409, headers=headers)
            validate_ai_task_entity(hass, task)
            answer = await async_answer_about_photo(
                hass,
                entry,
                photo_id,
                image,
                question.strip(),
                task,
                self.context(request),
                attachment_generation=generation,
            )
        except PhotoAttachmentUnavailable, HomeAssistantError:
            return web.Response(status=503, headers=headers)
        return self.json({"summary": answer["summary"]}, headers=headers)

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
            or set(body) != {"revision", "allowed", "blocked", "seconds", "clear"}
            or not isinstance(body["allowed"], bool)
            or not isinstance(body["clear"], bool | None)
            or type(body["seconds"]) is not int
            or not 0 <= body["seconds"] <= 86400
            or not isinstance(body["blocked"], list)
            or not all(isinstance(room, str) for room in body["blocked"])
        ):
            return web.Response(status=400, headers=PRIVATE_NO_STORE_HEADERS)
        # Turning tours or clearing off must remain possible without a map. Never
        # relax existing exclusions or change the interval through that exception.
        before = (current["allowed"], bool(current["clear"]))
        after = (body["allowed"], bool(body["clear"]))
        disable_only = (
            after != before
            and all(new <= old for new, old in zip(after, before, strict=True))
            and body["seconds"] == current["seconds"]
            and sorted(body["blocked"]) == current["blocked"]
        )
        if body["revision"] != current["revision"] or (
            not current["rooms"] and not disable_only
        ):
            return self.json(
                {"error": "map_changed"},
                status_code=409,
                headers=PRIVATE_NO_STORE_HEADERS,
            )
        if not disable_only and not set(body["blocked"]) <= current["rooms"].keys():
            return web.Response(status=400, headers=PRIVATE_NO_STORE_HEADERS)
        hass.config_entries.async_update_entry(
            entry,
            options={
                **entry.options,
                CONF_PHOTO_ALLOW_UNATTENDED: body["allowed"],
                CONF_PHOTO_NO_PHOTO_ROOMS: sorted(set(body["blocked"])),
                CONF_PHOTO_COOLDOWN_SECONDS: body["seconds"],
                **(
                    {CONF_PHOTO_CLEAR_ROBOT: body["clear"]}
                    if body["clear"] is not None
                    else {}
                ),
            },
        )
        return self.json(_controls(hass, entry), headers=PRIVATE_NO_STORE_HEADERS)
