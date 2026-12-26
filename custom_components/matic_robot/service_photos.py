"""Photo check, route and viewpoint actions."""

from __future__ import annotations

import math
from datetime import timedelta
from typing import TYPE_CHECKING, Any, cast

from homeassistant.auth.permissions.const import POLICY_READ
from homeassistant.components.http.auth import async_sign_path
from homeassistant.core import (
    HomeAssistant,
    ServiceCall,
    ServiceResponse,
    SupportsResponse,
)
from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)
from homeassistant.util.json import JsonValueType

from . import service_context as context
from .client import pose_observation_is_current
from .managed_run import validation_error
from .map_access import user_may_read_photos
from .photo_check_result import (
    PhotoCheck,
    PhotoCheckFailed,
    failure_json,
    missed_json,
)
from .photo_routes import PhotoRoute, async_save_route, route_stops
from .photo_tours import TourStop, async_run_photo_tour, check_photo_tour
from .service_context import ServiceRuntime, register_robot_action
from .service_names import (
    SERVICE_DELETE_PHOTO_ROUTE,
    SERVICE_DELETE_PHOTO_VIEWPOINT,
    SERVICE_RUN_PHOTO_TOUR,
    SERVICE_SAVE_PHOTO_ROUTE,
    SERVICE_SAVE_PHOTO_VIEWPOINT,
)
from .service_schemas import (
    DELETE_PHOTO_ROUTE_SERVICE_SCHEMA,
    DELETE_PHOTO_VIEWPOINT_SERVICE_SCHEMA,
    RUN_PHOTO_TOUR_SERVICE_SCHEMA,
    SAVE_PHOTO_ROUTE_SERVICE_SCHEMA,
    SAVE_PHOTO_VIEWPOINT_SERVICE_SCHEMA,
)
from .viewpoints import async_save_viewpoint, current_floor_plan

if TYPE_CHECKING:
    from homeassistant.auth.models import User

    from . import MaticConfigEntry

# A phone or other notify target fetches the photo without signing in.
PHOTO_LINK_LIFETIME = timedelta(hours=24)


def signed_photo(hass: HomeAssistant, photo: dict[str, Any]) -> dict[str, Any]:
    """Sign the photo's links so each opens that one photo for a day."""
    return photo | {
        key: async_sign_path(
            hass, photo[key], PHOTO_LINK_LIFETIME, use_content_user=True
        )
        for key in ("url", "preview_url")
        if key in photo
    }


def robot_json(
    hass: HomeAssistant,
    entity_id: str,
    check: PhotoCheck,
    err: HomeAssistantError | None = None,
    *,
    sign: bool = True,
) -> dict[str, JsonValueType]:
    """One robot's photos and missed stops, and why its check ended early."""
    photos = [
        signed_photo(hass, photo)
        if sign
        else {
            key: value
            for key, value in photo.items()
            if key not in ("url", "preview_url", "map_url")
            and not key.startswith("analysis")
        }
        for photo in check.photos
    ]
    robot: dict[str, JsonValueType] = {
        "entity_id": entity_id,
        "photos": cast(list[JsonValueType], photos),
        "missed": cast(list[JsonValueType], missed_json(check.missed)),
    }
    if err is not None:
        robot["error"] = failure_json(err)
    return robot


async def _async_photo_user(hass: HomeAssistant, call: ServiceCall) -> User | None:
    """Resolve the caller once before checking a set of photo results."""
    if (user_id := call.context.user_id) is None:
        return None
    return await hass.auth.async_get_user(user_id)


def _may_share(
    hass: HomeAssistant, call: ServiceCall, entry: MaticConfigEntry, user: User | None
) -> bool:
    """Check the caller's current permission without yielding to another task."""
    return call.context.user_id is None or (
        user is not None and user_may_read_photos(hass, user, entry.runtime_data)
    )


def register_photo_services(runtime: ServiceRuntime) -> None:
    """Register the photo check, route and viewpoint actions."""
    _register_check(runtime.hass)
    _register_routes(runtime.hass)
    _register_viewpoints(runtime.hass)


def _register_check(hass: HomeAssistant) -> None:

    async def async_run_tour(
        call: ServiceCall, entity_ids: list[str]
    ) -> ServiceResponse:
        """Run the tour's stops with every selected robot in turn."""
        given = [TourStop(**stop) for stop in call.data.get("stops", ())]
        if any(stop.pose is not None for stop in given):
            # New coordinates require the same access as a saved viewpoint.
            await context.async_require_admin(hass, call, lambda: entity_ids)
            _one_robot(entity_ids)
        entries = [
            context.entry_for_entity(hass, entity_id) for entity_id in entity_ids
        ]
        if call.data.get("question") is not None:
            # An answer describes the photo, so it is refused before one is taken.
            user = await _async_photo_user(hass, call)
            for entity_id, entry in zip(entity_ids, entries, strict=True):
                if not _may_share(hass, call, entry, user):
                    raise Unauthorized(
                        context=call.context,
                        entity_id=entity_id,
                        permission=POLICY_READ,
                    )
        report = call.data["report_failures"]
        checks: list[
            tuple[str, MaticConfigEntry, list[TourStop], PhotoRoute | None]
        ] = []
        # Routes and viewpoints are per robot: refuse one any robot lacks
        # before one moves.
        try:
            for entity_id, entry in zip(entity_ids, entries, strict=True):
                stops, route = given, None
                if reference := call.data.get("route"):
                    route = entry.runtime_data.photo_routes.find(reference)
                    stops = route_stops(entry, route)
                check_photo_tour(entry, stops)
                checks.append((entity_id, entry, stops, route))
        except HomeAssistantError as err:
            if not report:
                raise
            nothing = PhotoCheck([], [])
            return {
                "robots": [
                    robot_json(hass, entity_id, nothing, err)
                    for entity_id in entity_ids
                ]
            }
        results: list[
            tuple[str, MaticConfigEntry, PhotoCheck, HomeAssistantError | None]
        ] = []
        for entity_id, entry, stops, route in checks:
            try:
                check = await async_run_photo_tour(
                    hass,
                    entry,
                    entity_id,
                    stops,
                    full_resolution=call.data["full_resolution"],
                    skip_cooldown=call.data["skip_cooldown"],
                    question=call.data.get("question"),
                    ai_task_entity_id=call.data.get("ai_task_entity_id"),
                    route=route.name if route else None,
                    route_id=route.route_id if route else None,
                    context=call.context,
                )
            except HomeAssistantError as err:
                if not report:
                    raise
                kept = (
                    err.check
                    if isinstance(err, PhotoCheckFailed)
                    else PhotoCheck([], [])
                )
                results.append((entity_id, entry, kept, err))
                continue
            results.append((entity_id, entry, check, None))
        robots: list[JsonValueType] = []
        user = await _async_photo_user(hass, call)
        for entity_id, entry, check, error in results:
            # Check every result after the last asynchronous lookup.
            sign = _may_share(hass, call, entry, user)
            robots.append(robot_json(hass, entity_id, check, error, sign=sign))
        return {"robots": robots}

    register_robot_action(
        hass,
        SERVICE_RUN_PHOTO_TOUR,
        async_run_tour,
        RUN_PHOTO_TOUR_SERVICE_SCHEMA,
        supports_response=SupportsResponse.OPTIONAL,
    )


