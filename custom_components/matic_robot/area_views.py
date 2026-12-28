"""Authenticated local HTTP view for saved cleaning areas."""

from __future__ import annotations

import hashlib
import json
import secrets
import time
from functools import partial
from http import HTTPStatus
from typing import Any, TypedDict

import probatio
from aiohttp import web
from homeassistant.components.http.decorators import require_admin
from homeassistant.helpers.http import KEY_HASS, HomeAssistantView
from homeassistant.util import slugify

from .area_binding import (
    AreaBindingStatus,
    MapBinding,
    area_binding_allows_review,
    area_binding_needs_geometry_index,
    area_binding_status,
    binding_for_area,
)
from .area_binding_formats import AREA_SCHEMA_VERSION
from .area_binding_geometry import floor_plan_geometry_fingerprint
from .area_geometry import AreaGeometry, RoomGeometryIndex
from .area_outline import validate_outline
from .client import (
    CleaningMode,
    CoverageSetting,
    FloorPlan,
    MapZone,
    zone_overlaps_circle,
    zone_overlaps_polygon,
)
from .floor_hazards import hazard_rooms
from .hazard_tracker import FloorHazard
from .http import (
    AREA_REVIEW_API_URL,
    AREAS_API_URL,
    PRIVATE_NO_STORE_HEADERS,
    runtime_for_entry,
    scene_api_url,
)
from .map_schema import (
    AreaInUse,
    AreaPoint,
    AreaSave,
    AreaSaved,
    AreasCatalog,
    FloorHazardItem,
    MapRoom,
    MapZoneOverlay,
    SavedArea,
)
from .plan_model import (
    AreaFramePointLimitError,
    AreaInUseError,
    AreaSavePreconditionError,
    plan_floor_token,
)
from .plan_repository import MetadataAdmissionClosedError
from .slam_view_data import map_session_key
from .zone_edits import EDITABLE_ZONE_KINDS, region_token


