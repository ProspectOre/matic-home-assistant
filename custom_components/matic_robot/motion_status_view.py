"""Read fresh, private robot status for an unconfirmed Map Studio command."""

from __future__ import annotations

import asyncio
from http import HTTPStatus
from typing import TYPE_CHECKING

from aiohttp import web
from homeassistant.components.http.decorators import require_admin
from homeassistant.helpers.http import KEY_HASS, HomeAssistantView

from .client import MaticError, RobotActivity, RobotOperationalState
from .http import PRIVATE_NO_STORE_HEADERS, runtime_for_entry
from .photo_tour_state import parked

if TYPE_CHECKING:
    from . import MaticRuntimeData


def _undisturbed(runtime: MaticRuntimeData) -> bool:
    """Return whether no command to the robot is on its way or waiting."""
    control = runtime.cleaning_plans.control
    serial = runtime.session.info.serial_number
    return (
        runtime.session.error.value is None
        and not control.command_lock(serial).locked()
        and not control.stop_pending(serial)
    )


def _locally_quiet(runtime: MaticRuntimeData) -> bool:
    serial = runtime.session.info.serial_number
    plans = runtime.cleaning_plans
    return (
        not plans.control.lock(serial).locked()
        and plans.history.running_run(serial) is None
        and plans.ledger.pending_native_reconciliation(serial) is None
    )


def at_rest(state: RobotOperationalState) -> bool:
    """Return whether the robot has no task: on its dock, or parked after a visit.

    A parked robot keeps state codes, so its task activity reads as unknown. A
    clean it holds would report cleaning or paused instead of ready.
    """
    return (
        state.native_session_activity() is False
        or (state.activity is RobotActivity.READY and parked(state))
        or state.docked_with_known_alert
    )


class MaticMotionStatusView(HomeAssistantView):
    """Answer from a robot read, never from a cached Home Assistant state."""

    url = "/api/matic_robot/motion_status/{entry_id}"
    name = "api:matic_robot:motion_status"

    @require_admin
    async def get(self, request: web.Request, entry_id: str) -> web.Response:
        """Check only the selected robot without sending a motion command."""
        hass = request.app[KEY_HASS]
        runtime = runtime_for_entry(hass, entry_id)
        if runtime is None:
            return web.Response(
                status=HTTPStatus.NOT_FOUND, headers=PRIVATE_NO_STORE_HEADERS
            )
        quiet = False
        working: str | None = None
        answered = runtime.session.error.value is None
        if _undisturbed(runtime):
            serial = runtime.session.info.serial_number
            control = runtime.cleaning_plans.control
            generation = control.motion_generation(serial)
            stop_generation = control.stop_request_generation(serial)
            locally_quiet = _locally_quiet(runtime)
            try:
                async with asyncio.timeout(8):
                    state = await runtime.client.async_get_state()
            except MaticError, TimeoutError:
                answered = False
            else:
                if (
                    runtime_for_entry(hass, entry_id) is runtime
                    and _undisturbed(runtime)
                    and control.motion_generation(serial) == generation
                    and control.stop_request_generation(serial) == stop_generation
                ):
                    quiet = (
                        state.activity
                        in (
                            RobotActivity.READY,
                            RobotActivity.DOCKED,
                            RobotActivity.CHARGING,
                        )
                        and at_rest(state)
                        and locally_quiet
                        and _locally_quiet(runtime)
                    )
                    if state.activity in (
                        RobotActivity.CLEANING,
                        RobotActivity.PAUSED,
                        RobotActivity.ERROR,
                    ):
                        working = state.activity.value
        return self.json(
            {"quiet": quiet, "answered": answered, "working": working},
            headers=PRIVATE_NO_STORE_HEADERS,
        )
