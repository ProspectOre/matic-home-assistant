"""Matic Map reads the robot's map as it opens."""

from __future__ import annotations

from custom_components.matic_robot.client.models import FloorPlan
from custom_components.matic_robot.const import MAP_REOPEN_INTERVAL_SECONDS
from custom_components.matic_robot.heartbeat import monotonic
from tests.session_fakes import idle_client, start_session


async def test_opening_the_map_reads_it_unless_it_was_just_read(
    hass, monkeypatch
) -> None:
    client = idle_client()
    client.async_get_floor_plan.return_value = FloorPlan(42, "partition", b"", ())
    session = await start_session(hass, client)
    reads = client.async_get_floor_plan
    reads.reset_mock()

    session.heartbeat.async_map_opened()
    await hass.async_block_till_done(wait_background_tasks=True)
    reads.assert_not_awaited()

    now = monotonic() + MAP_REOPEN_INTERVAL_SECONDS
    monkeypatch.setattr(
        "custom_components.matic_robot.heartbeat.monotonic", lambda: now
    )
    session.heartbeat.async_map_opened()
    await hass.async_block_till_done(wait_background_tasks=True)
    reads.assert_awaited_once()
