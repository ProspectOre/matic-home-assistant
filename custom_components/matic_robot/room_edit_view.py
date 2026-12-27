"""Matic Map's edits of the rooms on the robot's map."""

from __future__ import annotations

from collections.abc import Coroutine
from http import HTTPStatus
from typing import TYPE_CHECKING, Any, cast

from aiohttp import web
from homeassistant.components.http.decorators import require_admin
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.http import KEY_HASS, HomeAssistantView

from .http import (
    PRIVATE_NO_STORE_HEADERS,
    ROOMS_API_URL,
    async_finish,
    runtime_for_entry,
)
from .names_view import robot_name
from .room_edits import (
    RoomEditError,
    async_delete_room,
    async_merge_rooms,
    async_split_room,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from . import MaticRuntimeData
    from .map_schema import AreaPoint, RoomDeletion, RoomMerge, RoomSplit

MAX_MERGED_ROOMS = 16
_MAX_BODY_BYTES = 4096


class MaticRoomsView(HomeAssistantView):
    """Merge, split or delete rooms, for administrators."""

    url = ROOMS_API_URL
    name = "api:matic_robot:rooms"

    @require_admin
    async def post(self, request: web.Request, entry_id: str) -> web.Response:
        """Make the one edit the body describes."""
        hass = request.app[KEY_HASS]
        runtime = runtime_for_entry(hass, entry_id)
        if runtime is None:
            return _refuse("robot_unavailable", HTTPStatus.NOT_FOUND)
        try:
            if (request.content_length or 0) > _MAX_BODY_BYTES:
                raise ValueError("body is too large")
            edit = _edit(hass, runtime, await request.json())
        except ValueError:
            return _refuse("invalid_request", HTTPStatus.BAD_REQUEST)
        return await async_finish(hass, _answer(edit), "Matic room edit")


def _edit(
    hass: HomeAssistant, runtime: MaticRuntimeData, body: Any
) -> Coroutine[Any, Any, None]:
    """Read a request body into the edit it asks for, or raise ValueError."""
    if not isinstance(body, dict) or not isinstance(body.get("map_session_key"), str):
        raise ValueError("not an edit of a map")
    match body.get("action"):
        case "merge" if _has(body, "rooms", "name"):
            merge = cast("RoomMerge", body)
            rooms = merge["rooms"]
            if (
                not isinstance(rooms, list)
                or not all(isinstance(room, str) for room in rooms)
                or not 2 <= len(set(rooms)) == len(rooms) <= MAX_MERGED_ROOMS
            ):
                raise ValueError("not a set of rooms")
            return async_merge_rooms(
                hass, runtime, body["map_session_key"], rooms, robot_name(merge["name"])
            )
        case "split" if _has(body, "room", "start", "end"):
            split = cast("RoomSplit", body)
            return async_split_room(
                runtime,
                split["map_session_key"],
                _room_id(split["room"]),
                _point(split["start"]),
                _point(split["end"]),
            )
        case "delete" if _has(body, "room"):
            deletion = cast("RoomDeletion", body)
            return async_delete_room(
                runtime, deletion["map_session_key"], _room_id(deletion["room"])
            )
    raise ValueError("not an edit of rooms")


def _has(body: dict[str, Any], *fields: str) -> bool:
    return set(body) == {"action", "map_session_key", *fields}


def _room_id(value: object) -> str:
    if not isinstance(value, str):
        raise ValueError("not a room")
    return value


def _point(value: AreaPoint) -> tuple[float, float]:
    if (
        not isinstance(value, dict)
        or set(value) != {"x", "y"}
        or not all(type(number) in (int, float) for number in value.values())
    ):
        raise ValueError("not a point")
    return value["x"], value["y"]


async def _answer(edit: Coroutine[Any, Any, None]) -> web.Response:
    """Run an edit and answer once the robot's map shows it."""
    try:
        await edit
    except RoomEditError as err:
        return _refuse(err.reason, HTTPStatus.CONFLICT)
    except HomeAssistantError:
        # The integration is unloading, so the command was not admitted.
        return _refuse("not_sent", HTTPStatus.CONFLICT)
    return web.Response(status=HTTPStatus.NO_CONTENT, headers=PRIVATE_NO_STORE_HEADERS)


def _refuse(error: str, status: HTTPStatus) -> web.Response:
    return web.json_response(
        {"error": error}, status=status, headers=PRIVATE_NO_STORE_HEADERS
    )
