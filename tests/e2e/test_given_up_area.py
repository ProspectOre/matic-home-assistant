"""A plan goes on after the robot gives a drawn area up, without credit."""

from __future__ import annotations

from typing import Any

import pytest
from homeassistant.core import HomeAssistant, callback

from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.run_history import managed_entry

from .hermes_sim import SimulatedRobot
from .plan_run import PlanRun
from .test_mixed_area_plan import AREA_ID, AREA_NAME, _poll_until, _save_area


def _record(hass: HomeAssistant, *names: str) -> list[tuple[str, dict[str, Any]]]:
    events: list[tuple[str, dict[str, Any]]] = []
    for name in names:
        hass.bus.async_listen(
            name,
            callback(lambda event, name=name: events.append((name, dict(event.data)))),
        )
    return events


@pytest.mark.parametrize("last", [False, True], ids=["then-a-room", "last"])
async def test_a_plan_never_credits_an_area_it_gave_up(
    plan: PlanRun, robot: SimulatedRobot, hass: HomeAssistant, last: bool
) -> None:
    await _save_area(plan)
    area = {"area": AREA_NAME}
    study = {"room": "Study", "cleaning_mode": "vacuum"}
    await plan.call(
        DOMAIN,
        "save_plan",
        plan_id="rug",
        name="Rug",
        run_behavior="ordered",
        rooms=[area] if last else [area, study],
    )
    events = _record(
        hass,
        f"{DOMAIN}_area_failed",
        f"{DOMAIN}_area_finished",
        f"{DOMAIN}_room_completed",
    )
    finishes = _record(hass, f"{DOMAIN}_plan_finished")
    await plan.start_service("run_selected_plan", plan="rug")
    await plan.wait_for_area_accepted(AREA_ID)
    robot.finish_session(unreachable=True)
    robot.arrive_at_dock()
    if not last:
        # The plan goes on with its next room.
        await _poll_until(plan, lambda: robot.current_area == "Study")
        # A room that ends before the plan saw it start isn't this case.
        await plan.wait_for_room_start(room="Study")
        robot.finish_room()
        robot.finish_session()
        robot.arrive_at_dock()
    await plan.outcome()

    name, failed = events[0]
    assert name == f"{DOMAIN}_area_failed"
    assert (failed["area_id"], failed["reason_code"]) == (AREA_ID, "area_not_cleaned")
    assert [name for name, _data in events[1:]] == (
        [] if last else [f"{DOMAIN}_room_completed"]
    )
    ((_name, finished),) = finishes
    assert (finished["outcome"], finished["reason_code"]) == (
        "completed",
        "all_rooms_settled",
    )
    session = plan.entry.runtime_data.session
    stored = plan.entry.runtime_data.cleaning_plans.repository.robot(
        session.info.serial_number
    )
    record = stored["area_history"][AREA_ID]
    assert record["last_result"] == "interrupted"
    assert not record.get("completed_runs")
    entry = managed_entry(stored["run_history"][-1], manual=False)
    assert (entry["outcome"], entry["ending"]) == (
        ("not_finished", "not_cleaned") if last else ("finished", "finished")
    )
