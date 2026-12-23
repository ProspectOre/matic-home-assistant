"""The zone commands, byte for byte."""

from __future__ import annotations

import math
from typing import Any
from unittest.mock import AsyncMock

import pytest

from custom_components.matic_robot.client.api import MaticHermesClient
from custom_components.matic_robot.client.commands import (
    encode_zone_addition,
    encode_zone_removal,
)
from custom_components.matic_robot.client.models import MapZone

# Samples the owner took from the app's own encoder, not from a robot: mission
# 42, a circle of radius 0.5 centred on (-2, -1) in map metres, and region 7.
ADD_SAMPLE = "0a05152a000000221512130a110a0a0d000000c015000080bf150000003f"
REMOVE_SAMPLE = "0a05152a0000001a0107"
SQUARE = ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0))


def test_commands_match_the_samples() -> None:
    added = encode_zone_addition(mission_id=42, x=-2.0, y=-1.0, radius=0.5)
    assert added.hex() == ADD_SAMPLE
    assert encode_zone_removal(mission_id=42, region_id=7).hex() == REMOVE_SAMPLE
    # IDs are packed, so a large one is a longer value in the same field.
    large = encode_zone_removal(mission_id=42, region_id=300)
    assert large.hex() == "0a05152a0000001a02ac02"


@pytest.mark.parametrize("bad", [{"x": math.nan}, {"y": math.inf}, {"radius": 0.0}])
def test_an_area_needs_real_measurements(bad: dict[str, float]) -> None:
    with pytest.raises(ValueError, match="finite centre"):
        encode_zone_addition(**{"mission_id": 42, "x": 1, "y": 1, "radius": 1} | bad)


@pytest.mark.parametrize("region_id", [-1, 2**32])
def test_a_region_id_has_32_bits(region_id: int) -> None:
    with pytest.raises(ValueError, match="32-bit"):
        encode_zone_removal(mission_id=42, region_id=region_id)


@pytest.mark.parametrize(
    ("kind", "class_value", "channel"),
    [("no_go", 0, "nogo_command"), ("pass_through", 3, "no_clean_command")],
)
async def test_each_kind_has_its_own_channel(
    kind: Any, class_value: int, channel: str
) -> None:
    """The payloads are alike, so the channel is what tells the kinds apart."""
    client = MaticHermesClient("robot.local", 1, hostname="robot.local")
    send = client._connection._async_send_channel_payload = AsyncMock()
    await client.async_add_zone_circle(kind, 42, (-2.0, -1.0), 0.5)
    await client.async_remove_zone_region(
        MapZone(42, kind, class_value, SQUARE, region_id=7)
    )
    sent = [(call.args[0], call.args[1].hex()) for call in send.await_args_list]
    assert sent == [(channel, ADD_SAMPLE), (channel, REMOVE_SAMPLE)]


async def test_a_zone_the_robot_made_is_not_removed() -> None:
    client = MaticHermesClient("robot.local", 1, hostname="robot.local")
    send = client._connection._async_send_channel_payload = AsyncMock()
    with pytest.raises(ValueError, match="only a no-go or pass-through"):
        await client.async_remove_zone_region(MapZone(42, "stairs", 2, SQUARE))
    send.assert_not_awaited()
