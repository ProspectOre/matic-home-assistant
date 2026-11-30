"""Serve cleaning runs from Home Assistant and native robot history."""

from __future__ import annotations

import asyncio
from http import HTTPStatus

from aiohttp import web
from homeassistant.components.http.decorators import require_admin
from homeassistant.helpers.http import KEY_HASS, HomeAssistantView

from .client import CleaningSessionRecord, MaticError
from .http import PRIVATE_NO_STORE_HEADERS, RUNS_API_URL, runtime_for_entry
from .map_schema import RunHistory, RunRecord, RunTrail
from .run_history import RUN_HISTORY_LIMIT
from .slam_view_data import map_session_key

RUNS_NATIVE_READ_SECONDS = 15


class MaticRunHistoryView(HomeAssistantView):
    """Serve recent cleaning runs and their trails to the private workspace."""

    url = RUNS_API_URL
    name = "api:matic_robot:runs"

    @require_admin
    async def get(self, request: web.Request, entry_id: str) -> web.Response:
        """Return the run list, or one trail when ``trail`` names it."""
        runtime = runtime_for_entry(request.app[KEY_HASS], entry_id)
        if runtime is None:
            return web.Response(
                status=HTTPStatus.NOT_FOUND, headers=PRIVATE_NO_STORE_HEADERS
            )
        trails = runtime.run_trails
        map_key = map_session_key(runtime)
        trail_id = request.query.get("trail")
        if trail_id is not None:
            segments = trails.segments(trail_id, map_key)
            if segments is None:
                return web.Response(
                    status=HTTPStatus.NOT_FOUND, headers=PRIVATE_NO_STORE_HEADERS
                )
            headings = trails.headings(trail_id, map_key)
            has_heading = headings is not None and any(
                heading is not None for segment in headings for heading in segment
            )
            trail: RunTrail = {
                "trail": trail_id,
                "map_session_key": map_key,
                "segments": [list(segment) for segment in segments],
            }
            if has_heading and headings is not None:
                trail["headings"] = headings
            return self.json(trail, headers=PRIVATE_NO_STORE_HEADERS)
        native: tuple[CleaningSessionRecord, ...] = ()
        robot_history = True
        try:
            async with asyncio.timeout(RUNS_NATIVE_READ_SECONDS):
                native = await runtime.client.async_get_cleaning_session_records()
        except MaticError, TimeoutError:
            robot_history = False
        serial_number = str(runtime.session.info.serial_number)
        runs: list[RunRecord] = [
            {
                **run,
                "trail": trails.trail_id(map_key, run_id=run["id"])
                if run["source"] == "home_assistant"
                else trails.trail_id(
                    map_key, window=(run["started_at"], run["ended_at"])
                )
                if run["started_at"] is not None
                else None,
            }
            for run in runtime.cleaning_plans.history.run_history(
                serial_number, native
            )[: RUN_HISTORY_LIMIT * 2]
        ]
        history: RunHistory = {
            "entry_id": entry_id,
            "map_session_key": map_key,
            "robot_history": robot_history,
            "runs": runs,
        }
        return self.json(history, headers=PRIVATE_NO_STORE_HEADERS)
