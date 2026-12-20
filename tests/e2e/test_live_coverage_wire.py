"""Follow cleaning coverage through the robot connection and private map API."""

from __future__ import annotations

import pytest
from pytest_homeassistant_custom_component.typing import ClientSessionGenerator

from tests.test_live_coverage import _page

from .hermes_sim import RunningSimulator, SimulatedRobot
from .plan_run import VACUUM, PlanRun, state_becomes

pytestmark = pytest.mark.usefixtures("frontend", "fast_empty_reads")


async def test_live_coverage_resumes_after_robot_disconnect_without_replay(
    plan: PlanRun,
    robot: SimulatedRobot,
    simulator: RunningSimulator,
    hass_client: ClientSessionGenerator,
) -> None:
    assert robot.floor is not None
    http = await hass_client()
    url = f"/api/matic_robot/runs/{plan.entry.entry_id}?coverage=live"

    def report_passes(covered: int) -> None:
        tile = _page(
            bytes([1]) * covered + bytes(1024 - covered), robot.floor.mission_id
        )
        robot.set_collection("map_combined_coverage", [(tile.key, tile.value)])

    async def coverage():
        async with http.get(url) as response:
            assert response.status == 200
            assert "no-store" in response.headers["Cache-Control"]
            return await response.json()

    assert await coverage() == {}
    report_passes(0)
    await plan.start()
    await plan.poll()
    baseline = await coverage()
    assert baseline["layers"] == {"vacuum": [], "mop": [], "both": []}
    report_passes(128)
    before = await coverage()
    assert before["map_session_key"] == baseline["map_session_key"]
    assert before["layers"]["vacuum"]
    assert not before["layers"]["mop"] and not before["layers"]["both"]

    commands = robot.received()
    try:
        simulator.link.cut()
        await state_becomes(plan.hass, VACUUM, "unavailable")
        assert await coverage() == {}
        report_passes(1024)
    finally:
        simulator.link.restore()
    await state_becomes(plan.hass, VACUUM, "cleaning")
    await plan.poll()
    after = await coverage()
    assert after["map_session_key"] == baseline["map_session_key"]
    assert after["layers"]["vacuum"]
    assert after["layers"]["vacuum"] != before["layers"]["vacuum"]
    assert not after["layers"]["mop"] and not after["layers"]["both"]
    assert robot.received() == commands

    robot.app_takes_over()
    await plan.poll()
    replacement = await coverage()
    assert replacement["map_session_key"] == baseline["map_session_key"]
    assert replacement["layers"] == baseline["layers"]
    assert robot.received() == commands
