"""Assist's plan, history, schedule, zone and trip tools on a paired robot."""

from __future__ import annotations

import asyncio

import pytest
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import llm

from custom_components.matic_robot.const import EVENT_PLAN_FINISHED

from .hermes_sim import Phase, SimulatedRobot
from .plan_run import PlanRun, expect_finished, firmware_snapshot_saved
from .sim_map_edits import EditableRobot, square
from .sim_mission import SimFloor, schedule_event
from .test_assist import _api, _assist_ready, _call, _map_ready, settled_map
from .test_plan_buttons import _save_plan
from .test_vacuum_commands import SINK

__all__ = ["settled_map"]


@pytest.fixture
def robot(floor: SimFloor) -> SimulatedRobot:
    """A robot with a schedule and a no-go zone in the Study."""
    robot = EditableRobot()
    robot.set_floor(floor)
    robot.add_zone(square(3.0, 0.75, 0.1), 0)
    robot.set_native_schedules(
        [
            schedule_event(
                name="Weekday kitchen",
                weekdays=(1, 2, 3, 4, 5, 6, 7),
                minute_of_day=12 * 60,
                room_ids=(floor.rooms[0].id,),
                timezone="America/Los_Angeles",
                cleaning_mode="vacuum",
            )
        ]
    )
    robot.set_collection("schedule_event_previews", [])
    return robot


@pytest.fixture
async def assist(
    hass: HomeAssistant, plan: PlanRun, floor: SimFloor
) -> llm.APIInstance:
    await _assist_ready(hass)
    await _map_ready(plan.entry, floor)
    return await _api(hass, llm.LLM_API_ASSIST, "conversation")


async def test_assist_runs_a_plan_then_explains_how_it_went(
    plan: PlanRun, robot: SimulatedRobot, assist: llm.APIInstance
) -> None:
    await _save_plan(plan, "morning", "Morning", "Kitchen")
    ready = await _call(assist, "MaticGetPlanReadiness", plan="Morning")
    preview = await _call(assist, "MaticGetPlan", plan="Morning")
    assert (ready["status"], ready["can_preview"]) == ("ready", True)
    assert [room["name"] for room in preview["legs"][0]["rooms"]] == ["Kitchen"]

    plan.hass.bus.async_listen(
        EVENT_PLAN_FINISHED,
        callback(lambda event: plan.finished.append(dict(event.data))),
    )
    started = await _call(assist, "MaticRunPlan", plan="Morning")
    assert started == {"started": True, "plan": "Morning"}
    async with asyncio.timeout(10):
        await robot.wait_for_phase(Phase.CLEANING)
    await plan.poll()

    reset = {"plan": "Morning", "room": "Kitchen", "schedule": "coverage"}
    assert await _call(assist, "MaticResetSchedule", **reset) == {
        "refused": "Waiting for the robot to finish what it's doing."
    }

    robot.finish_room()
    robot.finish_session()
    robot.arrive_at_dock()
    expect_finished(
        await plan.wait_for_finished(),
        "completed",
        "all_rooms_verified",
        1,
        "docked",
        rooms=1,
    )
    await plan.wait_for_docked()

    runs = (await _call(assist, "MaticGetRunHistory", limit=1))["runs"]
    assert [(run["plan_name"], run["ending"]) for run in runs] == [
        ("Morning", "finished")
    ]
    assert runs[0]["rooms"] == [{"name": "Kitchen", "result": "completed"}]
    (session, *_) = (await _call(assist, "MaticGetNativeHistory"))["sessions"]
    assert [room["room"] for room in session["room_evidence"]] == ["Kitchen"]
    sent = (await _call(assist, "MaticGetActivity", kind="commands"))["observations"]
    assert ("START_COVERAGE", "acknowledged") in [
        (item.get("command"), item.get("outcome")) for item in sent
    ]
    assert (await _call(assist, "MaticResetSchedule", **reset))["reset"] is True


async def test_assist_reads_schedules_zones_and_firmware(
    hass: HomeAssistant, plan: PlanRun, assist: llm.APIInstance
) -> None:
    await plan.poll()
    schedules = await _call(assist, "MaticGetSchedules")
    zones = await _call(assist, "MaticGetZones")
    await firmware_snapshot_saved(hass, plan.entry)
    (firmware,) = (await _call(assist, "MaticGetFirmware"))["robots"]

    assert [(s["name"], s["rooms"]) for s in schedules["schedules"]] == [
        ("Weekday kitchen", ["Kitchen"])
    ]
    assert {event["name"] for event in schedules["upcoming"]} == {"Weekday kitchen"}
    assert zones["zones_readable"] is True
    assert zones["zones"] == [{"kind": "no_go", "rooms": ["Study"]}]
    assert firmware["report"]["firmware_version"] == "181.10"
    assert plan.robot.received() == []


async def test_assist_sends_the_robot_to_a_room_and_to_the_sink(
    plan: PlanRun, robot: SimulatedRobot, assist: llm.APIInstance
) -> None:
    unknown = await _call(assist, "MaticGoToRoom", room="Garage")
    robot.set_collection("sink_summon_locations", [])
    no_sink = await _call(assist, "MaticSendToSink")
    assert unknown["refused"]
    assert no_sink == {
        "refused": "No sink location is saved for this floor. "
        "Save one in the Matic app, then try again."
    }
    assert robot.received() == []

    assert await _call(assist, "MaticGoToRoom", room="Study") == {
        "sent": True,
        "room": "Study",
    }
    assert robot.phase is Phase.PARKED
    robot.save_sink(SINK)
    await plan.poll()
    assert await _call(assist, "MaticSendToSink") == {"sent": True}
    assert robot.waiting_at_sink
