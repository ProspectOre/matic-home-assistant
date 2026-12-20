"""Overlapping browser reads share one native coverage snapshot."""

import asyncio

import pytest

from tests.test_live_coverage import _page

pytestmark = pytest.mark.usefixtures("frontend", "fast_empty_reads")


async def test_overlapping_coverage_reads_use_one_acknowledged_snapshot(
    plan, robot, hass_client
):
    assert robot.floor is not None
    http = await hass_client()
    collection = "map_combined_coverage"
    mission = robot.floor.mission_id
    url = f"/api/matic_robot/runs/{plan.entry.entry_id}?coverage=live"

    def publish(changed):
        pages = []
        for x in range(120):
            data = (
                bytes([17]) * 32 + bytes(992) if changed and x == 119 else bytes(1024)
            )
            tile = _page(data, mission, x=x)
            pages.append((tile.key, tile.value))
        robot.set_collection(collection, pages)

    async def read():
        async with http.get(url) as response:
            assert response.status == 200
            return await response.json()

    publish(False)
    await plan.start()
    await plan.poll()

    async def wait_for_layers(check):
        async with asyncio.timeout(12):
            for _ in range(240):
                if check(result := await read()):
                    return result
                await asyncio.sleep(0.05)
            pytest.fail("verified coverage did not arrive")

    baseline = await wait_for_layers(lambda result: "layers" in result)
    assert baseline["layers"] == {"vacuum": [], "mop": [], "both": []}

    initial_reads = robot.reads[collection]
    publish(True)
    # There are no HTTP observers while the robot delivers the next batch.
    collector = plan.entry.runtime_data.live_coverage
    async with asyncio.timeout(8):
        for _ in range(160):
            if any(row.get("combined_rings", 0) for row in collector.evidence()):
                break
            await asyncio.sleep(0.05)
        else:
            pytest.fail("the collector did not see coverage without an HTTP viewer")
    first, second = await asyncio.gather(read(), read())
    assert first == second
    assert first["map_session_key"] == baseline["map_session_key"]
    assert first["layers"]["both"]
    assert robot.reads[collection] == initial_reads
