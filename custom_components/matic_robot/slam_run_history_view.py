"""Serve cleaning runs from Home Assistant and native robot history."""

from __future__ import annotations

import asyncio
from collections import Counter
from datetime import datetime
from http import HTTPStatus

from aiohttp import web
from homeassistant.components.http.decorators import require_admin
from homeassistant.helpers.http import KEY_HASS, HomeAssistantView

from .client import CleaningSessionRecord, MaticError
from .http import PRIVATE_NO_STORE_HEADERS, RUNS_API_URL, runtime_for_entry
from .map_schema import CoverageMap, RunEntry, RunHistory, RunRecord, RunTrail
from .run_history import (
    RUN_HISTORY_LIMIT,
    last_ended_session,
    native_run_id,
    recent_repeat_sessions,
    repeat_target,
    run_timestamp,
)
from .run_trails import LIVE_TRAIL_ID, RunTrails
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
        if request.query.get("coverage") == "live":
            hass = request.app[KEY_HASS]
            payload = await runtime.live_coverage.read(hass, runtime)
            return self.json(
                payload if runtime_for_entry(hass, entry_id) is runtime else {},
                headers=PRIVATE_NO_STORE_HEADERS,
            )
        trail_id = request.query.get("trail")
        if trail_id is not None:
            if trail_id != LIVE_TRAIL_ID:
                map_key = trails.archived_map_key(trail_id)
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
        map_key = map_session_key(runtime)
        entries = runtime.cleaning_plans.history.run_history(serial_number, native)
        native_active = runtime.session.state.value.session_active is True
        runs = [
            _run_with_trails(
                run, trails, map_key, native_active=native_active and index == 0
            )
            for index, run in enumerate(entries[: RUN_HISTORY_LIMIT * 2])
        ]
        history: RunHistory = {
            "entry_id": entry_id,
            "map_session_key": map_key,
            "robot_history": robot_history,
            "repeat_target": repeat_target(last_ended_session(native)),
            "repeat_targets": [target for _, target in recent_repeat_sessions(native)],
            "runs": runs,
            "coverage_maps": _coverage_maps(native),
        }
        return self.json(history, headers=PRIVATE_NO_STORE_HEADERS)


def _coverage_maps(records: tuple[CleaningSessionRecord, ...]) -> list[CoverageMap]:
    """Keep native image identities independent of merged plan history."""
    counts = Counter(record.key for record in records)
    maps: list[CoverageMap] = []
    for record in records:
        start = run_timestamp(record.session.started_at)
        end = run_timestamp(record.session.ended_at)
        if (
            record.key
            and counts[record.key] == 1
            and start
            and end
            and datetime.fromisoformat(start) < datetime.fromisoformat(end)
        ):
            maps.append({"id": native_run_id(record.key), "started_at": start})
    return sorted(
        maps, key=lambda item: datetime.fromisoformat(item["started_at"]), reverse=True
    )[:RUN_HISTORY_LIMIT]


def _run_with_trails(
    run: RunEntry, trails: RunTrails, map_key: str | None, *, native_active: bool
) -> RunRecord:
    start = run.get("started_at")
    references = (
        trails.references(map_key, run_id=run["id"])
        if run["source"] == "home_assistant"
        else trails.references(
            map_key, window=(start, run["ended_at"]), native_active=native_active
        )
        if start is not None
        else []
    )
    return {
        **run,
        "trail": next(
            (
                ref["id"]
                for ref in reversed(references)
                if ref["map_session_key"] == map_key
            ),
            None,
        ),
        "trails": references,
    }
