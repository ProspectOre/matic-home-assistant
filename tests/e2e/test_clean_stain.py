"""Clean a stain picked on the map, through the real client and the simulator."""

from __future__ import annotations

import asyncio
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.matic_robot.client import MaticError
from custom_components.matic_robot.const import DOMAIN, EVENT_CLEANING_FINISHED
from custom_components.matic_robot.run_history import history_entries
from custom_components.matic_robot.service_schemas import CLEAN_STAIN_SERVICE_SCHEMA
from custom_components.matic_robot.slam_view_data import map_session_key

from .hermes_sim import DOCK_PAYLOAD, STOP_PAYLOAD, Phase, SimulatedRobot
from .plan_run import VACUUM, PlanRun

CONTROLS = "custom_components.matic_robot.robot_controls."


@pytest.fixture(autouse=True)
def zones(robot: SimulatedRobot) -> None:
    """Serve the robot's zones, which a stain is checked against."""
    robot.set_collection("zones", [])


def _stain(entry: MockConfigEntry, **changes: Any) -> dict[str, Any]:
    """Return a stain in the simulated Study, on the map in use."""
    return {
        "room": "Study",
        "x": 3.0,
        "y": 0.5,
        "radius": 0.25,
        "stain": "dry",
        "map_session_key": map_session_key(entry.runtime_data),
    } | changes


async def _refused(plan: PlanRun, **changes: Any) -> str | None:
    with pytest.raises(HomeAssistantError) as raised:
        await plan.call(DOMAIN, "clean_stain", **_stain(plan.entry, **changes))
    return raised.value.translation_key


@pytest.mark.parametrize(
    ("stain", "passes"),
    [("dry", [(0, 1)] * 8 + [(1, 0)] * 12), ("wet", [(1, 0)] * 12)],
)
async def test_the_robot_cleans_the_circle_and_stop_sends_it_home(
    plan: PlanRun, robot: SimulatedRobot, stain: str, passes: list[tuple[int, int]]
) -> None:
    await plan.call(DOMAIN, "clean_stain", **_stain(plan.entry, stain=stain))

    assert robot.phase is Phase.CLEANING
    assert robot.session is not None and robot.floor is not None
    (visit,) = robot.session.visits
    assert visit.circles == ((3.0, 0.5, 0.25),)
    assert visit.passes == passes
    assert len(plan.coverage_commands()) == 1

    await plan.call(DOMAIN, "stop_intelligent_cleaning", include_unmanaged=True)
    assert robot.session is None
    async with asyncio.timeout(20):
        while DOCK_PAYLOAD not in robot.received():
            await plan.poll()
    assert robot.phase is Phase.RETURNING
    assert robot.received().count(STOP_PAYLOAD) == 1


async def test_a_stain_the_robot_gave_up_is_reported_as_not_cleaned(
    plan: PlanRun, robot: SimulatedRobot, hass: HomeAssistant
) -> None:
    events: list[dict[str, Any]] = []
    hass.bus.async_listen(
        EVENT_CLEANING_FINISHED, callback(lambda event: events.append(event.data))
    )
    await plan.call(DOMAIN, "clean_stain", **_stain(plan.entry))
    await plan.poll()
    robot.finish_session(unreachable=True)
    robot.arrive_at_dock()
    await plan.entry.runtime_data.session.heartbeat.async_request_full_refresh()
    async with asyncio.timeout(20):
        while not events:
            await plan.poll()
    (data,) = events
    assert (data["completed"], data["stop_reason"]) == (False, "stopped")
    assert data["duration_seconds"] is not None
    assert data["rooms"] == data["completed_rooms"] == []
    # Cleaning history says that nothing was cleaned, not that someone stopped it.
    client = plan.entry.runtime_data.client
    records = await client.async_get_cleaning_session_records()
    shown = history_entries({}, records, manual=lambda _plan: False)[0]
    assert (shown["outcome"], shown["ending"]) == ("not_finished", "not_cleaned")


