"""An automation tells the drive home from a clean from the one from the sink."""

from __future__ import annotations

from homeassistant.core import HomeAssistant

from .hermes_sim import Phase, SimulatedRobot
from .plan_run import VACUUM, PlanRun
from .sim_refill import refill, run_dry, wait_at_sink


def _shown(hass: HomeAssistant) -> tuple[str, str | None, str | None]:
    state = hass.states.get(VACUUM)
    assert state is not None
    attributes = state.attributes
    return state.state, attributes["going_to"], attributes["returning_from"]


async def _report(plan: PlanRun, *codes: int) -> tuple[str, str | None, str | None]:
    """Report these codes in place of the simulator's own."""
    plan.robot.state_codes = codes
    plan.robot._refresh_state()
    await plan.poll()
    return _shown(plan.hass)


async def test_a_clean_with_a_refill_and_then_a_refill_alone(
    hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot
) -> None:
    await plan.start("Kitchen")
    run_dry(robot, "Study")
    await plan.poll()
    wait_at_sink(robot, "Study")
    await plan.poll()
    refill(robot, "Kitchen")
    await plan.poll()
    robot.finish_room()
    robot.finish_session()
    await plan.poll()
    assert _shown(hass) == ("returning", None, "clean")
    robot.arrive_at_dock()
    await plan.outcome()
    await plan.poll()
    assert _shown(hass) == ("docked", None, None)

    # The robot's own refill schedule, or the Matic app, sends it out.
    robot._set_phase(Phase.PARKED)
    assert await _report(plan, 104, 212, 301) == ("returning", "sink", None)
    assert await _report(plan, 212, 300) == ("idle", None, None)
    assert await _report(plan, 104, 105, 212) == ("returning", None, "sink")
    robot.state_codes = ()
    robot.arrive_at_dock()
    await plan.poll()
    assert _shown(hass) == ("docked", None, None)


async def test_the_codes_a_robot_sent_on_a_trip_to_the_sink(
    hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot
) -> None:
    """Recorded on December 27, 2026, on firmware v189.8, with a refill."""
    robot._set_phase(Phase.PARKED)
    seen = [
        await _report(plan, 212, *codes)
        for codes in (
            (107,),
            (107, 301),
            (109, 301),
            (104, 301),
            (104, 300),
            (109, 300),
            (105, 223),
            (104, 105, 223),
        )
    ]
    assert ("returning", "sink", None) in seen
    assert seen[-3:] == [
        ("idle", None, None),
        ("idle", None, None),
        ("returning", None, "sink"),
    ], seen
