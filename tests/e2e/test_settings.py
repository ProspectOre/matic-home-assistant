"""The integration's settings, set through its options flow, on a paired robot."""

from __future__ import annotations

import asyncio

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.exceptions import HomeAssistantError

from custom_components.matic_robot import stop_return
from custom_components.matic_robot.const import DOMAIN

from .hermes_sim import Phase, SimulatedRobot
from .plan_run import VACUUM, PlanRun
from .sim_mission import SimFloor


async def _menu(hass: HomeAssistant, plan: PlanRun, choice: str) -> dict:
    """Open the options and pick one entry of its menu."""
    flow = await hass.config_entries.options.async_init(plan.entry.entry_id)
    assert flow["type"] is FlowResultType.MENU
    return await hass.config_entries.options.async_configure(
        flow["flow_id"], {"next_step_id": choice}
    )


async def test_photo_settings_apply_to_the_next_tour(
    hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot, floor: SimFloor
) -> None:
    form = await _menu(hass, plan, "photo_settings")
    rooms = form["data_schema"].schema["photo_no_photo_rooms"].config["options"]
    # The form names the rooms on the robot's map.
    assert sorted(option["label"] for option in rooms) == ["Kitchen", "Study"]
    study = next(option["value"] for option in rooms if option["label"] == "Study")

    done = await hass.config_entries.options.async_configure(
        form["flow_id"],
        {
            "photo_allow_unattended": True,
            "photo_no_photo_rooms": [study],
            "photo_cooldown_minutes": 0,
        },
    )
    await hass.async_block_till_done()

    assert done["type"] is FlowResultType.CREATE_ENTRY
    with pytest.raises(HomeAssistantError) as refused:
        await hass.services.async_call(
            DOMAIN,
            "run_photo_tour",
            {"entity_id": VACUUM, "stops": [{"room": "Study"}]},
            blocking=True,
            return_response=True,
        )
    assert refused.value.translation_key == "photo_tour_room_blocked"
    assert robot.received() == []


async def test_resetting_smart_order_starts_a_plan_from_its_first_room(
    hass: HomeAssistant,
    plan: PlanRun,
    robot: SimulatedRobot,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(stop_return, "DOCK_SETTLE_POLL_SECONDS", 0.05)
    closed = await hass.config_entries.options.async_init(plan.entry.entry_id)
    assert "reset" not in closed["menu_options"]
    await plan.call(
        DOMAIN,
        "save_plan",
        plan_id="daily",
        name="Daily",
        run_behavior="intelligent",
        rooms=[{"room": "Kitchen"}, {"room": "Study"}],
    )
    button = "button.simulated_matic_run_daily"

    async def next_room() -> str:
        await hass.async_block_till_done()
        state = hass.states.get(button)
        assert state is not None
        return state.attributes["next_room"]

    assert await next_room() == "Kitchen"
    await plan.start_service("run_selected_plan", plan="Daily")
    # Stopped in the Kitchen, which has now had its turn; Study has not.
    await plan.call("vacuum", "return_to_base")
    async with asyncio.timeout(10):
        await robot.wait_for_phase(Phase.RETURNING)
    robot.arrive_at_dock()
    await plan.outcome()
    await plan.wait_for_docked()

    reset = await _menu(hass, plan, "reset")
    choose = await hass.config_entries.options.async_configure(
        reset["flow_id"], {"next_step_id": "reset_history"}
    )
    confirm = await hass.config_entries.options.async_configure(
        choose["flow_id"], {"plan": "daily"}
    )
    assert confirm["description_placeholders"] == {"plan_name": "Daily"}
    assert await next_room() == "Study"
    done = await hass.config_entries.options.async_configure(confirm["flow_id"], {})

    assert done["reason"] == "history_reset"
    assert await next_room() == "Kitchen"
