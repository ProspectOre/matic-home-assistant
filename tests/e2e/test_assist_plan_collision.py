"""Assist names and service IDs select the intended rooms on the robot."""

import asyncio

from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import llm

from custom_components.matic_robot.const import EVENT_PLAN_FINISHED

from .hermes_sim import Phase, SimulatedRobot
from .plan_run import PlanRun
from .sim_mission import SimFloor
from .test_assist import _api, _assist_ready, _call, _map_ready, settled_map
from .test_plan_buttons import _save_plan

__all__ = ["settled_map"]


async def test_assist_name_and_service_id_choose_different_rooms(
    hass: HomeAssistant,
    plan: PlanRun,
    robot: SimulatedRobot,
    floor: SimFloor,
) -> None:
    await _assist_ready(hass)
    await _map_ready(plan.entry, floor)
    await _save_plan(plan, "kitchen", "Morning", "Study")
    await _save_plan(plan, "other", "Kitchen", "Kitchen")
    assist = await _api(hass, llm.LLM_API_ASSIST, "conversation")

    result = await _call(assist, "MaticRunPlan", plan="kitchen")
    async with asyncio.timeout(10):
        await robot.wait_for_phase(Phase.CLEANING)
    assert robot.session is not None
    assert robot.session.current_visit.room == floor.rooms[0].id
    assert result == {"started": True, "plan": "Kitchen"}

    hass.bus.async_listen(
        EVENT_PLAN_FINISHED,
        callback(lambda event: plan.finished.append(dict(event.data))),
    )
    robot.finish_room()
    robot.finish_session()
    robot.arrive_at_dock()
    await plan.wait_for_finished()
    await plan.wait_for_docked()

    await plan.start_service("run_selected_plan", plan="kitchen")
    assert robot.session is not None
    assert robot.session.current_visit.room == floor.rooms[1].id