class MaticAreasView(HomeAssistantView):
    """Manage map-bound custom areas inside the private map workspace."""

    url = AREAS_API_URL
    name = "api:matic_robot:areas"

    @staticmethod
    def _rooms(floor_plan: FloorPlan | None) -> list[MapRoom]:
        """Project rooms from one explicit floor-plan snapshot."""
        if floor_plan is None:
            return []
        return [
            {
                "room_id": room.id,
                "name": room.name,
                "boundary": [list(point) for point in room.boundary],
            }
            for room in floor_plan.rooms
        ]

    @staticmethod
    def _zones(
        zones: tuple[MapZone, ...],
        floor_plan: FloorPlan,
        areas: list[SavedArea],
    ) -> list[MapZoneOverlay]:
        """Project the robot's zones on this map and what each one overlaps."""
        return [
            {
                "kind": zone.kind,
                # The other kinds can't be removed from Home Assistant.
                "region": region_token(zone)
                if zone.kind in EDITABLE_ZONE_KINDS
                else None,
                "outline": [list(point) for point in zone.outline],
                "holes": [[list(point) for point in hole] for hole in zone.holes],
                "room_ids": [
                    room.id
                    for room in floor_plan.rooms
                    if zone_overlaps_polygon(zone, room.boundary)
                ],
                "area_ids": [
                    area["id"]
                    for area in areas
                    if any(
                        zone_overlaps_circle(
                            zone,
                            (float(circle["x"]), float(circle["y"])),
                            float(circle["radius"]),
                        )
                        for circle in area["circles"]
                    )
                ],
            }
            for zone in zones
            if zone.mission_id == floor_plan.mission_id
        ]

    @require_admin
    async def get(self, request: web.Request, entry_id: str) -> web.Response:
        """Return the live map geometry and private saved-area definitions."""
        hass = request.app[KEY_HASS]
        runtime = runtime_for_entry(hass, entry_id)
        if runtime is None:
            return web.Response(
                status=HTTPStatus.NOT_FOUND, headers=PRIVATE_NO_STORE_HEADERS
            )
        floor_plan = runtime.session.floor.value
        if floor_plan is None or not runtime.slam_map.floor_plan_is_current(floor_plan):
            return web.Response(
                status=HTTPStatus.CONFLICT,
                headers={
                    **PRIVATE_NO_STORE_HEADERS,
                    "X-Matic-Areas-Conflict": "map-rechecking",
                },
            )
        if not floor_plan.rooms:
            return web.Response(
                status=HTTPStatus.CONFLICT,
                headers={
                    **PRIVATE_NO_STORE_HEADERS,
                    "X-Matic-Areas-Conflict": "no-rooms",
                },
            )
        serial_number = str(runtime.session.info.serial_number)
        catalog = runtime.cleaning_plans.catalog
        telemetry = runtime.session.telemetry.value
        payload = await hass.async_add_executor_job(
            partial(
                _project_areas,
                entry_id,
                floor_plan,
                catalog.areas(serial_number),
                (
                    *telemetry.zones,
                    *(zone for zone in telemetry.floor_zones if zone.kind != "unknown"),
                ),
                runtime.hazards.on_map(map_session_key(runtime)) or (),
            )
        )
        if (
            runtime_for_entry(hass, entry_id) is not runtime
            or runtime.session.floor.value != floor_plan
            or not runtime.slam_map.floor_plan_is_current(floor_plan)
        ):
            return web.Response(
                status=HTTPStatus.CONFLICT,
                headers={
                    **PRIVATE_NO_STORE_HEADERS,
                    "X-Matic-Areas-Conflict": "map-rechecking",
                },
            )
        return self.json(payload, headers=PRIVATE_NO_STORE_HEADERS)

    @require_admin
    async def post(self, request: web.Request, entry_id: str) -> web.Response:
        """Create or replace one validated area on the current map."""
        if request.content_length is not None and request.content_length > 131_072:
            return web.Response(
                status=HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
                headers=PRIVATE_NO_STORE_HEADERS,
            )
        hass = request.app[KEY_HASS]
        runtime = runtime_for_entry(hass, entry_id)
        if runtime is None:
            return web.Response(
                status=HTTPStatus.NOT_FOUND, headers=PRIVATE_NO_STORE_HEADERS
            )
        floor_plan = runtime.session.floor.value
        map_identity = runtime.slam_map.mission_identity
        if (
            floor_plan is None
            or not floor_plan.rooms
            or map_identity is None
            or not runtime.slam_map.floor_plan_is_current(floor_plan)
        ):
            return web.Response(
                status=HTTPStatus.CONFLICT, headers=PRIVATE_NO_STORE_HEADERS
            )
        try:
            # Untrusted: the type names the fields; each is validated below.
            body: AreaSave = await request.json(loads=json.loads)
            if (
                runtime_for_entry(hass, entry_id) is not runtime
                or runtime.session.floor.value != floor_plan
                or runtime.slam_map.mission_identity != map_identity
                or not runtime.slam_map.floor_plan_is_current(floor_plan)
            ):
                return web.Response(
                    status=HTTPStatus.CONFLICT, headers=PRIVATE_NO_STORE_HEADERS
                )
            if not isinstance(body, dict):
                raise ValueError
            name = str(body["name"]).strip()
            if not 1 <= len(name) <= 128:
                raise ValueError
            cleaning_mode = CleaningMode(str(body["cleaning_mode"]))
            coverage_setting = CoverageSetting(str(body["coverage_setting"]))
            circles, outline, binding = await hass.async_add_executor_job(
                partial(_bind_area, floor_plan, body["circles"], body.get("outline"))
            )
        except KeyError, TypeError, ValueError, probatio.Invalid:
            return web.Response(
                status=HTTPStatus.BAD_REQUEST, headers=PRIVATE_NO_STORE_HEADERS
            )
        serial_number = str(runtime.session.info.serial_number)
        saved = runtime.cleaning_plans.catalog.areas(serial_number)
        requested_id = body.get("area_id")
        if requested_id is None:
            area_id = slugify(name)
            if not area_id or area_id in saved:
                return web.Response(
                    status=HTTPStatus.CONFLICT, headers=PRIVATE_NO_STORE_HEADERS
                )
        else:
            area_id = str(requested_id)
            if area_id not in saved:
                return web.Response(
                    status=HTTPStatus.NOT_FOUND, headers=PRIVATE_NO_STORE_HEADERS
                )
        if any(
            key != area_id and str(value.get("name", key)).casefold() == name.casefold()
            for key, value in saved.items()
        ):
            return web.Response(
                status=HTTPStatus.CONFLICT, headers=PRIVATE_NO_STORE_HEADERS
            )

        def validate_commit() -> None:
            """Keep request identities valid through the area metadata commit."""
            if (
                runtime_for_entry(hass, entry_id) is not runtime
                or runtime.session.floor.value != floor_plan
                or runtime.slam_map.mission_identity != map_identity
                or not runtime.slam_map.floor_plan_is_current(floor_plan)
            ):
                raise AreaSavePreconditionError
            current_areas = runtime.cleaning_plans.catalog.areas(serial_number)
            if requested_id is None:
                if area_id in current_areas:
                    raise AreaSavePreconditionError
            elif area_id not in current_areas:
                raise AreaSavePreconditionError(not_found=True)
            if any(
                key != area_id
                and str(value.get("name", key)).casefold() == name.casefold()
                for key, value in current_areas.items()
            ):
                raise AreaSavePreconditionError

        try:
            await runtime.cleaning_plans.catalog.async_save_area(
                serial_number,
                area_id,
                {
                    "schema_version": AREA_SCHEMA_VERSION,
                    "name": name,
                    "circles": circles,
                    **({"outline": outline} if outline is not None else {}),
                    "cleaning_mode": cleaning_mode.value,
                    "coverage_setting": coverage_setting.value,
                    "map_binding": binding,
                },
                precondition=validate_commit,
            )
        except AreaSavePreconditionError as err:
            return web.Response(
                status=(HTTPStatus.NOT_FOUND if err.not_found else HTTPStatus.CONFLICT),
                headers=PRIVATE_NO_STORE_HEADERS,
            )
        except MetadataAdmissionClosedError:
            return web.Response(
                status=HTTPStatus.SERVICE_UNAVAILABLE,
                headers=PRIVATE_NO_STORE_HEADERS,
            )
        except AreaFramePointLimitError:
            return self.json(
                {"error": "area_boundary_point_limit"},
                status_code=HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
                headers=PRIVATE_NO_STORE_HEADERS,
            )
        saved_area: AreaSaved = {"id": area_id}
        return self.json(saved_area, headers=PRIVATE_NO_STORE_HEADERS)

    @require_admin
    async def delete(self, request: web.Request, entry_id: str) -> web.Response:
        """Delete one saved custom area by its stable identifier."""
        hass = request.app[KEY_HASS]
        runtime = runtime_for_entry(hass, entry_id)
        if runtime is None:
            return web.Response(
                status=HTTPStatus.NOT_FOUND, headers=PRIVATE_NO_STORE_HEADERS
            )
        area_id = str(request.query.get("area_id", ""))
        serial_number = str(runtime.session.info.serial_number)
        if area_id not in runtime.cleaning_plans.catalog.areas(serial_number):
            return web.Response(
                status=HTTPStatus.NOT_FOUND, headers=PRIVATE_NO_STORE_HEADERS
            )
        try:
            await runtime.cleaning_plans.catalog.async_delete_area(
                serial_number, area_id
            )
        except MetadataAdmissionClosedError:
            return web.Response(
                status=HTTPStatus.SERVICE_UNAVAILABLE,
                headers=PRIVATE_NO_STORE_HEADERS,
            )
        except AreaInUseError as err:
            in_use: AreaInUse = {"plans": list(err.plan_names)}
            return self.json(
                in_use,
                status_code=HTTPStatus.CONFLICT,
                headers={
                    **PRIVATE_NO_STORE_HEADERS,
                    "X-Matic-Areas-Conflict": "plan-would-be-empty",
                },
            )
        return web.Response(
            status=HTTPStatus.NO_CONTENT, headers=PRIVATE_NO_STORE_HEADERS
        )


