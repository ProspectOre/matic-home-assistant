"""Tell people who are not administrators which live map to draw."""

from __future__ import annotations

from http import HTTPStatus

from aiohttp import web
from homeassistant.helpers.http import KEY_HASS, HomeAssistantView

from .http import (
    HOUSEHOLD_MAP_API_URL,
    PRIVATE_NO_STORE_HEADERS,
    runtime_for_entry,
    scene_api_url,
)
from .map_access import may_read_map
from .slam_scene import MaticSlamSceneView
from .slam_view_data import map_session_key, pose_projection
from .workspace_schema import HouseholdMap


class MaticHouseholdMapView(HomeAssistantView):
    """Serve the live map's revision and the robot's position on it.

    The administrators' catalog and workspace updates also describe plans,
    saved maps and the robot's work; this carries only what drawing the live
    map takes. The map itself comes from the scene endpoints, which make the
    same access check.
    """

    url = HOUSEHOLD_MAP_API_URL
    name = "api:matic_robot:household_map"

    def __init__(self, scene_view: MaticSlamSceneView) -> None:
        self._scene_view = scene_view

    async def get(self, request: web.Request, entry_id: str) -> web.Response:
        """Return the current map's revision and the robot's position."""
        runtime = runtime_for_entry(request.app[KEY_HASS], entry_id)
        if runtime is None:
            return web.Response(
                status=HTTPStatus.NOT_FOUND, headers=PRIVATE_NO_STORE_HEADERS
            )
        if not may_read_map(request, runtime):
            return web.Response(
                status=HTTPStatus.FORBIDDEN, headers=PRIVATE_NO_STORE_HEADERS
            )
        slam_map = runtime.slam_map
        verified = slam_map.live_session_verified
        payload: HouseholdMap = {
            "scene_url": scene_api_url(entry_id),
            "map_revision": self._scene_view.available_revision(entry_id, runtime),
            "scene_revision": self._scene_view.current_revision(entry_id, runtime),
            "map_scene_epoch": self._scene_view.scene_epoch(entry_id),
            "map_floor_coherent": slam_map.floor_plan_is_current(
                runtime.session.floor.value
            ),
            "map_session_verified": verified,
            "map_session_key": map_session_key(runtime) if verified else None,
            "map_complete": slam_map.health.complete,
            "map_truncated": slam_map.health.truncated,
            "pose": pose_projection(entry_id, runtime, self._scene_view),
        }
        return self.json(payload, headers=PRIVATE_NO_STORE_HEADERS)
