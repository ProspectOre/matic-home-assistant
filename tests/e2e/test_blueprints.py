"""The published blueprints, run as automations on a paired robot."""

from __future__ import annotations

import asyncio
from datetime import timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from homeassistant.auth.models import User
from homeassistant.components.automation.config import AUTOMATION_BLUEPRINT_SCHEMA
from homeassistant.components.blueprint.models import Blueprint, BlueprintInputs
from homeassistant.core import Context, HomeAssistant, ServiceCall
from homeassistant.helpers import entity_registry as er
from homeassistant.setup import async_setup_component
from homeassistant.util.yaml import load_yaml

from custom_components.matic_robot import firmware_reports
from custom_components.matic_robot.const import DOMAIN

from .hermes_sim import STOP_PAYLOAD, Phase, SimulatedRobot
from .plan_run import VACUUM, PlanRun, firmware_snapshot_saved
from .sim_mission import SimFloor
from .test_camera_flows import _configure_tour, _webp
from .test_plan_buttons import _save_plan

BLUEPRINTS = Path(__file__).parents[2] / "blueprints/automation/matic_robot"
SENSOR = "binary_sensor.trigger"


async def _automate(hass: HomeAssistant, name: str, **inputs: Any) -> list[dict]:
    """Turn one blueprint into a live automation; returns what it tells a phone."""
    path = BLUEPRINTS / f"{name}.yaml"
    blueprint = Blueprint(
        load_yaml(path),
        path=str(path),
        expected_domain="automation",
        schema=AUTOMATION_BLUEPRINT_SCHEMA,
    )
    automation = BlueprintInputs(
        blueprint,
        {
            "blueprint": {"path": str(path)},
            "use_blueprint": {"path": str(path), "input": inputs},
        },
    ).async_substitute()
    told: list[dict[str, Any]] = []

    async def notify(call: ServiceCall) -> None:
        told.append(dict(call.data))

    hass.services.async_register("notify", "phone", notify)
    assert await async_setup_component(
        hass,
        "automation",
        {"automation": [{**automation, "id": name, "alias": "Under test"}]},
    )
    await hass.async_block_till_done()
    return told


async def _turn_off(hass: HomeAssistant) -> None:
    """Drop the automation's time trigger, which must not outlive the test."""
    await hass.services.async_call(
        "automation", "turn_off", {"entity_id": "automation.under_test"}, blocking=True
    )


async def _cleans(plan: PlanRun, floor: SimFloor) -> None:
    async with asyncio.timeout(10):
        await plan.robot.wait_for_phase(Phase.CLEANING)
    await plan.poll()
    assert plan.robot.session is not None
    assert plan.robot.session.rooms == [floor.rooms[1].id]


async def _switch(hass: HomeAssistant, plan: PlanRun, state: str) -> None:
    hass.states.async_set(SENSOR, state)
    await plan.poll()


@pytest.fixture
async def evening(plan: PlanRun) -> PlanRun:
    """A robot with two plans, so an automation has to name its own."""
    await _save_plan(plan, "morning", "Morning", "Kitchen")
    await _save_plan(plan, "evening", "Evening", "Study")
    return plan


async def test_everyone_leaving_starts_the_plan_and_a_return_stops_it(
    hass: HomeAssistant, evening: PlanRun, robot: SimulatedRobot, floor: SimFloor
) -> None:
    people = ["person.alex", "person.sam"]
    for person in people:
        hass.states.async_set(person, "home")
    await _automate(
        hass,
        "clean_when_away",
        vacuum=VACUUM,
        household=people,
        plan="Evening",
        settle_time={"seconds": 0},
    )
    hass.states.async_set(people[0], "not_home")
    await evening.poll()
    assert robot.received() == []

    hass.states.async_set(people[1], "Work")
    await _cleans(evening, floor)

    hass.states.async_set(people[0], "home")
    async with asyncio.timeout(10):
        await robot.wait_for_phase(Phase.RETURNING)
    assert STOP_PAYLOAD in robot.received()


@pytest.mark.parametrize("name", ["room_rotation", "quiet_hours"])
async def test_a_timed_plan_starts_from_the_dock_and_leaves_a_clean_alone(
    hass: HomeAssistant,
    evening: PlanRun,
    robot: SimulatedRobot,
    floor: SimFloor,
    name: str,
) -> None:
    await _automate(hass, name, vacuum=VACUUM, plan="Evening")

    async def due() -> None:
        await hass.services.async_call(
            "automation",
            "trigger",
            {"entity_id": "automation.under_test", "skip_condition": False},
            blocking=True,
        )

    await due()
    await _cleans(evening, floor)
    sent = len(robot.received())

    await due()
    await evening.poll()
    assert len(robot.received()) == sent
    await _turn_off(hass)


