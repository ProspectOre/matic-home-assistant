"""The established tracked stream can deliver later coverage without reopening."""

import asyncio
from contextlib import aclosing

import pytest

from custom_components.matic_robot.client import MaticHermesClient
from custom_components.matic_robot.client.coverage_tiles import apply_coverage_tile
from custom_components.matic_robot.client.models import HermesCollectionEntry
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


def test_incremental_tile_admission_keeps_last_verified_page() -> None:
    cells = bytes([17]) * 1024
    page = _page(cells, mission=1)
    pages: dict[tuple[int, int], bytes] = {}
    apply_coverage_tile(pages, page, 1)
    apply_coverage_tile(pages, _page(bytes(1024), mission=2), 1)
    with pytest.raises(ValueError):
        apply_coverage_tile(pages, _page(b"invalid", mission=1), 1)
    assert pages == {(-1, 0): cells}
    apply_coverage_tile(pages, HermesCollectionEntry(page.key, b""), 1)
    assert not pages
