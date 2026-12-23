"""A managed clean through the water refill a mopping robot makes."""

from __future__ import annotations

import pytest
from homeassistant.exceptions import ServiceValidationError

from .hermes_sim import SimulatedRobot
from .plan_run import VACUUM, PlanRun, expect_finished
from .sim_refill import refill, run_dry, wait_at_sink


def _vacuum(plan: PlanRun) -> tuple[str, object]:
    state = plan.hass.states.get(VACUUM)
    assert state is not None
    return state.state, state.attributes.get("water_refill")


async def test_a_refill_holds_the_room_and_the_clean_carries_on(
    plan: PlanRun, robot: SimulatedRobot
) -> None:
    await plan.start()
    await plan.poll()
    assert _vacuum(plan) == ("cleaning", None)
    sent = robot.received()

    run_dry(robot, "Study")
    await plan.poll()
    assert _vacuum(plan) == ("paused", "heading_to_sink")
    assert plan.held() == "water_refill"

    wait_at_sink(robot, "Study")
    await plan.poll()
    assert _vacuum(plan) == ("paused", "waiting_for_refill")
    # Start would replace the clean the robot is holding.
    with pytest.raises(ServiceValidationError) as err:
        await plan.call("vacuum", "start")
    assert err.value.translation_key == "water_refill_in_progress"

    refill(robot, "Kitchen")
    await plan.poll()
    assert _vacuum(plan) == ("cleaning", None)
    assert plan.held() is None

    robot.finish_room()
    await plan.poll()
    robot.finish_room()
    robot.finish_session()
    await plan.poll()
    robot.arrive_at_dock()
    expect_finished(
        await plan.outcome(), "completed", "all_rooms_verified", 2, "docked"
    )
    # The robot went to the sink and back on its own.
    assert robot.received() == sent
