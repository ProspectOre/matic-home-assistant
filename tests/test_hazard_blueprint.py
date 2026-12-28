"""Runtime coverage for the Floor hazard alert blueprint.

The blueprint runs in Home Assistant against fake tour and notify actions, and
each test reads the payload a phone, or a plain notify target, would receive.
"""

from __future__ import annotations

import asyncio
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from homeassistant.components.automation.config import AUTOMATION_BLUEPRINT_SCHEMA
from homeassistant.components.blueprint.models import Blueprint, BlueprintInputs
from homeassistant.core import (
    HomeAssistant,
    ServiceCall,
    ServiceResponse,
    SupportsResponse,
)
from homeassistant.exceptions import HomeAssistantError
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util
from homeassistant.util.yaml import load_yaml
from pytest_homeassistant.common import async_fire_time_changed

from tests.test_blueprint_persistence import VACUUM, register_firmware_device

pytestmark = pytest.mark.usefixtures("detach_triggers")

PATH = (
    Path(__file__).parents[1]
    / "blueprints/automation/matic_robot/floor_hazard_alert.yaml"
)
OPEN = "/matic-map?entry=e&photo=p1"
PHOTO = {"url": "/api/matic_robot/photo/e/preview/p1?authSig=signed", "map_url": OPEN}


class House:
    """The automation, with what it asked of the robot and the phone."""

    def __init__(self, hass: HomeAssistant, tour: Any) -> None:
        self.hass = hass
        self.device_id = register_firmware_device(hass)
        self.tours: list[ServiceCall] = []
        self.told: list[dict[str, Any]] = []
        self.refusals: list[str] = []
        self.heard = asyncio.Event()
        self._tour = tour

    async def _run_photo_tour(self, call: ServiceCall) -> ServiceResponse:
        self.tours.append(call)
        if self.refusals:
            error = {"reason": self.refusals.pop(0), "message": "Not now."}
            return {"robots": [{"entity_id": VACUUM, "photos": [], "error": error}]}
        if self._tour is None:
            raise HomeAssistantError("refused before the tour could report")
        return {"robots": [{"entity_id": VACUUM, "photos": self._tour}]}

    async def _notify(self, call: ServiceCall) -> None:
        self.told.append(dict(call.data))
        self.heard.set()

    async def start(self, **inputs: Any) -> None:
        self.hass.services.async_register(
            "matic_robot",
            "run_photo_tour",
            self._run_photo_tour,
            supports_response=SupportsResponse.OPTIONAL,
        )
        self.hass.services.async_register("notify", "phone", self._notify)
        blueprint = Blueprint(
            load_yaml(PATH),
            path=str(PATH),
            expected_domain="automation",
            schema=AUTOMATION_BLUEPRINT_SCHEMA,
        )
        chosen = {"vacuum": VACUUM, "notify_service": "notify.phone", **inputs}
        automation = BlueprintInputs(
            blueprint,
            {
                "blueprint": {"path": str(PATH)},
                "use_blueprint": {"path": str(PATH), "input": chosen},
            },
        ).async_substitute()
        assert await async_setup_component(
            self.hass,
            "automation",
            {"automation": [{**automation, "id": "hazard", "alias": "Under test"}]},
        )
        await self.hass.async_block_till_done()

    async def finds(self, kind: str = "pet_waste", **data: Any) -> None:
        self.hass.bus.async_fire(
            "matic_robot_hazard_detected",
            {
                "entry_id": "entry",
                "device_id": self.device_id,
                "kind": kind,
                "room_id": "1234",
                "room": "Room 1",
                "count": 1,
                **data,
            },
        )
        await self.hass.async_block_till_done()


async def test_each_kind_and_room_is_its_own_notification(hass: HomeAssistant) -> None:
    house = House(hass, [PHOTO])
    await house.start(photo=True)
    await house.finds("cord", count=2)
    await house.finds("cloth", room_id=None, room=None)
    await house.finds("cord", device_id="another robot")

    assert [item["message"] for item in house.told] == [
        "Cord in 2 places in Room 1. Pick it up before the next clean.",
        "Cloth on the floor. Pick it up before the next clean.",
    ]
    assert house.told[0]["data"] == {
        "group": "matic_hazards",
        "tag": "matic_hazard_cord_1234",
        "url": "/matic-map",
        "clickAction": "/matic-map",
    }
    assert house.told[1]["data"]["tag"] == "matic_hazard_cloth_none"
    # Only pet waste is worth a trip.
    assert house.tours == []


async def test_a_kind_left_out_is_not_announced(hass: HomeAssistant) -> None:
    house = House(hass, [PHOTO])
    await house.start(kinds=["pet_waste"], phone_app=False)
    await house.finds("cord")
    assert house.told == []
    await house.finds()
    assert [item["data"] for item in house.told] == [{}]
    assert house.tours == []


async def test_the_photo_waits_for_the_dock_and_replaces_the_first_message(
    hass: HomeAssistant,
) -> None:
    house = House(hass, [PHOTO])
    await house.start(photo=True)
    hass.states.async_set(VACUUM, "returning")
    finding = hass.async_create_task(house.finds())
    async with asyncio.timeout(10):
        await house.heard.wait()
    assert (len(house.told), house.tours) == (1, [])

    hass.states.async_set(VACUUM, "docked")
    await finding
    (tour,) = house.tours
    assert tour.data == {
        "entity_id": [VACUUM],
        "stops": [{"room": "1234"}],
        "report_failures": True,
        "full_resolution": False,
    }
    assert house.told[1] == {
        "title": "Pet waste on the floor",
        "message": "Pet waste in Room 1. Pick it up before the next clean.",
        "data": {
            "group": "matic_hazards",
            "tag": "matic_hazard_pet_waste_1234",
            "image": PHOTO["url"],
            "url": OPEN,
            "clickAction": OPEN,
        },
    }


async def test_a_second_room_waits_for_the_first_trip(hass: HomeAssistant) -> None:
    house = House(hass, [PHOTO])
    house.refusals = ["photo_tour_running", "photo_tour_cooldown"]
    await house.start(photo=True)
    finding = hass.async_create_task(house.finds())
    for _ in range(1000):
        await asyncio.sleep(0)
        if finding.done():
            break
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=61))
    assert (len(house.tours), len(house.told)) == (3, 2)
    assert house.told[1]["data"]["image"] == PHOTO["url"]


async def test_a_refusal_that_waiting_cannot_help_is_told_at_once(
    hass: HomeAssistant,
) -> None:
    house = House(hass, [PHOTO])
    house.refusals = ["photo_tour_room_blocked"]
    await house.start(photo=True)
    await house.finds()
    assert len(house.tours) == 1
    assert house.told[1]["message"].endswith("The robot couldn't take a photo.")


async def test_pet_waste_outside_every_room_gets_no_trip(hass: HomeAssistant) -> None:
    house = House(hass, [PHOTO])
    await house.start(photo=True)
    await house.finds(room_id=None, room=None)
    assert (len(house.told), house.tours) == (1, [])


@pytest.mark.parametrize("tour", [None, []], ids=["refused", "no photo"])
async def test_a_failed_photo_says_so(hass: HomeAssistant, tour: Any) -> None:
    house = House(hass, tour)
    await house.start(photo=True, phone_app=False)
    await house.finds()
    assert house.told[1] == {
        "title": "Pet waste on the floor",
        "message": (
            "Pet waste in Room 1. Pick it up before the next clean. "
            "The robot couldn't take a photo."
        ),
        "data": {},
    }
