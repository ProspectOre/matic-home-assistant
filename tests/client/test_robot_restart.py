"""A restart counts only once the robot is known to have taken the command."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from custom_components.matic_robot.client import MaticError, robot_care
from custom_components.matic_robot.client.operational_state import (
    decode_operational_state,
)
from custom_components.matic_robot.client.robot_care import RobotCare


@pytest.mark.parametrize("taken", [True, False])
async def test_silence_shows_a_restart_only_after_a_command_that_arrived(
    monkeypatch: pytest.MonkeyPatch, taken: bool
) -> None:
    monkeypatch.setattr(robot_care, "_READBACK_INTERVAL_SECONDS", 0)
    sent = False

    async def get_state():
        if sent:
            raise MaticError("The link ended")
        return decode_operational_state(b"")

    async def get_property(_name: str) -> bytes:
        return b"\x0a\x00"

    async def send(_channel, _payload, *, on_attempted, before_send) -> None:
        nonlocal sent
        await before_send()
        on_attempted()
        sent = True
        if not taken:
            raise MaticError("The link ended")

    client = SimpleNamespace(
        async_get_state=get_state,
        async_get_property=get_property,
        _connection=SimpleNamespace(_async_send_channel_payload=send),
    )
    restart = RobotCare(client).async_restart(lambda: None)
    if taken:
        await restart
    else:
        with pytest.raises(MaticError, match="The link ended"):
            await restart
