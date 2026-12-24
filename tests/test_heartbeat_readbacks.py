"""An edit's readback stays shown over a slower read that began before it."""

from __future__ import annotations

import asyncio

import pytest

from custom_components.matic_robot.client import MapZone, RobotTelemetry
from tests.session_fakes import idle_client, start_session

ZONES = tuple(
    MapZone(7, "no_go", 1, ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0)), region_id=region)
    for region in (1, 2)
)


@pytest.mark.parametrize("field", ["zones", "floor_zones"])
async def test_a_removed_zone_does_not_come_back_from_an_older_read(
    hass, field: str
) -> None:
    client = idle_client()
    before = RobotTelemetry(software_version="old", zones=ZONES, floor_zones=ZONES)
    client.async_get_telemetry.return_value = before
    session = await start_session(hass, client)
    reading, answer = asyncio.Event(), asyncio.Event()

    async def slow_read() -> RobotTelemetry:
        reading.set()
        await answer.wait()
        return RobotTelemetry(software_version="new", zones=ZONES, floor_zones=ZONES)

    client.async_get_telemetry.side_effect = slow_read
    session.heartbeat._force_full_refresh = True
    read = asyncio.create_task(session.heartbeat.async_refresh())
    await reading.wait()
    session.heartbeat.async_publish_zones(ZONES[:1], floor=field == "floor_zones")
    answer.set()
    await read

    def shown() -> dict[str, tuple[MapZone, ...]]:
        value = session.telemetry.value
        assert value.software_version == "new"
        return {"zones": value.zones, "floor_zones": value.floor_zones}

    kept = {"zones": ZONES, "floor_zones": ZONES, field: ZONES[:1]}
    assert shown() == kept
    # The next heartbeat reads again instead of showing what the slow read cached.
    client.async_get_telemetry.side_effect = None
    client.async_get_telemetry.return_value = RobotTelemetry(
        software_version="new", **kept
    )
    await session.heartbeat.async_refresh()
    assert shown() == kept
