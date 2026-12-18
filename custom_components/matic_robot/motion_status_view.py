"""Read fresh, private robot status for an unconfirmed Map Studio command."""

from __future__ import annotations

import asyncio
from http import HTTPStatus
from typing import TYPE_CHECKING

from aiohttp import web
from homeassistant.components.http.decorators import require_admin
from homeassistant.helpers.http import KEY_HASS, HomeAssistantView

from .client import MaticError, RobotActivity
from .http import PRIVATE_NO_STORE_HEADERS, runtime_for_entry

if TYPE_CHECKING:
    from . import MaticRuntimeData


def _locally_quiet(runtime: MaticRuntimeData) -> bool:
    serial = runtime.session.info.serial_number
    plans = runtime.cleaning_plans
    return (
        runtime.session.error.value is None
        and not plans.control.lock(serial).locked()
        and not plans.control.command_lock(serial).locked()
        and not plans.control.stop_pending(serial)
        and plans.history.running_run(serial) is None
        and plans.ledger.pending_native_reconciliation(serial) is None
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
        if _locally_quiet(runtime):
            serial = runtime.session.info.serial_number
            control = runtime.cleaning_plans.control
            generation = control.motion_generation(serial)
            stop_generation = control.stop_request_generation(serial)
            try:
                async with asyncio.timeout(8):
                    state = await runtime.client.async_get_state()
                quiet = (
                    state.activity
                    in (
                        RobotActivity.READY,
                        RobotActivity.DOCKED,
                        RobotActivity.CHARGING,
                    )
                    and state.native_session_activity() is False
                    and runtime_for_entry(hass, entry_id) is runtime
                    and _locally_quiet(runtime)
                    and control.motion_generation(serial) == generation
                    and control.stop_request_generation(serial) == stop_generation
                )
            except MaticError, TimeoutError:
                pass
        return self.json({"quiet": quiet}, headers=PRIVATE_NO_STORE_HEADERS)
