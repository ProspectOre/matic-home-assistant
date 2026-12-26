"""A robot that only drives between two parts of its clean isn't going home."""

from __future__ import annotations

from homeassistant.core import Event, EventStateChangedData, HomeAssistant
from homeassistant.helpers.event import async_track_state_change_event

from .hermes_sim import SimulatedRobot
from .plan_run import VACUUM, PlanRun, expect_finished

# Reported for 22 seconds in the middle of a clean.
BETWEEN_PARTS = (101, 104, 119, 212)
CLEANING = (101, 119, 212)


async def test_a_drive_between_two_parts_of_a_clean_stays_cleaning(
    hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot
) -> None:
    await plan.start("Kitchen")
    shown: list[str] = []

    def changed(event: Event[EventStateChangedData]) -> None:
        if (state := event.data["new_state"]) is not None:
            shown.append(state.state)

    stop = async_track_state_change_event(hass, VACUUM, changed)
    for codes in (BETWEEN_PARTS, CLEANING, BETWEEN_PARTS):
        robot.state_codes = codes
        robot._refresh_state()
        for _ in range(4):
            await plan.poll()
        assert hass.states.get(VACUUM).state == "cleaning"
    stop()
    assert set(shown) <= {"cleaning"}

    robot.state_codes = ()
    robot.finish_room()
    robot.finish_session()
    robot.arrive_at_dock()
    finished = await plan.wait_for_finished()
    expect_finished(finished, "completed", "all_rooms_verified", 1, "docked", rooms=1)
