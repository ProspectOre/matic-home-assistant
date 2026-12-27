"""Go to a spot tapped on the map, through the real client and the simulator."""

from __future__ import annotations

import math
from typing import Any

import pytest
from homeassistant.core import HomeAssistant, ServiceCall
from homeassistant.exceptions import HomeAssistantError
from pytest_homeassistant.common import MockConfigEntry

from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.robot_controls import RobotControls
from custom_components.matic_robot.service_controls import _async_go_to_spot
from custom_components.matic_robot.service_schemas import GO_TO_SPOT_SERVICE_SCHEMA
from custom_components.matic_robot.slam_view_data import map_session_key

from .hermes_sim import RESUME_PAYLOAD, Phase, SimulatedRobot
from .plan_run import VACUUM, PlanRun, poll


@pytest.fixture(autouse=True)
def zones(robot: SimulatedRobot) -> None:
    """Serve the robot's zones, which a spot is checked against."""
    robot.set_collection("zones", [])


def _spot(entry: MockConfigEntry, **changes: Any) -> dict[str, Any]:
    """Return a spot in the simulated Study, on the map in use."""
    return {
        "room": "Study",
        "x": 3.0,
        "y": 0.5,
        "map_session_key": map_session_key(entry.runtime_data),
    } | changes


async def _refused(plan: PlanRun, spot: dict[str, Any]) -> str | None:
    with pytest.raises(HomeAssistantError) as raised:
        await plan.call(DOMAIN, "go_to_spot", **spot)
    return raised.value.translation_key


async def test_the_robot_parks_on_the_spot_facing_the_way_it_came(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    before = plan.entry.runtime_data.session.poses.value
    (pose,) = before.values()
    await plan.call(DOMAIN, "go_to_spot", **_spot(plan.entry))

    assert robot.current_area == "Study"
    assert robot.session is None
    assert robot.position is not None
    assert (robot.position.x, robot.position.y) == pytest.approx((3.0, 0.5))
    assert robot.position.heading == pytest.approx(
        math.atan2(0.5 - pose.y, 3.0 - pose.x), abs=1e-6
    )


async def test_the_vacuum_says_where_it_is_going_until_it_arrives(
    hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot
) -> None:
    async def reported(phase: Phase) -> tuple[str, str | None, str | None]:
        robot._set_phase(phase)
        await poll(hass, plan.entry, robot)
        state = hass.states.get(VACUUM)
        assert state is not None
        attributes = state.attributes
        return state.state, attributes["going_to"], attributes["returning_from"]

    await plan.call(DOMAIN, "go_to_spot", **_spot(plan.entry))
    # The simulator arrives at once; a robot reports returning on the way.
    assert await reported(Phase.RETURNING) == ("returning", "spot", None)
    assert await reported(Phase.PARKED) == ("idle", None, None)
    # Its own trip home after the wait is not the visit.
    assert await reported(Phase.RETURNING) == ("returning", None, "visit")

    await reported(Phase.PARKED)
    await plan.call(DOMAIN, "go_to_room", room="Study")
    assert await reported(Phase.RETURNING) == ("returning", "room", None)
    await plan.call("vacuum", "return_to_base")
    assert await reported(Phase.RETURNING) == ("returning", None, "visit")


async def test_a_robot_without_a_position_still_goes(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    plan.entry.runtime_data.session.poses.set({})
    await plan.call(DOMAIN, "go_to_spot", **_spot(plan.entry))
    assert robot.position is not None
    assert robot.position.heading == 0


async def test_a_spot_during_a_plan_keeps_the_run(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await plan.start()
    await plan.call(DOMAIN, "go_to_spot", **_spot(plan.entry))
    assert robot.phase is Phase.PAUSED
    await plan.call("vacuum", "start")
    assert robot.phase is Phase.CLEANING
    assert len(plan.coverage_commands()) == 1
    assert robot.received()[-1] == RESUME_PAYLOAD


async def test_an_unsafe_or_outdated_spot_sends_nothing(
    plan: PlanRun, robot: SimulatedRobot, monkeypatch: pytest.MonkeyPatch
) -> None:
    entry = plan.entry
    assert (
        await _refused(plan, _spot(entry, map_session_key="b" * 64))
        == "spot_map_changed"
    )
    assert await _refused(plan, _spot(entry, room="Kitchen")) == "spot_outside_room"
    assert await _refused(plan, _spot(entry, x=900.0)) == "spot_outside_room"
    controls = "custom_components.matic_robot.robot_controls."
    monkeypatch.setattr(f"{controls}near_no_go_zone", lambda *_: True)
    assert await _refused(plan, _spot(entry)) == "viewpoint_in_no_go_zone"
    monkeypatch.setattr(f"{controls}readable_zones", lambda _: None)
    assert await _refused(plan, _spot(entry)) == "viewpoint_zones_unavailable"
    assert robot.received() == []


async def test_a_clean_that_ends_first_sends_nothing(
    plan: PlanRun, robot: SimulatedRobot, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The robot held a task when the spot was chosen and none when it was its turn.
    held = iter((True, False))
    monkeypatch.setattr(RobotControls, "holds_task", lambda _: next(held))
    assert await _refused(plan, _spot(plan.entry)) == "spot_task_changed"
    assert robot.received() == []


async def test_a_spot_belongs_to_one_robot(hass: HomeAssistant) -> None:
    with pytest.raises(HomeAssistantError) as raised:
        await _async_go_to_spot(
            hass, ServiceCall(hass, DOMAIN, "go_to_spot"), [VACUUM, "vacuum.other"]
        )
    assert raised.value.translation_key == "single_robot_required"


@pytest.mark.parametrize(
    "bad", [{"x": math.inf}, {"y": math.nan}, {"map_session_key": "short"}]
)
def test_the_action_takes_only_real_coordinates(bad: dict[str, Any]) -> None:
    spot = {"room": "Study", "x": 1, "y": 2, "map_session_key": "a" * 64}
    assert GO_TO_SPOT_SERVICE_SCHEMA({"entity_id": VACUUM, **spot})["x"] == 1.0
    with pytest.raises(Exception, match="expected"):
        GO_TO_SPOT_SERVICE_SCHEMA({"entity_id": VACUUM, **spot, **bad})