class _Outline(TypedDict, total=False):
    outline: list[AreaPoint]


def _project_areas(
    entry_id: str,
    floor_plan: FloorPlan,
    saved_areas: dict[str, dict[str, Any]],
    zones: tuple[MapZone, ...],
    hazards: tuple[FloorHazard, ...],
) -> AreasCatalog:
    """Bind saved areas to one floor plan, off the event loop."""
    areas: list[SavedArea] = []
    room_geometry = None
    for area_id, area in saved_areas.items():
        if room_geometry is None and area_binding_needs_geometry_index(area):
            room_geometry = RoomGeometryIndex(MaticAreasView._rooms(floor_plan))
        status = area_binding_status(area, floor_plan, room_geometry=room_geometry)
        can_rebind = area_binding_allows_review(
            area,
            floor_plan,
            status=status,
            room_geometry=room_geometry,
        )
        bound = status is AreaBindingStatus.CURRENT or can_rebind
        outline: _Outline = (
            {"outline": area["outline"]}
            if area.get("outline") is not None and bound
            else {}
        )
        areas.append(
            {
                "id": area_id,
                "name": str(area.get("name", area_id)),
                "circles": area.get("circles", []) if bound else [],
                **outline,
                "cleaning_mode": area.get("cleaning_mode", CleaningMode.VACUUM.value),
                "coverage_setting": area.get(
                    "coverage_setting", CoverageSetting.OPTIMAL.value
                ),
                "status": status,
                "can_rebind": can_rebind,
            }
        )
    return {
        "scene_url": scene_api_url(entry_id),
        "floor_token": _area_review_floor_token(floor_plan),
        "rooms": MaticAreasView._rooms(floor_plan),
        "areas": areas,
        "zones": MaticAreasView._zones(zones, floor_plan, areas),
        "hazards": _hazard_items(hazards, floor_plan),
    }


