"""Ownership tests for transient one-time clean plans."""

from __future__ import annotations

import asyncio
from functools import partial
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from homeassistant.core import ServiceCall
from homeassistant.helpers import config_validation as cv

from custom_components.matic_robot.client.models import FloorPlan, Room
from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.service_schemas import CLEAN_ROOM_SEQUENCE_SCHEMA
from custom_components.matic_robot.services import async_register_services
from custom_components.matic_robot.stores import Store
from tests.plans.fakes import memory_manager
from tests.runtime_fakes import executor_runtime
from tests.session_fakes import FakeRobot


def area_floor_plan() -> FloorPlan:
    return FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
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


def service_session(*, floor_plan: FloorPlan) -> SimpleNamespace:
    robot = FakeRobot()
    return SimpleNamespace(
        info=SimpleNamespace(serial_number="serial"),
        floor=Store(floor_plan),
        state=robot.state,
        error=robot.error,
        heartbeat=SimpleNamespace(async_request_refresh=AsyncMock()),
    )


def registered_handler(services, service: str):
    handler = next(
        item.args[2]
        for item in services.async_register.call_args_list
        if item.args[1] == service
    )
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


async def registered_services(hass, manager):
    services = SimpleNamespace(async_register=MagicMock(), async_call=AsyncMock())
    hass.services = services
    listen_once = MagicMock()
    original_bus = getattr(hass, "bus", None)
    hass.bus = SimpleNamespace(async_listen_once=listen_once)
    hass.is_running = False
    manager.async_load = AsyncMock()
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
            return_value=manager,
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


async def test_rejected_room_run_cannot_release_its_replacements_identity(
    hass, monkeypatch
) -> None:
    manager = memory_manager(hass)
    services = await registered_services(hass, manager)
    clean = registered_handler(services, "clean_room_sequence")
    floor = area_floor_plan()
    room = floor.rooms[0]
    entry = SimpleNamespace(
        entry_id="entry",
        runtime_data=executor_runtime(
            session=service_session(floor_plan=floor),
            slam_map=SimpleNamespace(
                floor_plan_is_current=lambda current: current == floor
            ),
        ),
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.service_context.saved_plan_context",
        lambda *_args, **_kwargs: (
            "vacuum.test",
            entry,
            "serial",
            {room.id: room.name},
        ),
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.service_execution.RobotPort.for_entry",
        MagicMock(),
    )
    call = ServiceCall(
        hass,
        DOMAIN,
        "clean_room_sequence",
        CLEAN_ROOM_SEQUENCE_SCHEMA(
            {"entity_id": ["vacuum.test"], "rooms": [{"room": room.name}]}
        ),
    )
    finish = asyncio.Event()
    plan_ids = []

    async def execute(_hass, execution_call, *_args, on_started, **_kwargs):
        plan_ids.append(execution_call.data["plan_id"])
        if len(plan_ids) == 1:
            raise RuntimeError("first run refused")
        on_started("second-run")
        await finish.wait()
        return "second-run"

    monkeypatch.setattr(
        "custom_components.matic_robot.service_execution.async_execute_rooms", execute
    )
    start = manager.control.async_start_run

    async def retry_before_caller_receives_error(*args, **kwargs):
        try:
            return await start(*args, **kwargs)
        except RuntimeError:
            assert await clean(call) == {"run_id": "second-run"}
            raise

    monkeypatch.setattr(
        manager.control, "async_start_run", retry_before_caller_receives_error
    )
    try:
        with pytest.raises(RuntimeError, match="first run refused"):
            await clean(call)
        first, second = plan_ids
        assert first == second
        assert manager.catalog.transient_definitions.plan("serial", second) is not None
        assert manager.catalog.manual_room_sequence_reservations["serial"] == {second}
    finally:
        finish.set()
        await hass.async_block_till_done(wait_background_tasks=True)
    assert manager.catalog.transient_definitions.plan("serial", second) is None
    assert "serial" not in manager.catalog.manual_room_sequence_reservations
