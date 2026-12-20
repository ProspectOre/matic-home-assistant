"""The established tracked stream can deliver later coverage without reopening."""

import asyncio
from contextlib import aclosing

from custom_components.matic_robot.client import MaticHermesClient
from tests.test_live_coverage import _page

from .hermes_sim import SimulatedRobot


async def test_acknowledged_coverage_subscription_stays_open(
    client: MaticHermesClient, robot: SimulatedRobot
) -> None:
    assert robot.floor is not None
    name = "map_combined_coverage"
    mission = robot.floor.mission_id
    first = _page(bytes(1024), mission, x=-1)
    updated = _page(bytes([17]) * 8 + bytes(1016), mission, x=-1)
    late = _page(bytes([16]) * 8 + bytes(1016), mission, x=0)
    robot.set_collection(name, [(first.key, first.value)])
    before = robot.reads[name]
    commands = robot.received()
    async with aclosing(client.async_subscribe_collection_entries(name)) as entries:
        async with asyncio.timeout(5):
            assert (await anext(entries)).value == first.value
            robot.set_collection(
                name, [(updated.key, updated.value), (late.key, late.value)]
            )
            delta = await anext(entries)
            assert delta.key == first.key and delta.value == updated.value
            assert (await anext(entries)).value == late.value
    assert robot.reads[name] == before + 1
    assert robot.received() == commands
