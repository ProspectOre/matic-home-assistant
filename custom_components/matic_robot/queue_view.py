"""Serve a bounded, private projection of the running clean's queue."""

from __future__ import annotations

import asyncio
from collections.abc import Sequence
from http import HTTPStatus
from time import time

from aiohttp import web
from homeassistant.components.http.decorators import require_admin
from homeassistant.helpers.http import KEY_HASS, HomeAssistantView

from .client import (
    MaticError,
    QueueRoom,
    Room,
    resolve_current_queue_room,
)
from .http import PRIVATE_NO_STORE_HEADERS, QUEUE_API_URL, runtime_for_entry
from .map_schema import QueuePast, QueueSource, QueueStep
from .map_schema import QueueSnapshot as QueueProjection
from .plan_model import CleaningRoom
from .plan_records import LastRun, RecoveryCheckpoint
from .queue_revision import queue_revision
from .queue_steps import (
    RunSteps,
    left_rooms,
    queue_settings,
    run_steps,
    unqueued_rooms,
)

QUEUE_READ_SECONDS = 12


class MaticQueueView(HomeAssistantView):
    """Return only the selected robot's active queue and safe room labels."""

    url = QUEUE_API_URL
    name = "api:matic_robot:queue"

    @require_admin
    async def get(self, request: web.Request, entry_id: str) -> web.Response:
        """Read the robot queue, with explicit managed/current-room fallbacks."""
        runtime = runtime_for_entry(request.app[KEY_HASS], entry_id)
        if runtime is None:
            return web.Response(
                status=HTTPStatus.NOT_FOUND, headers=PRIVATE_NO_STORE_HEADERS
            )
        floor = runtime.session.floor.value
        if floor is None or not runtime.slam_map.floor_plan_is_current(floor):
            return web.Response(
                status=HTTPStatus.CONFLICT, headers=PRIVATE_NO_STORE_HEADERS
            )
        serial = str(runtime.session.info.serial_number)
        plans = runtime.cleaning_plans
        actor = plans.control.actor(serial)
        editor = actor.queue_editor
        run = plans.history.running_run(serial)
        run_id = run.run_id if run is not None else None
        operational = runtime.session.state.value.operational
        if (
            (editor is not None and editor.run.run_id != run_id)
            or not operational.cleaning
            or operational.native_session_activity() is not True
        ):
            return _response(entry_id, run_id, "unavailable", None, [], None)
        room_names = {room.id: room.name for room in floor.rooms}
        checkpoint = editor.run.progress.checkpoint if editor else None
        steps = run_steps(checkpoint if editor else _checkpoint(run), room_names)
        if steps is not None and steps.on_area:
            # The robot's queue holds only the area's own mission, so the
            # run's checkpoint gives the order, with no room to read back.
            rows = [*([steps.area] if steps.area else []), *steps.later]
            source: QueueSource = "executor" if rows else "unavailable"
            return _response(
                entry_id,
                run_id,
                source,
                None,
                rows,
                steps,
                queue_revision(serial, floor, run_id, "", checkpoint),
            )
        try:
            async with asyncio.timeout(QUEUE_READ_SECONDS):
                snapshot = await runtime.client.async_get_active_queue(floor)
        except MaticError, TimeoutError:
            snapshot = None
        current_run = plans.history.running_run(serial)
        latest_operational = runtime.session.state.value.operational
        current = resolve_current_queue_room(
            floor.rooms, latest_operational.current_area
        )
        # The editor revalidates against its live checkpoint, not the recovery
        # copy. During dispatch/readback those can briefly be different.
        checkpoint = editor.run.progress.checkpoint if editor else None
        steps = run_steps(
            checkpoint if editor else _checkpoint(current_run),
            room_names,
            current_run.skipped_room_ids if current_run is not None else (),
        )
        if (
            actor.queue_editor is not editor
            or not runtime.slam_map.floor_plan_is_current(floor)
            or not latest_operational.cleaning
            or latest_operational.native_session_activity() is not True
            or (current_run is not None and current_run.run_id != run_id)
            or (current_run is None and run_id is not None)
        ):
            return _response(entry_id, run_id, "unavailable", None, [], None)
        rooms = {room.protocol_id: room for room in floor.rooms}
        # The robot's area can be a room it only drives through.
        if snapshot is not None:
            current = rooms.get(snapshot.current_region_id)
        # What the run is past stays known while what the robot is on does not.
        if steps is not None and steps.on_area:
            return _response(entry_id, run_id, "unavailable", None, [], steps)
        left = _left_rooms(current_run, steps, floor.rooms, current)
        if current is None:
            return _response(
                entry_id, run_id, "unavailable", None, [], steps, unconfirmed=left
            )
        later = list(steps.later) if steps is not None else []
        if snapshot is not None:
            rows = _robot_rows(snapshot.rooms, rooms, current.id)
            if rows and rows[0]["id"] == current.id:
                past, waiting = (
                    unqueued_rooms(
                        steps,
                        rows,
                        room_names,
                        current.id,
                        {rooms[region].id for region in snapshot.cleaned & set(rooms)},
                    )
                    if steps
                    else ([], [])
                )
                return _response(
                    entry_id,
                    run_id,
                    "robot",
                    current.id,
                    rows + waiting + later,
                    steps,
                    queue_revision(
                        serial,
                        floor,
                        run_id,
                        snapshot.session_tag,
                        checkpoint,
                    ),
                    past,
                )
        fallback = _managed_rows(
            steps.rooms if steps is not None else (),
            {room.id: room for room in floor.rooms},
            current.id,
        )
        if fallback:
            return _response(
                entry_id,
                run_id,
                "current_room",
                current.id,
                fallback + later,
                steps,
                unconfirmed=left,
            )
        row: QueueStep = {
            "kind": "room",
            "id": current.id,
            "name": current.name,
            "position": "current",
            "source": "current_room",
            "cleaning_mode": None,
            "coverage_setting": None,
        }
        return _response(
            entry_id,
            run_id,
            "current_room",
            current.id,
            [row, *later],
            steps,
            unconfirmed=left,
        )


