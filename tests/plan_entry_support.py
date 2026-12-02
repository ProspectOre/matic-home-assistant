"""Shared fixtures for test_plan_entries.py tests."""

from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from homeassistant.core import ServiceCall

from custom_components.matic_robot.area_binding import binding_for_area
from custom_components.matic_robot.area_binding_formats import AREA_SCHEMA_VERSION
from custom_components.matic_robot.client.models import FloorPlan, Room
from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.plan_model import CleaningRoom
from custom_components.matic_robot.plan_records import RecoveryCheckpoint
from custom_components.matic_robot.plans import CleaningPlanManager
from tests.plans.fakes import memory_manager
from tests.service_fakes import registered_handler, registered_services

SERIAL = "serial"
ROOM_MAP = {"room-kitchen": "Kitchen", "room-study": "Study", "room-hall": "Hall"}


def _legs(checkpoint: dict) -> list:
    return RecoveryCheckpoint.parse(checkpoint).legs()


def _floor(*, mission_id: int = 42) -> FloorPlan:
    return FloorPlan(
        mission_id,
        "synthetic-partition",
        b"synthetic-partition",
        tuple(
            Room(
                room_id,
                name,
                f"protocol-{room_id}",
                room_id.encode(),
                ((0, 0), (4, 0), (4, 4), (0, 4)),
            )
            for room_id, name in ROOM_MAP.items()
        ),
    )


def _area(floor: FloorPlan, name: str = "Rug", x: float = 1.0) -> dict:
    return {
        "schema_version": AREA_SCHEMA_VERSION,
        "name": name,
        "circles": [{"x": x, "y": 2.0, "radius": 0.35}],
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
        "map_binding": binding_for_area(floor, [{"x": x, "y": 2.0, "radius": 0.35}]),
    }


def _room(room_id: str, mode: str = "vacuum", coverage: str = "standard") -> dict:
    return {
        "room_id": room_id,
        "cleaning_mode": mode,
        "coverage_setting": coverage,
        "smart_stop": False,
        "smart_stop_threshold": 50,
    }


def _area_entry(area_id: str, mode: str = "vacuum", coverage: str = "quick") -> dict:
    return {
        "kind": "area",
        "area_id": area_id,
        "cleaning_mode": mode,
        "coverage_setting": coverage,
        "smart_stop": False,
    }


def _room_entry(room_id: str) -> dict:
    return {"kind": "room", "room_id": room_id}


async def _manager(hass, floor: FloorPlan | None = None) -> CleaningPlanManager:
    manager = memory_manager(hass)
    floor = floor or _floor()
    await manager.catalog.async_save_area(SERIAL, "rug", _area(floor))
    await manager.catalog.async_save_area(SERIAL, "mat", _area(floor, "Mat", 2.0))
    return manager


def _entry(floor: FloorPlan) -> SimpleNamespace:
    return SimpleNamespace(
        entry_id="entry",
        runtime_data=SimpleNamespace(
            session=SimpleNamespace(floor=SimpleNamespace(value=floor)),
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
        ),
    )


async def _mixed_manager(hass, floor: FloorPlan) -> CleaningPlanManager:
    manager = await _manager(hass, floor)
    await manager.catalog.async_save_plan(
        SERIAL,
        "mixed",
        {
            "name": "Mixed",
            "run_behavior": "intelligent",
            "rooms": [
                _room("room-kitchen"),
                _room("room-study", "mop"),
                _room("room-hall"),
            ],
            "entries": [
                _room_entry("room-kitchen"),
                _room_entry("room-study"),
                _area_entry("rug"),
                _area_entry("mat", "vacuum_and_mop", "heavy_duty"),
                _room_entry("room-hall"),
            ],
        },
    )
    return manager


def _context(floor: FloorPlan):
    return ("vacuum.test", _entry(floor), SERIAL, dict(ROOM_MAP))


def _call(hass, service: str, data: dict) -> ServiceCall:
    return ServiceCall(hass, DOMAIN, service, {"entity_id": ["vacuum.test"], **data})


async def _handler(hass, manager, service: str, schema, data: dict, floor=None):
    services = await registered_services(hass, manager)
    floor = floor or _floor()
    with patch(
        "custom_components.matic_robot.service_context.saved_plan_context",
        return_value=_context(floor),
    ):
        return await registered_handler(services, service)(
            _call(hass, service, schema({"entity_id": ["vacuum.test"], **data}))
        )


_FINGERPRINT = "f" * 64


def _run_area(area_id: str, mode: str = "vacuum", coverage: str = "quick") -> dict:
    return {
        "kind": "area",
        "area_id": area_id,
        "name": area_id.title(),
        "cleaning_mode": mode,
        "coverage_setting": coverage,
        "fingerprint": _FINGERPRINT,
    }


def _rooms() -> list[CleaningRoom]:
    return [
        CleaningRoom("room-kitchen", "Kitchen", "vacuum", "standard"),
        CleaningRoom("room-study", "Study", "mop", "standard"),
        CleaningRoom("room-hall", "Hall", "vacuum", "standard"),
    ]
