"""Local API for the cleaning and refill schedules the robot keeps itself."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Mapping
from http import HTTPStatus
from typing import TYPE_CHECKING, Any, cast

import probatio
from aiohttp import ContentTypeError, web
from homeassistant.components.http.decorators import require_admin
from homeassistant.helpers.http import KEY_HASS, HomeAssistantView
from homeassistant.util import dt as dt_util

from .client import (
    CleaningMode,
    CleaningSchedule,
    CoverageSetting,
    EndpointUnsupportedError,
    FloorPlan,
    MaticError,
    ScheduleAppOnlyError,
    ScheduleArrivedError,
    ScheduleChangedError,
    ScheduleKind,
    ScheduleUnconfirmedError,
    SinkLocationUnavailableError,
    StoredSchedule,
    WeeklyTime,
    encode_cleaning_event,
    encode_refill_event,
    encode_zone,
    with_cleaning,
    with_name,
    with_weekly_time,
)
from .http import (
    PRIVATE_NO_STORE_HEADERS,
    SCHEDULES_API_URL,
    async_finish,
    runtime_for_entry,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from . import MaticConfigEntry, MaticRuntimeData

_MAX_BODY_BYTES = 16 * 1024
_WEEKLY = {probatio.Required("weekdays"): [str], probatio.Required("minute"): int}
_STORED = {
    probatio.Required("id"): probatio.All(str, bytes.fromhex),
    probatio.Required("revision"): str,
}
_NAME = probatio.All(str, str.strip, probatio.Length(1, 64))
_CLEANING = {
    probatio.Required("rooms"): probatio.All(
        [str], probatio.Length(1, 256), probatio.Unique()
    ),
    probatio.Required("cleaning_mode"): probatio.Coerce(CleaningMode),
    probatio.Required("coverage_setting"): probatio.Coerce(CoverageSetting),
}
_REMOVE = probatio.Schema(_STORED)
_CHANGE = probatio.Any(
    probatio.Schema({**_STORED, probatio.Required("enabled"): bool}),
    probatio.Schema({**_STORED, **_WEEKLY, probatio.Optional("name"): _NAME}),
    probatio.Schema(
        {**_STORED, **_WEEKLY, probatio.Optional("name"): _NAME, **_CLEANING}
    ),
)
_ADD = probatio.Any(
    probatio.Schema({probatio.Required("kind"): "refill", **_WEEKLY}),
    probatio.Schema(
        {
            probatio.Required("kind"): "cleaning",
            **_WEEKLY,
            probatio.Required("name"): _NAME,
            **_CLEANING,
        }
    ),
)


class MaticSchedulesView(HomeAssistantView):
    """List the robot's schedules; add, change, switch or remove one.

    These are the only ways Home Assistant changes a schedule. There is no
    action for them, so an automation can't.
    """

    url = SCHEDULES_API_URL
    name = "api:matic_robot:schedules"

    @require_admin
    async def get(self, request: web.Request, entry_id: str) -> web.Response:
        """Read the schedules from the robot."""
        runtime = runtime_for_entry(request.app[KEY_HASS], entry_id)
        if runtime is None:
            return self._refuse(HTTPStatus.NOT_FOUND, "robot_not_found")
        try:
            listed = await _listed(runtime)
        except MaticError:
            return self._refuse(HTTPStatus.SERVICE_UNAVAILABLE, "robot_unavailable")
        return self.json(listed, headers=PRIVATE_NO_STORE_HEADERS)

    @require_admin
    async def post(self, request: web.Request, entry_id: str) -> web.Response:
        """Add a schedule on the floor the robot is on."""
        return await self._edit(request, entry_id, _ADD, _async_add)

    @require_admin
    async def put(self, request: web.Request, entry_id: str) -> web.Response:
        """Switch the schedule the person was shown, or change what it does."""
        return await self._edit(request, entry_id, _CHANGE, _async_change)

    @require_admin
    async def delete(self, request: web.Request, entry_id: str) -> web.Response:
        """Remove the schedule the person was shown and confirmed."""
        return await self._edit(request, entry_id, _REMOVE, _async_remove)

    async def _edit(
        self,
        request: web.Request,
        entry_id: str,
        schema: Callable[[object], Any],
        send: Callable[
            [HomeAssistant, MaticRuntimeData, Mapping[str, Any]], Awaitable[None]
        ],
    ) -> web.Response:
        try:
            body = schema(await async_json(request))
        except probatio.Invalid:
            return self._refuse(HTTPStatus.BAD_REQUEST, "invalid_request")
        hass = request.app[KEY_HASS]
        runtime = runtime_for_entry(hass, entry_id)
        if runtime is None:
            return self._refuse(HTTPStatus.NOT_FOUND, "robot_not_found")
        entry = cast("MaticConfigEntry", hass.config_entries.async_get_entry(entry_id))
        return await async_finish(
            hass,
            self._finish(hass, entry, runtime, send(hass, runtime, body)),
            "Matic schedule edit",
        )

    async def _finish(
        self,
        hass: HomeAssistant,
        entry: MaticConfigEntry,
        runtime: MaticRuntimeData,
        edit: Awaitable[None],
    ) -> web.Response:
        try:
            await edit
        except ScheduleArrivedError:
            return self._refuse(HTTPStatus.CONFLICT, "schedule_arrived")
        except ScheduleAppOnlyError:
            return self._refuse(HTTPStatus.CONFLICT, "schedule_app_only")
        except ScheduleChangedError:
            return self._refuse(HTTPStatus.CONFLICT, "schedule_changed")
        except ScheduleUnconfirmedError:
            return self._refuse(HTTPStatus.GATEWAY_TIMEOUT, "schedule_unconfirmed")
        except ValueError:
            return self._refuse(HTTPStatus.BAD_REQUEST, "invalid_request")
        except MaticError:
            return self._refuse(HTTPStatus.SERVICE_UNAVAILABLE, "robot_unavailable")
        # The schedules calendar shows the change after the next full read, which
        # Matic Map doesn't wait for.
        entry.async_create_background_task(
            hass,
            runtime.session.heartbeat.async_request_full_refresh(),
            "matic_robot schedules refresh",
        )
        return web.Response(
            status=HTTPStatus.NO_CONTENT, headers=PRIVATE_NO_STORE_HEADERS
        )

    def _refuse(self, status: HTTPStatus, reason: str) -> web.Response:
        return self.json(
            {"error": reason}, status_code=status, headers=PRIVATE_NO_STORE_HEADERS
        )


async def async_json(request: web.Request) -> object:
    if (
        request.content_type != "application/json"
        or (request.content_length or 0) > _MAX_BODY_BYTES
    ):
        return None
    try:
        return await request.json()
    except ContentTypeError, ValueError, UnicodeDecodeError:
        return None


async def _listed(runtime: MaticRuntimeData) -> dict[str, object]:
    client = runtime.client
    floor = runtime.session.floor.value
    # A collection with nothing in it takes seconds to read, so read them together.
    cleaning, refills, can_add_refill = await asyncio.gather(
        client.schedules.async_read(ScheduleKind.CLEANING),
        _async_refills(runtime),
        _async_has_sink(runtime),
    )
    robot_zone = runtime.session.telemetry.value.timezone
    rooms = {room.protocol_id: room.name for room in floor.rooms} if floor else {}
    return {
        "schedules": [_row(item, rooms, robot_zone) for item in (*cleaning, *refills)],
        "rooms": [{"id": room, "name": name} for room, name in rooms.items()],
        "can_add_refill": can_add_refill,
    }


async def _async_refills(runtime: MaticRuntimeData) -> tuple[StoredSchedule, ...]:
    try:
        return await runtime.client.schedules.async_read(ScheduleKind.REFILL)
    except EndpointUnsupportedError:
        return ()


async def _async_has_sink(runtime: MaticRuntimeData) -> bool:
    """Whether this floor has the sink location a refill schedule goes to."""
    floor = runtime.session.floor.value
    if floor is None:
        return False
    try:
        await runtime.client.async_get_sink_posture(floor)
    except EndpointUnsupportedError, SinkLocationUnavailableError:
        return False
    return True


def _row(
    stored: StoredSchedule, rooms: Mapping[str, str], robot_zone: str | None
) -> dict[str, object]:
    schedule = stored.schedule
    row: dict[str, object] = {
        "id": stored.key.hex(),
        "revision": stored.revision,
        "kind": "cleaning" if isinstance(schedule, CleaningSchedule) else "refill",
        "enabled": stored.enabled,
        "editable": stored.editable,
        "weekdays": schedule.weekdays if schedule else (),
        "minute": schedule.minute_of_day if schedule else None,
        "timezone": (schedule.timezone if schedule else None) or robot_zone,
    }
    if isinstance(schedule, CleaningSchedule):
        row |= {
            "name": schedule.name,
            "cleaning_mode": schedule.cleaning_mode,
            # Rooms of another floor have no name on the current map.
            "rooms": [rooms[room] for room in schedule.room_ids if room in rooms],
            "room_count": len(schedule.room_ids),
        }
        cleaning = stored.cleaning
        # Only the rooms of this floor can be chosen again.
        if cleaning and set(cleaning.region_ids) <= rooms.keys():
            row |= {
                "room_ids": cleaning.region_ids,
                "coverage_setting": cleaning.coverage_setting,
            }
    return row


async def _async_add(
    hass: HomeAssistant, runtime: MaticRuntimeData, body: Mapping[str, Any]
) -> None:
    floor = runtime.session.floor.value
    if floor is None:
        raise ValueError("no floor to add a schedule to")
    schedules = runtime.client.schedules
    weekly = _weekly(body)
    # The app uses the home's zone and falls back to the phone's.
    zone = await schedules.async_home_zone() or _host_zone(hass)
    if body["kind"] == "refill":
        await runtime.client.async_get_sink_posture(floor)
        await schedules.async_add(
            ScheduleKind.REFILL, floor.mission_id, encode_refill_event(weekly, zone)
        )
        return
    event = encode_cleaning_event(
        name=body["name"], weekly=weekly, zone=zone, **_cleaning(floor, body)
    )
    await schedules.async_add(ScheduleKind.CLEANING, floor.mission_id, event)


async def _async_change(
    _hass: HomeAssistant, runtime: MaticRuntimeData, body: Mapping[str, Any]
) -> None:
    schedules = runtime.client.schedules
    if "enabled" in body:
        await schedules.async_set_enabled(body["id"], body["revision"], body["enabled"])
        return
    weekly = _weekly(body)
    cleaning = None
    if "rooms" in body:
        if (floor := runtime.session.floor.value) is None:
            raise ValueError("no floor to choose rooms from")
        cleaning = _cleaning(floor, body)

    def change(event: bytes) -> bytes:
        event = with_weekly_time(event, weekly)
        if "name" in body:
            event = with_name(event, body["name"])
        return with_cleaning(event, **cleaning) if cleaning else event

    await schedules.async_change(body["id"], body["revision"], change)


async def _async_remove(
    _hass: HomeAssistant, runtime: MaticRuntimeData, body: Mapping[str, Any]
) -> None:
    await runtime.client.schedules.async_remove(body["id"], body["revision"])


def _cleaning(floor: FloorPlan, body: Mapping[str, Any]) -> dict[str, Any]:
    if not set(body["rooms"]) <= {room.protocol_id for room in floor.rooms}:
        raise ValueError("a room is not on this floor")
    return {
        "partition_id": floor.partition_protocol_id,
        "region_ids": body["rooms"],
        "cleaning_mode": body["cleaning_mode"],
        "coverage_setting": body["coverage_setting"],
    }


def _weekly(body: Mapping[str, Any]) -> WeeklyTime:
    return WeeklyTime(frozenset(body["weekdays"]), body["minute"])


def _host_zone(hass: HomeAssistant) -> bytes:
    offset = dt_util.now().utcoffset()
    assert offset is not None
    return encode_zone(hass.config.time_zone, int(offset.total_seconds()))
