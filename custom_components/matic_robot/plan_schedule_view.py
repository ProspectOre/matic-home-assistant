"""Local API for the times Home Assistant starts saved plans at."""

from __future__ import annotations

from collections.abc import Callable
from http import HTTPStatus
from typing import TYPE_CHECKING, Any

import probatio
from aiohttp import web
from homeassistant.components.http.decorators import require_admin
from homeassistant.helpers.http import KEY_HASS, HomeAssistantView
from homeassistant.util import dt as dt_util

from .http import PLAN_SCHEDULES_API_URL, PRIVATE_NO_STORE_HEADERS, runtime_for_entry
from .native_schedules import WEEKDAY_NUMBERS
from .plan_identity import async_identify_plan
from .plan_model import plan_setting
from .plan_schedules import ScheduleChangedError
from .schedule_edit_view import async_json

if TYPE_CHECKING:
    from . import MaticRuntimeData
    from .plan_schedules import PlanSchedule

_ID = {probatio.Required("id"): str, probatio.Required("revision"): str}
_TIMES = {
    probatio.Required("plan_id"): str,
    probatio.Required("weekdays"): probatio.All(
        [probatio.In(WEEKDAY_NUMBERS)], probatio.Length(1, 7), probatio.Unique()
    ),
    probatio.Required("minute"): probatio.All(int, probatio.Range(0, 24 * 60 - 1)),
}
_ADD = probatio.Schema(_TIMES)
_CHANGE = probatio.Any(
    probatio.Schema({**_ID, probatio.Required("enabled"): bool}),
    probatio.Schema({**_ID, **_TIMES}),
)
_REMOVE = probatio.Schema(_ID)


class MaticPlanSchedulesView(HomeAssistantView):
    """List the scheduled plans; add, change, switch or remove one.

    Nothing here reaches the robot, so it works while the robot is offline.
    """

    url = PLAN_SCHEDULES_API_URL
    name = "api:matic_robot:plan_schedules"

    @require_admin
    async def get(self, request: web.Request, entry_id: str) -> web.Response:
        """List the schedules, and the plans a new one can start."""
        runtime = runtime_for_entry(request.app[KEY_HASS], entry_id)
        if runtime is None:
            return self._refuse(HTTPStatus.NOT_FOUND, "robot_not_found")
        catalog = runtime.cleaning_plans.catalog
        plans = catalog.plans(runtime.session.info.serial_number)
        names = catalog.plan_names(runtime.session.info.serial_number)
        return self.json(
            {
                "schedules": [
                    _row(runtime, item, plans[item.plan_id], names[item.plan_id])
                    for item in runtime.plan_schedules.all
                    if item.plan_id in plans
                ],
                "plans": [
                    {"id": plan_id, "name": name} for plan_id, name in names.items()
                ],
            },
            headers=PRIVATE_NO_STORE_HEADERS,
        )

    @require_admin
    async def post(self, request: web.Request, entry_id: str) -> web.Response:
        """Add a schedule for a saved plan."""
        return await self._edit(request, entry_id, _ADD)

    @require_admin
    async def put(self, request: web.Request, entry_id: str) -> web.Response:
        """Switch a schedule on or off, or change its plan and time."""
        return await self._edit(request, entry_id, _CHANGE)

    @require_admin
    async def delete(self, request: web.Request, entry_id: str) -> web.Response:
        """Remove a schedule; the plan stays."""
        return await self._edit(request, entry_id, _REMOVE)

    async def _edit(
        self, request: web.Request, entry_id: str, schema: Callable[[object], Any]
    ) -> web.Response:
        try:
            body = schema(await async_json(request))
        except probatio.Invalid:
            return self._refuse(HTTPStatus.BAD_REQUEST, "invalid_request")
        runtime = runtime_for_entry(request.app[KEY_HASS], entry_id)
        if runtime is None:
            return self._refuse(HTTPStatus.NOT_FOUND, "robot_not_found")
        schedules = runtime.plan_schedules
        stored = schedules.get(body["id"]) if "id" in body else None
        if "id" in body and stored is None:
            return self._refuse(HTTPStatus.CONFLICT, "schedule_changed")
        plans = runtime.cleaning_plans
        serial_number = runtime.session.info.serial_number
        try:
            if "plan_id" in body:
                if body["plan_id"] not in plans.catalog.plan_names(serial_number):
                    return self._refuse(HTTPStatus.BAD_REQUEST, "invalid_request")
                await schedules.async_save(
                    body["plan_id"],
                    tuple(body["weekdays"]),
                    body["minute"],
                    schedule_id=body.get("id"),
                    revision=body.get("revision"),
                    plan_identity=await async_identify_plan(
                        plans.repository, serial_number, body["plan_id"]
                    ),
                )
            elif stored is not None and "enabled" in body:
                await schedules.async_set_enabled(
                    stored,
                    body["enabled"],
                    revision=body["revision"],
                    plan_identity=await async_identify_plan(
                        plans.repository, serial_number, stored.plan_id
                    ),
                )
            else:
                await schedules.async_delete(body["id"], revision=body["revision"])
        except ScheduleChangedError:
            return self._refuse(HTTPStatus.CONFLICT, "schedule_changed")
        except ValueError:
            return self._refuse(HTTPStatus.CONFLICT, "schedule_limit")
        return web.Response(
            status=HTTPStatus.NO_CONTENT, headers=PRIVATE_NO_STORE_HEADERS
        )

    def _refuse(self, status: HTTPStatus, reason: str) -> web.Response:
        return self.json(
            {"error": reason}, status_code=status, headers=PRIVATE_NO_STORE_HEADERS
        )


def _row(
    runtime: MaticRuntimeData, schedule: PlanSchedule, plan: dict[str, Any], name: str
) -> dict[str, object]:
    last = schedule.last
    return {
        "id": schedule.schedule_id,
        "revision": schedule.revision,
        "plan_id": schedule.plan_id,
        "name": name,
        "plan_enabled": bool(plan_setting(plan, "enabled")),
        "enabled": schedule.enabled,
        "weekdays": schedule.weekdays,
        "minute": schedule.minute,
        "timezone": runtime.session.hass.config.time_zone,
        "waiting": schedule.waiting_reason
        if schedule.waiting_at == schedule.due_at(dt_util.utcnow())
        else None,
        "last": last
        and {
            "at": last.at.isoformat(),
            "result": last.result,
            "reason": last.reason,
        },
    }
