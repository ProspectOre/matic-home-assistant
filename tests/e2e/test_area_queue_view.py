"""Matic Map's Home queue during a plan run with a custom area, on the simulator."""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
from homeassistant.core import HomeAssistant, callback
from pytest_homeassistant_custom_component.typing import ClientSessionGenerator

from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.http import queue_api_url

from .hermes_sim import SimulatedRobot
from .plan_run import PlanRun
from .test_area_queue_changes import _finish_leg, _save_areas, _wait_for_leg

pytestmark = pytest.mark.usefixtures("frontend")


def _steps(body: dict[str, Any]) -> list[tuple[str, str, str, str]]:
    return [
        (step["kind"], step["name"], step["position"], step["source"])
        for step in body["steps"]
    ]


async def test_the_queue_lists_a_plan_runs_area_and_later_parts(
    plan: PlanRun,
    robot: SimulatedRobot,
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
) -> None:
    await _save_areas(plan)
    await plan.call(
        DOMAIN,
        "save_plan",
        plan_id="mixed",
        name="Kitchen, Rug, Study",
        run_behavior="ordered",
        rooms=[
            {"room": "Kitchen", "cleaning_mode": "vacuum"},
            {"area": "Rug"},
            {"room": "Study", "cleaning_mode": "vacuum"},
        ],
    )
    events: list[tuple[str, Any]] = []
    for name in ("room_completed", "area_finished"):
        hass.bus.async_listen(
            f"{DOMAIN}_{name}",
            callback(lambda event, name=name: events.append((name, dict(event.data)))),
        )
    client = await hass_client()

    async def read() -> dict[str, Any]:
        await plan.poll()
        response = await client.get(queue_api_url(plan.entry.entry_id))
        assert response.status == 200
        return await response.json()

    await plan.start_service("run_selected_plan", plan="mixed")
    async with asyncio.timeout(30):
        while (body := await read())["source"] == "unavailable":
            pass
    # The robot's queue holds Kitchen; the run's later parts follow it.
    assert body["source"] in {"robot", "executor"}
    assert _steps(body)[1:] == [
        ("area", "Rug", "waiting", "executor"),
        ("room", "Study", "waiting", "executor"),
    ]
    assert body["steps"][0]["name"] == "Kitchen"
    assert [area["name"] for area in body["areas"]] == ["Rug"]

    await _finish_leg(plan, robot, events, 1)
    await _wait_for_leg(plan, robot, 2)
    body = await read()
    assert body["source"] == "executor"
    assert body["current_room_id"] is None
    assert _steps(body) == [
        ("area", "Rug", "current", "executor"),
        ("room", "Study", "waiting", "executor"),
    ]

    # Clean again on the area being cleaned adds it to the end of the run.
    await plan.call(DOMAIN, "clean_room_again", room="Rug")
    assert _steps(await read())[1:] == [
        ("room", "Study", "waiting", "executor"),
        ("area", "Rug", "waiting", "executor"),
    ]
