"""Actions that change which floors and rooms the robot has mapped."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from functools import partial

from homeassistant.core import HomeAssistant, ServiceCall
from homeassistant.helpers import config_validation as cv

from . import service_context as context
from .robot_mapping import MappingControls
from .service_context import ServiceRuntime, register_robot_action
from .service_names import (
    SERVICE_FIND_ON_MAP,
    SERVICE_REGENERATE_ROOM_LABELS,
    SERVICE_START_MAPPING,
)
from .service_schemas import START_MAPPING_SERVICE_SCHEMA

type _Work = Callable[[MappingControls, ServiceCall], Awaitable[None]]


def register_mapping_services(runtime: ServiceRuntime) -> None:
    """Register this action domain against the shared integration runtime."""
    actions: tuple[tuple[str, _Work], ...] = (
        (SERVICE_START_MAPPING, _async_start),
        (SERVICE_FIND_ON_MAP, lambda robot, _call: robot.async_find_itself()),
        (
            SERVICE_REGENERATE_ROOM_LABELS,
            lambda robot, _call: robot.async_label_rooms(),
        ),
    )
    for name, work in actions:
        register_robot_action(
            runtime.hass,
            name,
            partial(_async_run, runtime.hass, work),
            START_MAPPING_SERVICE_SCHEMA
            if name == SERVICE_START_MAPPING
            else cv.make_entity_service_schema({}),
            users_need_admin=True,
        )


async def _async_run(
    hass: HomeAssistant, work: _Work, call: ServiceCall, entity_ids: list[str]
) -> None:
    """Work on one robot's map; robots don't share theirs."""
    entity_id = context.require_one_robot(entity_ids)
    await work(
        MappingControls(hass, context.entry_for_entity(hass, entity_id), entity_id),
        call,
    )


async def _async_start(robot: MappingControls, call: ServiceCall) -> None:
    data = call.data
    await robot.async_start(
        (data["room"], (data["x"], data["y"]), data["map_session_key"])
        if "room" in data
        else None
    )
