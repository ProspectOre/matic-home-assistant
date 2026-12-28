"""A clean leaves a cord or pet waste on the simulated robot's map."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from uuid import uuid4

import numpy as np
import pytest
from homeassistant.core import HomeAssistant
from homeassistant.helpers import device_registry as dr
from pytest_homeassistant.common import async_capture_events
from pytest_homeassistant.typing import ClientSessionGenerator

from custom_components.matic_robot import floor_layers
from custom_components.matic_robot.const import DOMAIN, EVENT_HAZARD_DETECTED
from custom_components.matic_robot.floor_types import SemanticKind
from custom_components.matic_robot.http import areas_api_url
from tests.test_slam_map import synthetic_semantic_entry

from .hermes_sim import SimulatedRobot
from .plan_run import PlanRun, state_becomes
from .sim_mission import SimFloor
from .test_blueprints import VACUUM, _automate
from .test_camera_flows import _configure_tour, _webp

SENSOR = "sensor.simulated_matic_floor_hazards"
EVENT = "event.simulated_matic_floor_hazard"
type Mark = Callable[[SemanticKind | None], None]


@pytest.fixture(autouse=True)
def mark(
    robot: SimulatedRobot,
    floor: SimFloor,
    fast_tour_polls: None,
    monkeypatch: pytest.MonkeyPatch,
) -> Mark:
    """Serve one page of the Kitchen's floor, with an item on it or without."""

    def serve(kind: SemanticKind | None) -> None:
        cells = np.full((32, 32), SemanticKind.HARD_FLOOR, dtype=np.uint8)
        cells[24:28, 24:28] = SemanticKind.CARPET
        if kind is not None:
            cells[10:14, 20:24] = kind
        page = synthetic_semantic_entry(page_x=0, page_y=0, mission_id=floor.mission_id)
        template = bytes(index % 7 for index in range(32 * 32))
        assert template in page.value
        robot.set_collection(
            "map_semantics",
            [(page.key, page.value.replace(template, cells.T.tobytes()))],
        )

    monkeypatch.setattr(floor_layers, "FLOOR_PAGE_IDLE_SECONDS", 0.2)
    robot.set_collection("map_semantics_override", [])
    serve(None)
    return serve


async def _clean(plan: PlanRun, mark: Mark, found: SemanticKind | None) -> None:
    """Clean the Kitchen, where the robot marks what it found on the way."""
    await plan.start("Kitchen")
    mark(found)
    plan.robot.finish_room()
    plan.robot.finish_session()
    await plan.poll()
    plan.robot.arrive_at_dock()
    await plan.outcome()


@pytest.mark.usefixtures("frontend")
async def test_a_cord_is_announced_after_the_clean_and_goes_once_picked_up(
    hass: HomeAssistant,
    plan: PlanRun,
    mark: Mark,
    hass_client: ClientSessionGenerator,
) -> None:
    await state_becomes(hass, SENSOR, "0")
    events = async_capture_events(hass, EVENT_HAZARD_DETECTED)

    await _clean(plan, mark, SemanticKind.WIRE)
    await state_becomes(hass, SENSOR, "1")

    kitchen = plan.entry.runtime_data.session.floor.value.rooms[0]
    room = {"room_id": kitchen.id, "room": "Kitchen", "count": 1}
    (device,) = dr.async_entries_for_config_entry(
        dr.async_get(hass), plan.entry.entry_id
    )
    assert [event.data for event in events] == [
        {
            "entry_id": plan.entry.entry_id,
            "device_id": device.id,
            "kind": "cord",
            **room,
        }
    ]
    assert hass.states.get(SENSOR).attributes["hazards"] == [{"kind": "cord", **room}]
    recorded = hass.states.get(EVENT).attributes
    assert recorded["event_type"] == "cord"
    assert {key: recorded[key] for key in room} == room

    http = await hass_client()
    areas = areas_api_url(plan.entry.entry_id)
    (item,) = (await (await http.get(areas)).json())["hazards"]
    assert (item["kind"], item["room"]) == ("cord", "Kitchen")
    assert item["x"] == pytest.approx(22 * 0.015, abs=0.03)
    assert item["y"] == pytest.approx(12 * 0.015, abs=0.03)

    # The next clean finds the floor clear, and nobody has to say so.
    plan.robot.start_cleaning("Kitchen")
    await state_becomes(hass, VACUUM, "cleaning")
    mark(None)
    plan.robot.finish_session()
    plan.robot.arrive_at_dock()
    async with asyncio.timeout(20):
        while hass.states.get(SENSOR).state != "0":
            await plan.poll()
    assert (await (await http.get(areas)).json())["hazards"] == []


async def test_pet_waste_reaches_a_phone_with_a_photo_and_without_the_panel(
    hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot, mark: Mark
) -> None:
    await state_becomes(hass, SENSOR, "0")
    robot.set_collection("instamatic_snaps", [])
    robot.set_native_schedules([])
    await _configure_tour(hass, plan.entry)
    robot.queue_photo(_webp((18, 120, 210)), photo_id=uuid4())
    told = await _automate(
        hass,
        "floor_hazard_alert",
        vacuum=VACUUM,
        notify_service="notify.phone",
        photo=True,
    )

    # A clean started from the Matic app.
    robot.start_cleaning("Kitchen")
    await state_becomes(hass, VACUUM, "cleaning")
    mark(SemanticKind.PET_WASTE)
    robot.finish_session()
    robot.arrive_at_dock()
    async with asyncio.timeout(20):
        while len(told) < 2:
            await plan.poll()

    message = "Pet waste in Kitchen. Pick it up before the next clean."
    assert [(item["title"], item["message"]) for item in told] == [
        ("Pet waste on the floor", message)
    ] * 2
    assert "image" not in told[0]["data"]
    assert told[1]["data"]["image"].startswith("/api/matic_robot/photo/")
    assert told[0]["data"]["tag"] == told[1]["data"]["tag"]
    assert DOMAIN not in hass.data.get("frontend_panels", {})
