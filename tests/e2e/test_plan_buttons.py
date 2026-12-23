"""Each saved plan and custom area has a button that cleans it."""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
from homeassistant.components.repairs.issue_handler import RepairsFlowManager
from homeassistant.core import Context, HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import issue_registry as ir
from homeassistant.setup import async_setup_component

from custom_components.matic_robot.area_binding import binding_for_area
from custom_components.matic_robot.area_binding_formats import AREA_SCHEMA_VERSION
from custom_components.matic_robot.const import DOMAIN

from .hermes_sim import Phase, SimulatedRobot
from .plan_run import VACUUM, PlanRun
from .sim_mission import SimFloor

MORNING = "button.simulated_matic_run_morning"
EVENING = "button.simulated_matic_run_evening"


async def _save_plan(plan: PlanRun, plan_id: str, name: str, room: str) -> None:
    await plan.call(
        DOMAIN,
        "save_plan",
        plan_id=plan_id,
        name=name,
        run_behavior="ordered",
        rooms=[{"room": room, "cleaning_mode": "vacuum"}],
    )
    await plan.hass.async_block_till_done()


async def _press(plan: PlanRun, entity_id: str) -> None:
    """Press a button and wait until the robot cleans."""
    await plan.hass.services.async_call(
        "button", "press", {"entity_id": entity_id}, blocking=True
    )
    async with asyncio.timeout(10):
        await plan.robot.wait_for_phase(Phase.CLEANING)
    await plan.poll()


async def _run_unnamed(hass: HomeAssistant, context: Context | None = None) -> Any:
    await hass.services.async_call(
        DOMAIN,
        "run_selected_plan",
        {"entity_id": VACUUM},
        blocking=True,
        context=context,
    )


async def test_a_plans_button_cleans_that_plans_rooms(
    hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot, floor: SimFloor
) -> None:
    await _save_plan(plan, "morning", "Morning", "Kitchen")
    await _save_plan(plan, "evening", "Evening", "Study")
    morning, evening = hass.states.get(MORNING), hass.states.get(EVENING)
    assert morning.attributes["friendly_name"] == "Simulated Matic Run Morning"
    assert morning.attributes["next_room"] == "Kitchen"
    assert evening.attributes["next_room"] == "Study"

    await _press(plan, EVENING)

    assert robot.session is not None
    assert robot.session.rooms == [floor.rooms[1].id]


async def test_an_areas_button_cleans_that_area(
    hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot
) -> None:
    floor_plan = plan.entry.runtime_data.session.floor.value
    for area_id, name, x in (("rug", "Entry rug", 1.0), ("mat", "Door mat", 3.0)):
        circles = [{"x": x, "y": 0.75, "radius": 0.25}]
        await plan.entry.runtime_data.cleaning_plans.catalog.async_save_area(
            robot.serial_number,
            area_id,
            {
                "schema_version": AREA_SCHEMA_VERSION,
                "name": name,
                "circles": circles,
                "cleaning_mode": "vacuum",
                "coverage_setting": "standard",
                "map_binding": binding_for_area(floor_plan, circles),
            },
        )
    await hass.async_block_till_done()

    await _press(plan, "button.simulated_matic_clean_entry_rug")

    assert robot.session is not None and robot.session.current_visit is not None
    assert robot.session.current_visit.circles == ((1.0, 0.75, 0.25),)


async def test_a_button_follows_its_plans_name_and_goes_with_it(
    hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot, floor: SimFloor
) -> None:
    await _save_plan(plan, "morning", "Morning", "Kitchen")
    await _save_plan(plan, "evening", "Evening", "Study")

    await _save_plan(plan, "morning", "Before work", "Study")

    renamed = hass.states.get(MORNING)
    assert renamed.attributes["friendly_name"] == "Simulated Matic Run Before work"
    assert renamed.attributes["next_room"] == "Study"

    await plan.call(DOMAIN, "delete_plan", plan="evening")
    await hass.async_block_till_done()

    assert hass.states.get(EVENING) is None
    assert er.async_get(hass).async_get(EVENING) is None
    await _press(plan, MORNING)
    assert robot.session is not None
    assert robot.session.rooms == [floor.rooms[1].id]


async def test_the_only_plan_needs_no_name(
    hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot, floor: SimFloor
) -> None:
    await _save_plan(plan, "morning", "Morning", "Kitchen")

    await plan.start_service("run_selected_plan")

    assert robot.session is not None
    assert robot.session.rooms == [floor.rooms[0].id]
    assert not _issues(hass)


def _issues(hass: HomeAssistant) -> list[ir.IssueEntry]:
    return [
        issue
        for (domain, _issue_id), issue in ir.async_get(hass).issues.items()
        if domain == DOMAIN
    ]


async def test_an_automation_that_names_none_of_several_plans_is_reported(
    hass: HomeAssistant,
    plan: PlanRun,
    robot: SimulatedRobot,
    hass_admin_user: Any,
) -> None:
    await _save_plan(plan, "morning", "Morning", "Kitchen")
    await _save_plan(plan, "evening", "Evening", "Study")

    # A person sees the error where they pressed; nothing else is needed.
    with pytest.raises(ServiceValidationError) as refused:
        await _run_unnamed(hass, Context(user_id=hass_admin_user.id))
    assert refused.value.translation_key == "plan_not_named"
    assert "Morning" in str(refused.value) and "Evening" in str(refused.value)
    assert not _issues(hass)

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "nightly",
                "alias": "Nightly clean",
                "triggers": {"trigger": "event", "event_type": "synthetic_night"},
                "actions": {
                    "action": f"{DOMAIN}.run_selected_plan",
                    "target": {"entity_id": VACUUM},
                },
            }
        },
    )
    hass.bus.async_fire("synthetic_night")
    await hass.async_block_till_done()

    (issue,) = _issues(hass)
    assert issue.translation_key == "plan_not_named"
    assert issue.translation_placeholders is not None
    assert (
        "[Nightly clean](/config/automation/edit/nightly)"
        in (issue.translation_placeholders["callers"])
    )
    assert robot.received() == []

    # Confirming the Repair clears it.
    assert await async_setup_component(hass, "repairs", {})
    flows: RepairsFlowManager = hass.data["repairs"]["flow_manager"]
    form = await flows.async_init(DOMAIN, data={"issue_id": issue.issue_id})
    assert (form["type"], form["step_id"]) == (FlowResultType.FORM, "confirm")
    done = await flows.async_configure(form["flow_id"], {})
    assert done["type"] is FlowResultType.CREATE_ENTRY
    assert not _issues(hass)


async def test_a_call_from_an_unknown_source_is_reported(
    hass: HomeAssistant, plan: PlanRun
) -> None:
    """A device trigger or another integration has no user and no automation."""
    await _save_plan(plan, "morning", "Morning", "Kitchen")
    await _save_plan(plan, "evening", "Evening", "Study")

    with pytest.raises(ServiceValidationError):
        await _run_unnamed(hass)

    (issue,) = _issues(hass)
    assert issue.translation_key == "plan_not_named_unknown_caller"

    assert await hass.config_entries.async_remove(plan.entry.entry_id)
    await hass.async_block_till_done()
    assert not _issues(hass)