async def test_a_pet_leaving_starts_the_plan(
    hass: HomeAssistant, evening: PlanRun, robot: SimulatedRobot, floor: SimFloor
) -> None:
    hass.states.async_set(SENSOR, "on")
    await _automate(
        hass,
        "pet_aware",
        vacuum=VACUUM,
        pet_presence=SENSOR,
        plan="Evening",
        clear_time={"seconds": 0},
    )
    await evening.poll()
    assert robot.received() == []

    await _switch(hass, evening, "off")
    await _cleans(evening, floor)


@pytest.mark.usefixtures("fast_tour_polls")
async def test_an_alert_sends_the_robot_and_the_photo_to_a_phone(
    hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot
) -> None:
    robot.set_collection("instamatic_snaps", [])
    robot.set_native_schedules([])
    await _configure_tour(hass, plan.entry)
    robot.queue_photo(_webp((18, 120, 210)), photo_id=uuid4())
    await plan.poll()
    hass.states.async_set(SENSOR, "off", {"friendly_name": "Back door"})
    told = await _automate(
        hass,
        "photo_on_alert",
        vacuum=VACUUM,
        sensors=[SENSOR],
        room="Study",
        notify_service="notify.phone",
        cooldown={"seconds": 0},
    )

    hass.states.async_set(SENSOR, "on", {"friendly_name": "Back door"})
    async with asyncio.timeout(15):
        while len(told) < 2:
            await plan.poll()

    assert [item["title"] for item in told] == ["Back door", "Back door"]
    assert told[0]["message"] == "The robot is on its way to take a photo."
    assert told[1]["message"].startswith("Study, ")
    assert told[1]["data"]["image"].startswith("/api/matic_robot/photo/")


@pytest.mark.usefixtures("fast_tour_polls")
async def test_a_photo_route_runs_on_its_trigger_and_reports(
    hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot, hass_admin_user: User
) -> None:
    robot.set_collection("instamatic_snaps", [])
    robot.set_collection("zones", [])
    robot.set_native_schedules([])
    await _configure_tour(hass, plan.entry)
    await hass.services.async_call(
        DOMAIN,
        "save_photo_route",
        {
            "entity_id": VACUUM,
            "name": "Evening check",
            "stops": [{"room": "Kitchen"}, {"room": "Study"}],
        },
        blocking=True,
        context=Context(user_id=hass_admin_user.id),
        return_response=True,
    )
    for color in ((10, 20, 30), (40, 50, 60)):
        robot.queue_photo(_webp(color), photo_id=uuid4())
    await plan.poll()
    hass.states.async_set(SENSOR, "off")
    told = await _automate(
        hass,
        "photo_route",
        vacuum=VACUUM,
        route="Evening check",
        when=[{"trigger": "state", "entity_id": [SENSOR], "to": "on"}],
        notify_service="notify.phone",
    )

    await _switch(hass, plan, "on")
    async with asyncio.timeout(15):
        while not told:
            await plan.poll()
    assert told[0]["title"] == "Evening check"
    assert told[0]["message"] == "2 photos taken."


async def test_firmware_checks_that_keep_failing_reach_a_phone_once(
    hass: HomeAssistant,
    plan: PlanRun,
    robot: SimulatedRobot,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    registry = er.async_get(hass)
    sensor = registry.async_get_entity_id(
        "sensor", DOMAIN, f"{robot.serial_number}_firmware_compatibility"
    )
    assert sensor is not None
    registry.async_update_entity(sensor, disabled_by=None)
    assert await hass.config_entries.async_reload(plan.entry.entry_id)
    await firmware_snapshot_saved(hass, plan.entry)
    # A repeat counts only 15 minutes after the first failure.
    monkeypatch.setattr(firmware_reports, "CONFIRMATION_INTERVAL", timedelta(0))
    assert await async_setup_component(hass, "persistent_notification", {})
    told = await _automate(
        hass,
        "firmware_intelligence",
        firmware_sensor=sensor,
        notify_service="notify.phone",
    )

    async def report(action: str) -> dict[str, Any]:
        """Send one of the notification's answers, or scan again."""
        if action == "scan":
            await hass.services.async_call(
                DOMAIN,
                "firmware_snapshot",
                {"entity_id": VACUUM},
                blocking=True,
                return_response=True,
            )
        else:
            hass.bus.async_fire("mobile_app_notification_action", {"action": action})
        await hass.async_block_till_done()
        state = hass.states.get(sensor)
        assert state is not None
        return state.attributes["firmware_report"]

    failing = await report("scan")
    assert failing["attention_required"] is True
    assert failing["delivered_revision"] == failing["revision"]
    assert [item["title"] for item in told] == ["Robot firmware checks need attention"]
    await report("scan")
    assert len(told) == 1

    acknowledge = told[0]["data"]["actions"][2]
    assert acknowledge["title"] == "Acknowledge"
    done = await report(acknowledge["action"])
    assert done["acknowledged_revision"] == done["revision"]
    assert [item["message"] for item in told[1:]] == ["clear_notification"]
    await _turn_off(hass)
