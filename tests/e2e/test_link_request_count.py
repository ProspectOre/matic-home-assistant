"""The record of a lost connection says how many requests it carried."""

from __future__ import annotations

import asyncio

from custom_components.matic_robot.client.auth import HermesCredential

from .conftest import hermes_client
from .hermes_sim import RunningSimulator


async def test_a_lost_connection_records_its_requests(
    simulator: RunningSimulator, credential: HermesCredential
) -> None:
    async with hermes_client(simulator, credential) as client:
        channel = await client._connection.async_channel()
        for _ in range(3):
            await client.async_get_state()
        # A client's streams take the odd ids: 1, 3, 5 and so on.
        http2 = channel._protocol.connection._connection
        requests = (http2.highest_outbound_stream_id + 1) // 2
        simulator.link.drop()
        async with asyncio.timeout(5):
            await channel.lost.wait()
            # The loss is recorded before the next connection opens.
            await client._connection.async_channel()
        lost = client.activity_journal.transport_snapshot

    assert requests >= 3
    assert lost[0]["kind"] == "hermes_link_lost"
    assert lost[0]["requests"] == requests
