"""Local API for the names of the robot, its floors and rooms in Robot settings."""

from __future__ import annotations

import asyncio
from collections.abc import Iterable
from dataclasses import dataclass, replace
from http import HTTPStatus
from typing import TYPE_CHECKING, Any, cast

from aiohttp import web
from homeassistant.components.http.decorators import require_admin
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.http import KEY_HASS, HomeAssistantView

from .client import EndpointUnsupportedError, MaticError, room_name_key
from .const import DOMAIN
from .http import (
    NAMES_API_URL,
    PRIVATE_NO_STORE_HEADERS,
    async_finish,
    runtime_for_entry,
)

if TYPE_CHECKING:
    from . import MaticConfigEntry, MaticRuntimeData

# Shorter than the 128 characters a floor label is read back with.
MAX_NAME_LENGTH = 64


class MaticNamesView(HomeAssistantView):
    """Read and change names the robot keeps, for administrators.

    The Matic app shows the same names, so each is read from the robot and a
    change is reported only once the robot lists it.
    """

    url = NAMES_API_URL
    name = "api:matic_robot:names"

    def __init__(self) -> None:
        """Take one change at a time, so two can't both claim a free name."""
        self._changing = asyncio.Lock()

    @require_admin
    async def get(self, request: web.Request, entry_id: str) -> web.Response:
        """Return the names the robot has now."""
        hass = request.app[KEY_HASS]
        runtime = runtime_for_entry(hass, entry_id)
        if runtime is None:
            return self._refuse("robot_unavailable", HTTPStatus.NOT_FOUND)
        return await self._names(hass, entry_id, runtime)

    @require_admin
    async def put(self, request: web.Request, entry_id: str) -> web.Response:
        """Rename the robot, or the floor or room the body names."""
        try:
            if (request.content_length or 0) > 1024:
                raise ValueError("body is too large")
            change = _Rename.parse(await request.json())
        except ValueError:
            return self._refuse("invalid_name", HTTPStatus.BAD_REQUEST)
        hass = request.app[KEY_HASS]
        runtime = runtime_for_entry(hass, entry_id)
        if runtime is None:
            return self._refuse("robot_unavailable", HTTPStatus.NOT_FOUND)
        return await async_finish(
            hass, self._rename(hass, entry_id, runtime, change), "Matic rename"
        )

    async def _rename(
        self,
        hass: HomeAssistant,
        entry_id: str,
        runtime: MaticRuntimeData,
        change: _Rename,
    ) -> web.Response:
        try:
            async with self._changing:
                if change.room is not None:
                    refusal = await _async_rename_room(
                        runtime, change.room, change.name
                    )
                elif change.floor is not None:
                    refusal = await _async_rename_floor(
                        runtime, change.floor, change.name
                    )
                else:
                    refusal = None
                    await runtime.client.async_rename_robot(change.name)
                    _show_robot_name(hass, entry_id, runtime, change.name)
        except EndpointUnsupportedError:
            return self._refuse("unsupported", HTTPStatus.CONFLICT)
        except MaticError:
            return self._refuse("unconfirmed", HTTPStatus.CONFLICT)
        except HomeAssistantError:
            # The robot is being unloaded, so it takes no commands.
            return self._refuse("robot_unavailable", HTTPStatus.CONFLICT)
        if refusal is not None:
            return self._refuse(refusal, HTTPStatus.CONFLICT)
        if change.floor is not None:
            await runtime.session.heartbeat.async_request_floor_plan_refresh()
        return await self._names(hass, entry_id, runtime)

    async def _names(
        self, hass: HomeAssistant, entry_id: str, runtime: MaticRuntimeData
    ) -> web.Response:
        try:
            info = await runtime.client.async_get_info()
        except MaticError:
            return self._refuse("robot_unavailable", HTTPStatus.CONFLICT)
        # A robot without a finished map has no floors or rooms to name yet.
        try:
            floors = (await runtime.client.async_get_displayed_mission()).mapped_floors
        except MaticError:
            floors = ()
        try:
            plan = await runtime.client.async_get_floor_plan()
        except MaticError:
            plan = None
        device = _device(hass, entry_id, runtime)
        return self.json(
            {
                # Without a reported name there is nothing to read back.
                "robot": info.name or None,
                # The name an administrator gave the device in Home Assistant,
                # which stays in front of the robot's own.
                "home_assistant": None if device is None else device.name_by_user,
                "floors": [
                    {
                        "id": floor.mission_id,
                        "name": floor.label,
                        "active": plan is not None
                        and plan.mission_id == floor.mission_id,
                    }
                    for floor in floors
                ],
                # Only the active floor's rooms are known by their IDs.
                "rooms": [
                    {"id": room.id, "name": room.name}
                    for room in (() if plan is None else plan.rooms)
                ],
            },
            headers=PRIVATE_NO_STORE_HEADERS,
        )

    def _refuse(self, error: str, status: HTTPStatus) -> web.Response:
        return self.json({"error": error}, status, headers=PRIVATE_NO_STORE_HEADERS)


