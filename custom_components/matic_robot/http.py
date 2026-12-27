"""Shared private HTTP routes and loaded-entry lookup for local robot views."""

from __future__ import annotations

import asyncio
from collections.abc import Coroutine
from http import HTTPStatus
from typing import TYPE_CHECKING, Any, cast

from aiohttp import web
from homeassistant.config_entries import ConfigEntryState

from .const import DOMAIN

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from . import MaticConfigEntry, MaticRuntimeData

SCENE_API_URL = "/api/matic_robot/slam_scene/{entry_id}"
SCENE_PAGES_API_URL = "/api/matic_robot/slam_scene/{entry_id}/pages"
POSE_API_URL = "/api/matic_robot/slam_pose/{entry_id}"
CATALOG_API_URL = "/api/matic_robot/slam_entries"
HISTORY_API_URL = "/api/matic_robot/slam_history/{entry_id}"
HISTORY_CURRENT_API_URL = "/api/matic_robot/slam_history/{entry_id}/current"
HISTORY_MANAGE_API_URL = "/api/matic_robot/slam_history/{entry_id}/manage"
HISTORY_EXPORT_API_URL = "/api/matic_robot/slam_history/{entry_id}/export"
HISTORY_IMPORT_API_URL = "/api/matic_robot/slam_history/{entry_id}/import"
HISTORY_SCENE_API_URL = "/api/matic_robot/slam_history_scene/{entry_id}/{snapshot_id}"
AREAS_API_URL = "/api/matic_robot/areas/{entry_id}"
ZONES_API_URL = "/api/matic_robot/zones/{entry_id}"
ZONE_API_URL = "/api/matic_robot/zones/{entry_id}/{region}"
AREA_REVIEW_API_URL = "/api/matic_robot/areas/{entry_id}/review"
PLANS_API_URL = "/api/matic_robot/plans/{entry_id}"
DAILY_LIMIT_API_URL = "/api/matic_robot/plans/{entry_id}/daily_limit"
CLEANING_OPTIONS_API_URL = "/api/matic_robot/cleaning_options/{entry_id}"
SCHEDULES_API_URL = "/api/matic_robot/schedules/{entry_id}"
PLAN_SCHEDULES_API_URL = "/api/matic_robot/plan_schedules/{entry_id}"
RUNS_API_URL = "/api/matic_robot/runs/{entry_id}"
QUEUE_API_URL = "/api/matic_robot/queue/{entry_id}"
HOUSEHOLD_MAP_API_URL = "/api/matic_robot/household_map/{entry_id}"
WIFI_HEATMAP_API_URL = "/api/matic_robot/wifi_heatmap/{entry_id}"
FLOOR_LAYERS_API_URL = "/api/matic_robot/floor_layers/{entry_id}"
FLOOR_HAZARD_API_URL = "/api/matic_robot/floor_hazards/{entry_id}/{hazard_id}"
PHOTO_GALLERY_API_URL = "/api/matic_robot/photo_gallery/{entry_id}"
VIEWPOINTS_API_URL = "/api/matic_robot/photo_gallery/{entry_id}/viewpoints"
VIEWPOINT_API_URL = (
    "/api/matic_robot/photo_gallery/{entry_id}/viewpoints/{viewpoint_id}"
)
PHOTO_ROUTES_API_URL = "/api/matic_robot/photo_gallery/{entry_id}/routes"
PHOTO_ROUTE_API_URL = "/api/matic_robot/photo_gallery/{entry_id}/routes/{route_id}"
PHOTO_STAR_API_URL = "/api/matic_robot/photo_gallery/{entry_id}/photos/{photo_id}/star"
PHOTO_API_URL = "/api/matic_robot/photo_gallery/{entry_id}/photos/{photo_id}"
NAMES_API_URL = "/api/matic_robot/names/{entry_id}"

PRIVATE_NO_STORE_HEADERS = {
    "Cache-Control": "private, no-store, max-age=0",
    "Pragma": "no-cache",
    "X-Content-Type-Options": "nosniff",
}


def storage_error_response() -> web.Response:
    """Report a failed write without exposing the underlying storage details."""
    return web.json_response(
        {"error": "storage_failed"},
        status=HTTPStatus.SERVICE_UNAVAILABLE,
        headers=PRIVATE_NO_STORE_HEADERS,
    )


def scene_api_url(entry_id: str) -> str:
    """Return the authenticated scene URL for one config entry."""
    return SCENE_API_URL.format(entry_id=entry_id)


def history_api_url(entry_id: str) -> str:
    """Return the authenticated history catalog URL for one config entry."""
    return HISTORY_API_URL.format(entry_id=entry_id)


def history_scene_api_url(entry_id: str, snapshot_id: str) -> str:
    """Return the authenticated URL for one retained scene."""
    return HISTORY_SCENE_API_URL.format(entry_id=entry_id, snapshot_id=snapshot_id)


def areas_api_url(entry_id: str) -> str:
    """Return the authenticated custom-area workspace URL for one entry."""
    return AREAS_API_URL.format(entry_id=entry_id)


def plans_api_url(entry_id: str) -> str:
    """Return the authenticated cleaning-plan workspace URL for one entry."""
    return PLANS_API_URL.format(entry_id=entry_id)


def queue_api_url(entry_id: str) -> str:
    """Return the authenticated URL for the current robot queue."""
    return QUEUE_API_URL.format(entry_id=entry_id)


def runtime_for_entry(hass: HomeAssistant, entry_id: str) -> MaticRuntimeData | None:
    entry = hass.config_entries.async_get_entry(entry_id)
    if (
        entry is None
        or entry.domain != DOMAIN
        or entry.state is not ConfigEntryState.LOADED
    ):
        return None
    return cast("MaticConfigEntry", entry).runtime_data


async def async_finish(
    hass: HomeAssistant, edit: Coroutine[Any, Any, web.Response], name: str
) -> web.Response:
    """Answer an edit of the robot, and finish it for a page that has gone.

    Home Assistant cancels a request when its page closes or reloads. The robot
    may have the edit by then, so its result still has to be read and shown.
    """
    return await asyncio.shield(hass.async_create_task(edit, name))