def _checkpoint(run: LastRun | None) -> RecoveryCheckpoint | None:
    return run.live_checkpoint if run is not None else None


def _left_rooms(
    run: LastRun | None,
    steps: RunSteps | None,
    rooms: Sequence[Room],
    current: Room | None,
) -> list[QueuePast]:
    """Return the rooms the run saw the robot clean and leave, without its queue."""
    if run is None or run.rooms_left is None or steps is None:
        return []
    left = {resolve_current_queue_room(rooms, area) for area in run.rooms_left.areas}
    return left_rooms(
        steps,
        {room.id for room in left - {current} if room is not None},
        {room.id: room.name for room in rooms},
    )


def _robot_rows(
    visits: tuple[QueueRoom, ...], rooms: dict[str, Room], current_room_id: str
) -> list[QueueStep]:
    rows: list[QueueStep] = []
    for visit in visits:
        room = next(
            (
                candidate
                for candidate in rooms.values()
                if candidate.protocol_id == visit.region_id
            ),
            None,
        )
        if room is None:
            return []
        row: QueueStep = {
            "kind": "room",
            "id": room.id,
            "name": room.name,
            "position": "current"
            if room.id == current_room_id and not rows
            else "waiting",
            "source": "robot",
            "cleaning_mode": (
                visit.cleaning_mode.value if visit.cleaning_mode else None
            ),
            "coverage_setting": visit.coverage_setting.value
            if visit.coverage_setting
            else None,
        }
        rows.append(row)
    return rows


def _managed_rows(
    items: Sequence[CleaningRoom], rooms: dict[str, Room], current_room_id: str
) -> list[QueueStep]:
    """Use plan settings only for the current room. Travel can cross earlier rooms."""
    current_index = next(
        (index for index, room in enumerate(items) if room.room_id == current_room_id),
        len(items),
    )
    rows: list[QueueStep] = []
    for item in items[current_index : current_index + 1]:
        room = rooms.get(item.room_id)
        mode, coverage = queue_settings(item.cleaning_mode, item.coverage_setting)
        if room is None or mode is None or coverage is None:
            return []
        rows.append(
            {
                "kind": "room",
                "id": room.id,
                "name": room.name,
                "position": "current",
                "source": "current_room",
                "cleaning_mode": mode.value,
                "coverage_setting": coverage.value,
            }
        )
    return rows


def _response(
    entry_id: str,
    run_id: str | None,
    source: QueueSource,
    current_room_id: str | None,
    steps: list[QueueStep],
    run: RunSteps | None,
    revision: str | None = None,
    unconfirmed: Sequence[QueuePast] = (),
) -> web.Response:
    body: QueueProjection = {
        "entry_id": entry_id,
        "run_id": run_id,
        "source": source,
        "observed_at": time(),
        "current_room_id": current_room_id,
        "steps": steps[:256],
        "areas": list(run.areas[:256]) if run is not None else [],
        "past": [*(run.past if run is not None else ()), *unconfirmed][:256],
    }
    if revision is not None:
        body["queue_revision"] = revision
    return web.json_response(body, headers=PRIVATE_NO_STORE_HEADERS)