@dataclass(frozen=True, slots=True)
class _Rename:
    """A new name for one floor, one room or, without either, the robot."""

    name: str
    floor: int | None = None
    room: str | None = None

    @classmethod
    def parse(cls, body: Any) -> _Rename:
        """Read a request body, or raise ValueError."""
        if not isinstance(body, dict) or set(body) not in (
            {"name"},
            {"name", "floor"},
            {"name", "room"},
        ):
            raise ValueError("unknown fields")
        if "floor" in body and type(body["floor"]) is not int:
            raise ValueError("not a floor")
        if "room" in body and not isinstance(body["room"], str):
            raise ValueError("not a room")
        return cls(robot_name(body["name"]), body.get("floor"), body.get("room"))


def robot_name(value: object) -> str:
    """Return a name the robot and Home Assistant can both show, or raise ValueError."""
    name = value.strip() if isinstance(value, str) else ""
    if not 0 < len(name) <= MAX_NAME_LENGTH or not name.isprintable():
        raise ValueError("not a name the robot and Home Assistant can both show")
    return name


async def _async_rename_floor(
    runtime: MaticRuntimeData, mission_id: int, name: str
) -> str | None:
    """Rename a floor, or return why it can't be renamed."""
    state = await runtime.client.async_get_displayed_mission()
    labels = {floor.mission_id: floor.label for floor in state.mapped_floors}
    if mission_id not in labels:
        return "unknown"
    del labels[mission_id]
    if _taken(name, labels.values()):
        return "name_taken"
    await runtime.client.async_rename_floor(mission_id, name)
    return None


async def _async_rename_room(
    runtime: MaticRuntimeData, room_id: str, name: str
) -> str | None:
    """Rename a room of the active floor, or return why it can't be renamed.

    The robot reports a clean's progress by room name, so a name that changes
    during one would lose the room's result. So would one that changes while a
    clean that just ended still waits for its result from the robot.
    """
    client = runtime.client
    heartbeat = runtime.session.heartbeat
    plan = await client.async_get_floor_plan()
    room = next((room for room in plan.rooms if room.id == room_id), None)
    if room is None:
        return "unknown"
    # Services, photo checks and the assistant find rooms and photo spots by name.
    others = [item.name for item in plan.rooms if item is not room]
    if _taken(name, [*others, *(spot.name for spot in runtime.viewpoints.all)]):
        return "name_taken"
    ledger = runtime.cleaning_plans.ledger
    serial_number = runtime.session.info.serial_number
    # Held so that no clean starts between the check and the new name, and let
    # go before the readback, so that Stop never waits for that. A clean started
    # meanwhile goes by the new name, which the robot reports from then on.
    async with runtime.cleaning_plans.control.external_command(serial_number):
        if (
            runtime.photo_tours.running
            or ledger.active_run_id(serial_number) is not None
            or ledger.pending_native_reconciliation(serial_number) is not None
            or await client.async_get_active_cleaning_session_state() is not False
        ):
            return "robot_busy"
        await client.async_send_room_name(plan, room, name)
        heartbeat.async_show_room_name(plan.mission_id, room.id, name)
    confirmed = False
    try:
        await client.async_confirm_room_name(plan, room, name)
        confirmed = True
    finally:
        await heartbeat.async_settle_room_name(confirmed=confirmed)
    return None


def _taken(name: str, others: Iterable[str]) -> bool:
    return room_name_key(name) in {room_name_key(other) for other in others}


def _device(
    hass: HomeAssistant, entry_id: str, runtime: MaticRuntimeData
) -> dr.DeviceEntry | None:
    return dr.async_get(hass).async_get_device_by_identifier(
        (DOMAIN, runtime.session.info.serial_number), entry_id
    )


def _show_robot_name(
    hass: HomeAssistant, entry_id: str, runtime: MaticRuntimeData, name: str
) -> None:
    """Show the robot's new name now; a restart would read it too.

    Entity IDs, a device name set in Home Assistant and an integration title
    someone changed all stay.
    """
    session = runtime.session
    entry = cast("MaticConfigEntry", hass.config_entries.async_get_entry(entry_id))
    if entry.title == session.info.name:
        hass.config_entries.async_update_entry(entry, title=name)
    session.info = replace(session.info, name=name)
    if (device := _device(hass, entry_id, runtime)) is not None:
        dr.async_get(hass).async_update_device(device.id, name=name)
