"""Local API for the cleaning schedules the robot keeps itself."""

from __future__ import annotations

from http import HTTPStatus
from typing import TYPE_CHECKING, cast

from aiohttp import ContentTypeError, web
from homeassistant.components.http.decorators import require_admin
from homeassistant.helpers.http import KEY_HASS, HomeAssistantView

from .client import (
    MaticError,
    ScheduleChangedError,
    ScheduleUnconfirmedError,
    StoredSchedule,
)
from .http import PRIVATE_NO_STORE_HEADERS, SCHEDULES_API_URL, runtime_for_entry

if TYPE_CHECKING:
    from . import MaticConfigEntry, MaticRuntimeData

_MAX_BODY_BYTES = 1024


class MaticSchedulesView(HomeAssistantView):
    """List the robot's cleaning schedules, turn one on or off, or remove one.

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
            return await self._listed(runtime)
        except MaticError:
            return self._refuse(HTTPStatus.SERVICE_UNAVAILABLE, "robot_unavailable")

    @require_admin
    async def put(self, request: web.Request, entry_id: str) -> web.Response:
        """Turn the schedule the person was shown on or off."""
        return await self._edit(request, entry_id, removing=False)

    @require_admin
    async def delete(self, request: web.Request, entry_id: str) -> web.Response:
        """Remove the schedule the person was shown and confirmed."""
        return await self._edit(request, entry_id, removing=True)

    async def _edit(
        self, request: web.Request, entry_id: str, *, removing: bool
    ) -> web.Response:
        body = await self._body(request)
        if (
            body is None
            or set(body) != {"id", "revision"} | (set() if removing else {"enabled"})
            or not isinstance(body["id"], str)
            or not isinstance(body["revision"], str)
            or not isinstance(enabled := body.get("enabled", False), bool)
        ):
            return self._refuse(HTTPStatus.BAD_REQUEST, "invalid_request")
        try:
            key = bytes.fromhex(body["id"])
        except ValueError:
            return self._refuse(HTTPStatus.BAD_REQUEST, "invalid_request")
        hass = request.app[KEY_HASS]
        runtime = runtime_for_entry(hass, entry_id)
        if runtime is None:
            return self._refuse(HTTPStatus.NOT_FOUND, "robot_not_found")
        schedules = runtime.client.schedules
        try:
            if removing:
                await schedules.async_remove(key, body["revision"])
            else:
                await schedules.async_set_enabled(key, body["revision"], enabled)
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
        entry = cast("MaticConfigEntry", hass.config_entries.async_get_entry(entry_id))
        entry.async_create_background_task(
            hass,
            runtime.session.heartbeat.async_request_full_refresh(),
            "matic_robot schedules refresh",
        )
        return web.Response(
            status=HTTPStatus.NO_CONTENT, headers=PRIVATE_NO_STORE_HEADERS
        )

    async def _body(self, request: web.Request) -> dict[str, object] | None:
        if (
            request.content_type != "application/json"
            or (request.content_length or 0) > _MAX_BODY_BYTES
        ):
            return None
        try:
            body = await request.json()
        except ContentTypeError, ValueError, UnicodeDecodeError:
            return None
        return body if isinstance(body, dict) else None

    async def _listed(self, runtime: MaticRuntimeData) -> web.Response:
        floor = runtime.session.floor.value
        rooms = {room.protocol_id: room.name for room in floor.rooms} if floor else {}
        robot_zone = runtime.session.telemetry.value.timezone

        def row(stored: StoredSchedule) -> dict[str, object]:
            schedule = stored.schedule
            return {
                "id": stored.key.hex(),
                "revision": stored.revision,
                "name": schedule.name,
                "enabled": schedule.enabled,
                "editable": stored.editable,
                "weekdays": schedule.weekdays,
                "minute": schedule.minute_of_day,
                "timezone": schedule.timezone or robot_zone,
                "cleaning_mode": schedule.cleaning_mode,
                # Rooms of another floor have no name on the current map.
                "rooms": [rooms[room] for room in schedule.room_ids if room in rooms],
                "room_count": len(schedule.room_ids),
            }

        return self.json(
            {
                "schedules": [
                    row(item) for item in await runtime.client.schedules.async_read()
                ]
            },
            headers=PRIVATE_NO_STORE_HEADERS,
        )

    def _refuse(self, status: HTTPStatus, reason: str) -> web.Response:
        return self.json(
            {"error": reason}, status_code=status, headers=PRIVATE_NO_STORE_HEADERS
        )