def _register_routes(hass: HomeAssistant) -> None:

    async def async_save_route_action(
        call: ServiceCall, entity_ids: list[str]
    ) -> ServiceResponse:
        """Save a route, replacing the one with its name."""
        entity_id = _one_robot(entity_ids)
        entry = context.entry_for_entity(hass, entity_id)
        try:
            route_id = entry.runtime_data.photo_routes.find(call.data["name"]).route_id
        except ServiceValidationError:
            route_id = None
        route = await async_save_route(
            entry,
            call.data["name"],
            [TourStop(**stop) for stop in call.data["stops"]],
            route_id=route_id,
        )
        robot: JsonValueType = {
            "entity_id": entity_id,
            "route_id": route.route_id,
            "name": route.name,
        }
        return {"robots": [robot]}

    register_robot_action(
        hass,
        SERVICE_SAVE_PHOTO_ROUTE,
        async_save_route_action,
        SAVE_PHOTO_ROUTE_SERVICE_SCHEMA,
        supports_response=SupportsResponse.OPTIONAL,
        admin_only=True,
    )

    async def async_delete_route(call: ServiceCall, entity_ids: list[str]) -> None:
        """Delete a route from the selected robot."""
        entry = context.entry_for_entity(hass, _one_robot(entity_ids))
        await entry.runtime_data.photo_routes.async_delete(call.data["route"])

    register_robot_action(
        hass,
        SERVICE_DELETE_PHOTO_ROUTE,
        async_delete_route,
        DELETE_PHOTO_ROUTE_SERVICE_SCHEMA,
        admin_only=True,
    )


def _register_viewpoints(hass: HomeAssistant) -> None:

    async def async_save_action(
        call: ServiceCall, entity_ids: list[str]
    ) -> ServiceResponse:
        """Save a viewpoint from the given spot, or where the robot stands."""
        entity_id = _one_robot(entity_ids)
        entry = context.entry_for_entity(hass, entity_id)
        floor_plan = current_floor_plan(entry)
        if "x" in call.data:
            x, y = call.data["x"], call.data["y"]
            heading = math.radians(call.data["heading"])
        else:
            pose = entry.runtime_data.session.pose_on(floor_plan)
            if (
                not pose_observation_is_current(pose, floor_plan)
                or pose.heading is None
            ):
                raise validation_error(
                    "The robot's position and direction are unknown",
                    "viewpoint_pose_unavailable",
                )
            x, y, heading = pose.x, pose.y, pose.heading
        viewpoint = await async_save_viewpoint(
            entry, floor_plan, call.data["name"], x=x, y=y, heading=heading
        )
        room = next(
            room.name for room in floor_plan.rooms if room.id == viewpoint.room_id
        )
        robot: JsonValueType = {
            "entity_id": entity_id,
            "viewpoint_id": viewpoint.viewpoint_id,
            "name": viewpoint.name,
            "room": room,
        }
        return {"robots": [robot]}

    register_robot_action(
        hass,
        SERVICE_SAVE_PHOTO_VIEWPOINT,
        async_save_action,
        SAVE_PHOTO_VIEWPOINT_SERVICE_SCHEMA,
        supports_response=SupportsResponse.OPTIONAL,
        admin_only=True,
    )

    async def async_delete_viewpoint(call: ServiceCall, entity_ids: list[str]) -> None:
        """Delete a viewpoint from the selected robot."""
        entry = context.entry_for_entity(hass, _one_robot(entity_ids))
        await entry.runtime_data.viewpoints.async_delete(call.data["viewpoint"])

    register_robot_action(
        hass,
        SERVICE_DELETE_PHOTO_VIEWPOINT,
        async_delete_viewpoint,
        DELETE_PHOTO_VIEWPOINT_SERVICE_SCHEMA,
        admin_only=True,
    )


def _one_robot(entity_ids: list[str]) -> str:
    """Viewpoints and routes are on one robot's map, so their actions take one."""
    if len(entity_ids) != 1:
        raise validation_error(
            "Viewpoints and routes belong to exactly one robot", "single_robot_required"
        )
    return entity_ids[0]