def _hazard_items(
    hazards: tuple[FloorHazard, ...], floor_plan: FloorPlan
) -> list[FloorHazardItem]:
    points = [hazard.point for hazard in hazards]
    return [
        {
            "id": hazard.hazard_id,
            "kind": hazard.kind,
            "x": x,
            "y": y,
            "room_id": room_id,
            "room": room,
            "found_at": hazard.found_at,
        }
        for hazard, (x, y), (room_id, room) in zip(
            hazards, points, hazard_rooms(floor_plan, points), strict=True
        )
    ]


def _bind_area(
    floor_plan: FloorPlan, circles: Any, outline: Any
) -> tuple[list[dict[str, float]], list[dict[str, float]] | None, MapBinding]:
    """Validate one drawn area and bind it to the floor plan, off the event loop."""
    valid_circles = AreaGeometry(MaticAreasView._rooms(floor_plan)).validate(circles)
    return (
        valid_circles,
        validate_outline(outline, valid_circles),
        binding_for_area(floor_plan, valid_circles),
    )


def _area_review_floor_token(floor_plan: FloorPlan) -> str:
    """Bind a one-time drawing to both floor identity and exact room geometry."""
    digest = hashlib.sha256(b"matic-area-review-floor-v1\0")
    digest.update(bytes.fromhex(plan_floor_token(floor_plan)))
    digest.update(bytes.fromhex(floor_plan_geometry_fingerprint(floor_plan)))
    return digest.hexdigest()


