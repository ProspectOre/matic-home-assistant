"""Serve a bounded, private projection of the currently active room queue."""

from __future__ import annotations

import asyncio
from http import HTTPStatus
from time import time

from aiohttp import web
from homeassistant.components.http.decorators import require_admin
from homeassistant.helpers.http import KEY_HASS, HomeAssistantView

from .client import MaticError, QueueRoom, Room, room_name_key
from .http import PRIVATE_NO_STORE_HEADERS, QUEUE_API_URL, runtime_for_entry
from .map_schema import QueueRoom as QueueRoomProjection
from .map_schema import QueueSnapshot as QueueProjection
from .map_schema import QueueSource

QUEUE_READ_SECONDS = 12


class MaticQueueView(HomeAssistantView):
    """Return only the selected robot's active queue and safe room labels."""

    url = QUEUE_API_URL
    name = "api:matic_robot:queue"

    @require_admin
    async def get(self, request: web.Request, entry_id: str) -> web.Response:
        """Read the robot queue, with explicit managed/current-room fallbacks."""
        runtime = runtime_for_entry(request.app[KEY_HASS], entry_id)
        if runtime is None:
            return web.Response(
                status=HTTPStatus.NOT_FOUND, headers=PRIVATE_NO_STORE_HEADERS
            )
        floor = runtime.session.floor.value
        if floor is None or not runtime.slam_map.floor_plan_is_current(floor):
            return web.Response(
                status=HTTPStatus.CONFLICT, headers=PRIVATE_NO_STORE_HEADERS
            )
        rooms = {room.protocol_id: room for room in floor.rooms}
        serial = str(runtime.session.info.serial_number)
        run = runtime.cleaning_plans.history.running_run(serial)
        run_id = run.run_id if run is not None else None
        operational = runtime.session.state.value.operational
        if (
            not operational.cleaning
            or operational.native_session_activity() is not True
        ):
            return _response(entry_id, run_id, "unavailable", None, [])
        current_name = operational.current_area
        current_matches = [
            room
            for room in floor.rooms
            if room_name_key(current_name) is not None
            and room_name_key(room.name) == room_name_key(current_name)
        ]
        current = current_matches[0] if len(current_matches) == 1 else None
        try:
            async with asyncio.timeout(QUEUE_READ_SECONDS):
                snapshot = await runtime.client.async_get_active_queue(floor)
        except MaticError, TimeoutError:
            snapshot = None
        current_run = runtime.cleaning_plans.history.running_run(serial)
        latest_operational = runtime.session.state.value.operational
        latest_current_key = room_name_key(latest_operational.current_area)
        latest_current = [
            room
            for room in floor.rooms
            if latest_current_key is not None
            and room_name_key(room.name) == latest_current_key
        ]
        if (
            not runtime.slam_map.floor_plan_is_current(floor)
            or not latest_operational.cleaning
            or latest_operational.native_session_activity() is not True
            or len(latest_current) != 1
            or (current_run is not None and current_run.run_id != run_id)
            or (current_run is None and run_id is not None)
        ):
            return _response(entry_id, run_id, "unavailable", None, [])
        current = latest_current[0]
        if snapshot is not None and current is not None:
            if snapshot.current_region_id != current.protocol_id:
                return _response(entry_id, run_id, "unavailable", None, [])
            rows = _robot_rows(snapshot.rooms, rooms, current.id)
            if rows and rows[0]["room_id"] == current.id:
                return _response(entry_id, run_id, "robot", current.id, rows)
        fallback = _managed_rows(
            run, rooms, current.id if current is not None else None
        )
        if fallback and current is not None:
            return _response(entry_id, run_id, "executor", current.id, fallback)
        if current is not None:
            row: QueueRoomProjection = {
                "room_id": current.id,
                "name": current.name,
                "position": "current",
                "cleaning_mode": None,
                "coverage_setting": None,
            }
            return _response(entry_id, run_id, "current_room", current.id, [row])
        return _response(entry_id, run_id, "unavailable", None, [])


def _robot_rows(
    visits: tuple[QueueRoom, ...], rooms: dict[str, Room], current_room_id: str
) -> list[QueueRoomProjection]:
    rows: list[QueueRoomProjection] = []
    for visit in visits:
        room = next(
            (
                candidate
                for candidate in rooms.values()
                if candidate.protocol_id == visit.region_id
            ),
            None,
        )
        if room is None:
            return []
        row: QueueRoomProjection = {
            "room_id": room.id,
            "name": room.name,
            "position": "current"
            if room.id == current_room_id and not rows
            else "waiting",
            "cleaning_mode": (
                visit.cleaning_mode.value if visit.cleaning_mode else None
            ),
            "coverage_setting": visit.coverage_setting.value
            if visit.coverage_setting
            else None,
        }
        rows.append(row)
    return rows


def _managed_rows(
    run: object, rooms: dict[str, Room], current_room_id: str | None
) -> list[QueueRoomProjection]:
    checkpoint = getattr(run, "live_checkpoint", None)
    if checkpoint is None:
        return []
    try:
        cleaning_rooms = checkpoint.cleaning_rooms()
    except TypeError, ValueError:
        return []
    completed = checkpoint.completed_room_ids | checkpoint.settled_room_ids
    current_index = next(
        (
            index
            for index, room in enumerate(cleaning_rooms)
            if room.room_id == current_room_id and room.room_id not in completed
        ),
        len(cleaning_rooms),
    )
    rows: list[QueueRoomProjection] = []
    for item in cleaning_rooms[current_index:]:
        room = next(
            (candidate for candidate in rooms.values() if candidate.id == item.room_id),
            None,
        )
        if room is None:
            return []
        rows.append(
            {
                "room_id": room.id,
                "name": room.name,
                "position": "current" if not rows else "waiting",
                "cleaning_mode": item.cleaning_mode,
                "coverage_setting": item.coverage_setting,
            }
        )
    return rows


def _response(
    entry_id: str,
    run_id: str | None,
    source: QueueSource,
    current_room_id: str | None,
    rooms: list[QueueRoomProjection],
) -> web.Response:
    body: QueueProjection = {
        "entry_id": entry_id,
        "run_id": run_id,
        "source": source,
        "observed_at": time(),
        "current_room_id": current_room_id,
        "rooms": rooms[:256],
    }
    return web.json_response(body, headers=PRIVATE_NO_STORE_HEADERS)