async def test_a_running_clean_or_plan_is_never_replaced(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await plan.start()
    assert await _refused(plan) == "coverage_native_session_active"
    await plan.call("vacuum", "pause")
    assert await _refused(plan) == "coverage_native_session_active"
    await plan.call("vacuum", "start")
    assert robot.phase is Phase.CLEANING
    assert len(plan.coverage_commands()) == 1


async def test_a_clean_the_robot_started_unseen_is_not_replaced(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    client = plan.entry.runtime_data.client
    with patch.object(
        client, "async_get_active_cleaning_session_state", AsyncMock(return_value=True)
    ):
        assert await _refused(plan) == "coverage_native_session_active"
    assert robot.received() == []


async def test_an_unsafe_or_outdated_stain_sends_nothing(
    plan: PlanRun, robot: SimulatedRobot, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert await _refused(plan, map_session_key="b" * 64) == "spot_map_changed"
    assert await _refused(plan, room="Kitchen") == "spot_outside_room"
    assert await _refused(plan, x=900.0) == "spot_outside_room"
    reach: list[float] = []

    def near(*args: Any) -> bool:
        reach.append(args[-1])
        return True

    monkeypatch.setattr(f"{CONTROLS}near_no_go_zone", near)
    assert await _refused(plan) == "stain_in_no_go_zone"
    assert await _refused(plan, radius=0.8) == "stain_in_no_go_zone"
    # The whole circle counts, and never less than the robot itself.
    assert reach == [0.25, 0.8]
    monkeypatch.setattr(f"{CONTROLS}readable_zones", lambda _: None)
    assert await _refused(plan) == "viewpoint_zones_unavailable"
    assert robot.received() == []


async def test_a_zone_drawn_while_the_start_waits_is_respected(
    plan: PlanRun, robot: SimulatedRobot, monkeypatch: pytest.MonkeyPatch
) -> None:
    answers = iter((False, True))
    monkeypatch.setattr(f"{CONTROLS}near_no_go_zone", lambda *_: next(answers))
    assert await _refused(plan) == "stain_in_no_go_zone"
    assert robot.received() == []


async def test_a_daily_limit_blocks_only_once_it_is_reached(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    runtime = plan.entry.runtime_data
    serial = runtime.session.info.serial_number
    study = next(r for r in runtime.session.floor.value.rooms if r.name == "Study")
    cadence = runtime.cleaning_plans.cadence
    with patch.object(cadence, "has_daily_limit", return_value=True) as limited:
        with patch.object(cadence, "daily_limit_state", return_value={"reached": True}):
            assert await _refused(plan) == "daily_room_limit_reached"
        assert robot.received() == []
        with patch.object(
            cadence, "daily_limit_state", return_value={"reached": False}
        ):
            await plan.call(DOMAIN, "clean_stain", **_stain(plan.entry))
    limited.assert_called_with(serial, study.id)
    assert robot.phase is Phase.CLEANING


async def test_a_robot_that_cannot_take_it_is_reported(plan: PlanRun) -> None:
    with patch.object(
        plan.entry.runtime_data.client,
        "async_start_stain_clean",
        AsyncMock(side_effect=MaticError("no")),
    ):
        assert await _refused(plan) == "robot_command_failed"


@pytest.mark.parametrize(
    "bad", [{"radius": 0.1}, {"radius": 1.1}, {"radius": "nan"}, {"stain": "sticky"}]
)
def test_the_action_takes_only_a_real_circle(bad: dict[str, Any]) -> None:
    stain = {
        "entity_id": VACUUM,
        "room": "Study",
        "x": 1,
        "y": 2,
        "radius": 0.15,
        "stain": "wet",
        "map_session_key": "a" * 64,
    }
    assert CLEAN_STAIN_SERVICE_SCHEMA(stain)["radius"] == 0.15
    with pytest.raises(Exception, match=r"expected|must be"):
        CLEAN_STAIN_SERVICE_SCHEMA(stain | bad)
