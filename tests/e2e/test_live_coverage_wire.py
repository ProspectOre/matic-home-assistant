"""Follow cleaning coverage through the robot connection and private map API."""

from __future__ import annotations

import asyncio

import pytest
from pytest_homeassistant_custom_component.typing import ClientSessionGenerator

from tests.test_live_coverage import _page

from .hermes_sim import RunningSimulator, SimulatedRobot
from .plan_run import VACUUM, PlanRun, state_becomes

pytestmark = pytest.mark.usefixtures("frontend", "fast_empty_reads")


@pytest.mark.parametrize(
    ("pass_value", "expected_layer"),
    [(1, "vacuum"), (16, "mop"), (17, "both")],
)
async def test_live_coverage_resumes_after_robot_disconnect_without_replay(
    plan: PlanRun,
    robot: SimulatedRobot,
    simulator: RunningSimulator,
    hass_client: ClientSessionGenerator,
    pass_value: int,
    expected_layer: str,
) -> None:
    assert robot.floor is not None
    http = await hass_client()
    url = f"/api/matic_robot/runs/{plan.entry.entry_id}?coverage=live"

    def report_passes(covered: int) -> None:
        tile = _page(
            bytes([pass_value]) * covered + bytes(1024 - covered),
            robot.floor.mission_id,
        )
        # The server delivers this first page, then waits for its ACK.
        # Only the second tile contains completed cleaning.
        first = _page(bytes(1024), robot.floor.mission_id, x=-2)
        robot.set_collection(
            "map_combined_coverage", [(first.key, first.value), (tile.key, tile.value)]
        )

    async def coverage():
        async with http.get(url) as response:
            assert response.status == 200
            assert "no-store" in response.headers["Cache-Control"]
            return await response.json()

    async def wait_coverage(predicate):
        async with asyncio.timeout(8):
            for _ in range(240):
                if predicate(result := await coverage()):
                    return result
                await asyncio.sleep(0.05)
            pytest.fail("verified coverage did not arrive")

    assert await coverage() == {}
    report_passes(0)
    await plan.start()
    await plan.poll()
    baseline = await wait_coverage(lambda result: "layers" in result)
    assert baseline["layers"] == {"vacuum": [], "mop": [], "both": []}
    report_passes(128)
    before = await wait_coverage(
        lambda result: bool(result.get("layers", {}).get(expected_layer))
    )
    assert before["map_session_key"] == baseline["map_session_key"]
    assert {name for name, rings in before["layers"].items() if rings} == {
        expected_layer
    }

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
    after = await wait_coverage(
        lambda result: (
            bool(result.get("layers", {}).get(expected_layer))
            and result["layers"][expected_layer] != before["layers"][expected_layer]
        )
    )
    assert after["map_session_key"] == baseline["map_session_key"]
    assert {name for name, rings in after["layers"].items() if rings} == {
        expected_layer
    }
    assert after["layers"][expected_layer] != before["layers"][expected_layer]
    assert robot.received() == commands

    robot.app_takes_over()
    await plan.poll()
    replacement = await wait_coverage(
        lambda result: result.get("layers") == baseline["layers"]
    )
    assert replacement["map_session_key"] == baseline["map_session_key"]
    assert replacement["layers"] == baseline["layers"]
    assert robot.received() == commands
