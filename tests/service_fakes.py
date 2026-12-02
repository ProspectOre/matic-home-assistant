"""Service registration, calls and robot state shared by service tests."""

from functools import partial
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

from homeassistant.core import ServiceCall
from homeassistant.helpers import config_validation as cv

from custom_components.matic_robot.area_binding import binding_for_area
from custom_components.matic_robot.client.models import (
    FloorPlan,
    Room,
)
from custom_components.matic_robot.const import (
    DOMAIN,
)
from custom_components.matic_robot.services import (
    async_register_services,
)
from custom_components.matic_robot.stores import Store
from tests.session_fakes import FakeRobot, robot_client


def service_session(
    *,
    floor_plan: FloorPlan | None = None,
    info: object = SimpleNamespace(serial_number="serial"),
    refresh: object = None,
    confirm_room_completed: object = None,
    discard_current_room: object = None,
    robot: FakeRobot | None = None,
) -> SimpleNamespace:
    """Return the session parts the services read and ask.

    Its state is ``robot``'s, by default one that reports nothing.
    """
    robot = robot or FakeRobot()
    return SimpleNamespace(
        info=info,
        floor=Store(floor_plan),
        state=robot.state,
        error=robot.error,
        heartbeat=SimpleNamespace(
            async_request_refresh=refresh,
            async_confirm_room_completed=confirm_room_completed,
            async_discard_current_room=discard_current_room,
        ),
    )


def service_registration(services, service: str) -> tuple:
    return next(
        item.args
        for item in services.async_register.call_args_list
        if item.args[1] == service
    )


def registered_handler(services, service: str):
    """Return an action's handler; a robot action takes its vacuums from the call."""
    handler = service_registration(services, service)[2]
    if not isinstance(handler, partial):
        return handler
    action = handler.args[2]
    return lambda call: action(
        [
            SimpleNamespace(entity_id=entity_id)
            for entity_id in cv.ensure_list(call.data.get("entity_id", []))
        ],
        call,
    )


def area_floor_plan(
    *, mission_id: int = 42, partition_id: str = "synthetic-partition"
) -> FloorPlan:
    return FloorPlan(
        mission_id,
        partition_id,
        partition_id.encode(),
        (
            Room(
                "room-office",
                "Office",
                "protocol-office",
                b"office",
                ((0, 0), (4, 0), (4, 4), (0, 4)),
            ),
        ),
    )


def area_binding(floor_plan: FloorPlan, y: float = 2.0) -> dict[str, object]:
    return binding_for_area(floor_plan, [{"x": 1.0, "y": y, "radius": 0.35}])


async def registered_services(hass, manager=None, *, is_running=False):
    services = SimpleNamespace(async_register=MagicMock(), async_call=AsyncMock())
    hass.services = services
    listen_once = MagicMock()
    original_bus = getattr(hass, "bus", None)
    hass.bus = SimpleNamespace(async_listen_once=listen_once)
    hass.is_running = is_running
    replacement = manager or SimpleNamespace(
        async_load=AsyncMock(), control=SimpleNamespace(stop_pending=lambda _s: False)
    )
    if manager is not None:
        replacement.async_load = AsyncMock()
    firmware = SimpleNamespace(
        async_load=AsyncMock(),
        occurrence_generation=MagicMock(return_value=0),
        async_record_snapshot=AsyncMock(
            return_value={"baseline": True, "changed_endpoints": []}
        ),
        async_configure_investigator=AsyncMock(),
        async_notification_action=AsyncMock(),
        replay_reports=MagicMock(),
    )
    with (
        patch(
            "custom_components.matic_robot.plans.CleaningPlanManager",
            return_value=replacement,
        ),
        patch(
            "custom_components.matic_robot.services.FirmwareTracker",
            return_value=firmware,
        ),
    ):
        await async_register_services(hass)
    if original_bus is not None:
        hass.bus = original_bus
    hass.data[DOMAIN]["test_firmware_listen_once"] = listen_once
    return services


def execution_call(hass) -> ServiceCall:
    return ServiceCall(
        hass,
        DOMAIN,
        "run_selected_plan",
        {
            "plan_id": "away",
            "start_timeout": 120,
            "completion_timeout": 21600,
            "return_to_base": False,
        },
    )


def reachable_entry() -> SimpleNamespace:
    robot = FakeRobot()
    robot.show("docked")
    runtime = SimpleNamespace(
        session=service_session(robot=robot),
        client=robot_client(),
        cleaning_plans=SimpleNamespace(
            control=SimpleNamespace(stop_pending=lambda _s: False)
        ),
    )
    return SimpleNamespace(runtime_data=runtime)