class MaticAreaReviewView(HomeAssistantView):
    """Issue short-lived references for unsaved, reviewed outlines."""

    url = AREA_REVIEW_API_URL
    name = "api:matic_robot:area_review"

    @require_admin
    async def post(self, request: web.Request, entry_id: str) -> web.Response:
        if request.content_length is not None and request.content_length > 131_072:
            return web.Response(
                status=HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
                headers=PRIVATE_NO_STORE_HEADERS,
            )
        hass = request.app[KEY_HASS]
        runtime = runtime_for_entry(hass, entry_id)
        if runtime is None:
            return web.Response(
                status=HTTPStatus.NOT_FOUND, headers=PRIVATE_NO_STORE_HEADERS
            )
        floor_plan = runtime.session.floor.value
        map_identity = runtime.slam_map.mission_identity
        if (
            floor_plan is None
            or not floor_plan.rooms
            or map_identity is None
            or not runtime.slam_map.floor_plan_is_current(floor_plan)
        ):
            return web.Response(
                status=HTTPStatus.CONFLICT, headers=PRIVATE_NO_STORE_HEADERS
            )
        try:
            encoded = await request.read()
            if len(encoded) > 131_072:
                return web.Response(
                    status=HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
                    headers=PRIVATE_NO_STORE_HEADERS,
                )
            body = json.loads(encoded)
            if not isinstance(body, dict):
                raise ValueError
            floor_token = body["floor_token"]
            if (
                not isinstance(floor_token, str)
                or len(floor_token) != 64
                or any(char not in "0123456789abcdef" for char in floor_token)
            ):
                raise ValueError
            expected_floor_token = await hass.async_add_executor_job(
                partial(_area_review_floor_token, floor_plan)
            )
            if floor_token != expected_floor_token:
                return web.Response(
                    status=HTTPStatus.CONFLICT, headers=PRIVATE_NO_STORE_HEADERS
                )
            name = str(body.get("name", "One-time area")).strip()
            if not 1 <= len(name) <= 128:
                raise ValueError
            cleaning_mode = CleaningMode(str(body["cleaning_mode"]))
            coverage_setting = CoverageSetting(str(body["coverage_setting"]))
            circles, outline, binding = await hass.async_add_executor_job(
                partial(_bind_area, floor_plan, body["circles"], body.get("outline"))
            )
        except KeyError, TypeError, ValueError, probatio.Invalid:
            return web.Response(
                status=HTTPStatus.BAD_REQUEST, headers=PRIVATE_NO_STORE_HEADERS
            )
        if (
            runtime_for_entry(hass, entry_id) is not runtime
            or runtime.session.floor.value != floor_plan
            or runtime.slam_map.mission_identity != map_identity
            or not runtime.slam_map.floor_plan_is_current(floor_plan)
        ):
            return web.Response(
                status=HTTPStatus.CONFLICT, headers=PRIVATE_NO_STORE_HEADERS
            )
        user = request["hass_user"]
        reviews = runtime.cleaning_plans.transient_area_reviews
        now = time.monotonic()
        for key, review in tuple(reviews.items()):
            if review["expires_at"] <= now:
                reviews.pop(key, None)
        if len(reviews) >= 256:
            oldest = min(reviews, key=lambda key: reviews[key]["expires_at"])
            reviews.pop(oldest, None)
        ref = secrets.token_urlsafe(32)
        reviews[ref] = {
            "entry_id": entry_id,
            "serial_number": str(runtime.session.info.serial_number),
            "user_id": user.id,
            "floor_token": plan_floor_token(floor_plan),
            "map_identity": map_identity,
            "map_binding": binding,
            "schema_version": AREA_SCHEMA_VERSION,
            "name": name,
            "circles": circles,
            "outline": outline,
            "cleaning_mode": cleaning_mode.value,
            "coverage_setting": coverage_setting.value,
            "expires_at": now + 300,
            "consumed": False,
        }
        return self.json(
            {"area_ref": ref, "name": name, "expires_in": 300},
            headers=PRIVATE_NO_STORE_HEADERS,
        )
