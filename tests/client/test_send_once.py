"""A command goes out once, and the robot's state says whether it arrived."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from custom_components.matic_robot.client import MaticError
from custom_components.matic_robot.client.send_once import async_send_once


@pytest.mark.parametrize("left", [True, False])
async def test_only_a_command_that_left_is_looked_for(left: bool) -> None:
    sent = []
    looked = []

    async def send(channel, payload, *, on_attempted, before_send) -> None:
        sent.append((channel, payload))
        if left:
            on_attempted()
        raise MaticError("The link ended")

    async def shown() -> bool:
        looked.append(True)
        return True

    client = SimpleNamespace(
        _connection=SimpleNamespace(_async_send_channel_payload=send)
    )
    command = async_send_once(client, "update_command", b"\x0a\x00", shown, "No")
    if left:
        await command
    else:
        with pytest.raises(MaticError, match="The link ended"):
            await command
    assert sent == [("update_command", b"\x0a\x00")]
    assert looked == [True] * left
