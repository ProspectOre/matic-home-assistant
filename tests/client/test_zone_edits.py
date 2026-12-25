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
CIRCLE = (-2.0, -1.0, 0.5)
SQUARE = ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0))


def test_commands_match_the_samples() -> None:
    added = encode_zone_addition(mission_id=42, circles=[CIRCLE])
    assert added.hex() == ADD_SAMPLE
    assert encode_zone_removal(mission_id=42, region_id=7).hex() == REMOVE_SAMPLE
    # IDs are packed, so a large one is a longer value in the same field.
    large = encode_zone_removal(mission_id=42, region_id=300)
    assert large.hex() == "0a05152a0000001a02ac02"


def test_a_drawn_shape_is_one_command_that_repeats_the_circle() -> None:
    """A custom area is drawn the same way; no sample of a zone has two circles."""
    command = encode_zone_addition(mission_id=42, circles=[CIRCLE, CIRCLE])
    circle = ADD_SAMPLE[-38:]
    assert command.hex() == f"0a05152a00000022281226{circle * 2}"


@pytest.mark.parametrize(
    ("circles", "problem"),
    [
        ([], "at least one"),
        ([CIRCLE] * 513, "at most 512"),
        ([(math.nan, 1, 1)], "finite"),
        ([(1, math.inf, 1)], "finite"),
        ([(1, 1, 0.0)], "between 0.05 and 2.5"),
        ([(1, 1, 2.6)], "between 0.05 and 2.5"),
    ],
)
def test_a_shape_needs_real_circles(circles: list[Any], problem: str) -> None:
    with pytest.raises(ValueError, match=problem):
        encode_zone_addition(mission_id=42, circles=circles)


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
    await client.async_add_drawn_zone(kind, 42, [CIRCLE])
    await client.async_remove_zone_region(
        MapZone(42, kind, class_value, SQUARE, region_id=7)
    )
    sent = [(call.args[0], call.args[1].hex()) for call in send.await_args_list]
    assert sent == [(channel, ADD_SAMPLE), (channel, REMOVE_SAMPLE)]


async def test_a_zone_the_robot_made_is_not_removed() -> None:
    client = MaticHermesClient("robot.local", 1, hostname="robot.local")
    send = client._connection._async_send_channel_payload = AsyncMock()
    with pytest.raises(ValueError, match="can't be removed"):
        await client.async_remove_zone_region(MapZone(42, "stairs", 2, SQUARE))
    send.assert_not_awaited()
