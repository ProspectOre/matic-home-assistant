"""Serve a bounded, private projection of the currently active room queue."""

from __future__ import annotations

import asyncio
from http import HTTPStatus
from time import time

from aiohttp import web
from homeassistant.components.http.decorators import require_admin
from homeassistant.helpers.http import KEY_HASS, HomeAssistantView

from .client import (
    CleaningMode,
    CoverageSetting,
    MaticError,
    QueueRoom,
    Room,
    room_name_key,
)
from .http import PRIVATE_NO_STORE_HEADERS, QUEUE_API_URL, runtime_for_entry
from .map_schema import QueueRoom as QueueRoomProjection
from .map_schema import QueueSnapshot as QueueProjection
from .map_schema import QueueSource
from .plan_records import LastRun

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
        serial = str(runtime.session.info.serial_number)
        run = runtime.cleaning_plans.history.running_run(serial)
        run_id = run.run_id if run is not None else None
        operational = runtime.session.state.value.operational
        if (
            not operational.cleaning
            or operational.native_session_activity() is not True
        ):
            return _response(entry_id, run_id, "unavailable", None, [])
        try:
            async with asyncio.timeout(QUEUE_READ_SECONDS):
                snapshot = await runtime.client.async_get_active_queue(floor)
        except MaticError, TimeoutError:
            snapshot = None
        current_run = runtime.cleaning_plans.history.running_run(serial)
        latest_operational = runtime.session.state.value.operational
        area_key = room_name_key(latest_operational.current_area)
        matches = [
            room
            for room in floor.rooms
            if area_key is not None and room_name_key(room.name) == area_key
        ]
        current = matches[0] if len(matches) == 1 else None
        if (
            not runtime.slam_map.floor_plan_is_current(floor)
            or not latest_operational.cleaning
            or latest_operational.native_session_activity() is not True
            or current is None
            or (current_run is not None and current_run.run_id != run_id)
            or (current_run is None and run_id is not None)
        ):
            return _response(entry_id, run_id, "unavailable", None, [])
        if snapshot is not None:
            if snapshot.current_region_id != current.protocol_id:
                return _response(entry_id, run_id, "unavailable", None, [])
            rooms = {room.protocol_id: room for room in floor.rooms}
            rows = _robot_rows(snapshot.rooms, rooms, current.id)
            if rows and rows[0]["room_id"] == current.id:
                return _response(entry_id, run_id, "robot", current.id, rows)
        fallback = _managed_rows(
            current_run, {room.id: room for room in floor.rooms}, current.id
        )
        if fallback:
            return _response(entry_id, run_id, "executor", current.id, fallback)
        row: QueueRoomProjection = {
            "room_id": current.id,
            "name": current.name,
            "position": "current",
            "cleaning_mode": None,
            "coverage_setting": None,
        }
        return _response(entry_id, run_id, "current_room", current.id, [row])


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
    run: LastRun | None, rooms: dict[str, Room], current_room_id: str
) -> list[QueueRoomProjection]:
    checkpoint = run.live_checkpoint if run is not None else None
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
        if item.room_id in completed:
            continue
        room = rooms.get(item.room_id)
        if room is None:
            return []
        try:
            mode = CleaningMode(item.cleaning_mode)
            coverage = CoverageSetting(item.coverage_setting)
        except ValueError:
            return []
        rows.append(
            {
                "room_id": room.id,
                "name": room.name,
                "position": "current" if not rows else "waiting",
                "cleaning_mode": mode.value,
                "coverage_setting": coverage.value,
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
