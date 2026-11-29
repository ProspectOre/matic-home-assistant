"""A mixed-settings run continues when the first room's own mission ends."""

from __future__ import annotations

import asyncio

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ServiceValidationError
from pytest_homeassistant_custom_component.common import async_capture_events

from custom_components.matic_robot import managed_observation
from custom_components.matic_robot.const import DOMAIN

from .hermes_sim import DOCK_PAYLOAD, STOP_PAYLOAD, SimulatedRobot
from .plan_run import VACUUM, PlanRun, active_plan, expect_finished
from .sim_mission import CoverageSession


@pytest.mark.parametrize(
    ("retain_identity", "inaccessible"),
    [(False, True), (True, True), (False, False)],
    ids=["cleared", "retained", "unverified"],
)
async def test_blocked_first_room_keeps_the_rest_of_the_ordered_sequence(
    hass: HomeAssistant,
    plan: PlanRun,
    robot: SimulatedRobot,
    monkeypatch: pytest.MonkeyPatch,
    retain_identity: bool,
    inaccessible: bool,
) -> None:
    started = robot._start_coverage
    first: CoverageSession | None = None
    observed = asyncio.Event()

    def start_without_entering_first_room(coverage: CoverageSession) -> None:
        nonlocal first
        started(coverage)
        if first is None:
            first = coverage
            robot.current_area = None
            robot._refresh_state()

    client = plan.entry.runtime_data.client
    read_state = client.async_get_state

    async def observe_first_room_start():
        state = await read_state()
        if first is not None and robot.session is first and state.cleaning:
            observed.set()
        return state

    monkeypatch.setattr(robot, "_start_coverage", start_without_entering_first_room)
    monkeypatch.setattr(client, "async_get_state", observe_first_room_start)
    if not inaccessible:
        monkeypatch.setattr(managed_observation, "SESSION_HISTORY_ATTEMPTS", 1)
    skipped = async_capture_events(hass, f"{DOMAIN}_room_skipped")
    finished = async_capture_events(hass, f"{DOMAIN}_plan_finished")
    task = hass.async_create_task(
        hass.services.async_call(
            DOMAIN,
            "clean_room_sequence",
            {
                "entity_id": VACUUM,
                "rooms": [
                    {"room": "Kitchen", "coverage_setting": "standard"},
                    {"room": "Study", "coverage_setting": "quick"},
                ],
                "return_to_base": True,
                "wait": True,
            },
            blocking=True,
            return_response=True,
        )
    )
    async with asyncio.timeout(20):
        await observed.wait()
        assert first is not None
        assert len(first.rooms) == 1
        robot.finish_session(unreachable=inaccessible)
        if retain_identity:
            robot.set_property("active_session_key", first.active_key)
        robot.arrive_at_dock()
        if not inaccessible:
            with pytest.raises(ServiceValidationError, match="without a verified"):
                await task
            assert not skipped
            assert len(plan.coverage_commands()) == 1
            assert STOP_PAYLOAD not in robot.received()
            return
        while robot.session is None:
            if task.done():
                await task
                pytest.fail("The run ended before sending the remaining room")
            await plan.poll()
        assert robot.current_area == "Study"
        assert robot.session.active_key != first.active_key
        while True:
            active = active_plan(hass)
            if active and active["room"] == "Study" and active["status"] == "running":
                break
            await plan.poll()
        robot.finish_room()
        robot.finish_session()
        robot.arrive_at_dock()
        while not task.done() or not finished:
            await plan.poll()
        await task

    (room,) = skipped
    assert room.data["room"] == "Kitchen"
    assert room.data["reason_code"] == "room_unreachable"
    assert room.data["cause"] == "robot"
    expect_finished(
        finished[0].data, "completed", "all_rooms_settled", 1, "docked", rooms=2
    )
    assert len(plan.coverage_commands()) == 2
    assert STOP_PAYLOAD not in robot.received()
    assert DOCK_PAYLOAD not in robot.received()
