"""The map commands' bytes, and what the robot's state says about its map."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from custom_components.matic_robot.client import send_once
from custom_components.matic_robot.client.exceptions import RequestTimeoutError
from custom_components.matic_robot.client.mapping import (
    RobotMapping,
    encode_keep_mission,
    encode_label_rooms,
    mapping_stage,
)
from custom_components.matic_robot.client.mission import MissionGround
from custom_components.matic_robot.client.models import RobotOperationalState
from custom_components.matic_robot.client.operational_state import (
    decode_operational_state,
)
from custom_components.matic_robot.client.proto.hermes_pb2 import KabukiOutputWire

KNOWN = MissionGround(1, 1, True)


def test_the_commands_have_the_bytes_the_app_builds() -> None:
    assert encode_keep_mission(MissionGround(0x01020304, None, False)) == bytes.fromhex(
        "0a070a051504030201"
    )
    assert encode_keep_mission(MissionGround(None, None, False)) == bytes.fromhex(
        "0a021200"
    )
    assert encode_label_rooms(
        0x01020304, "00112233-4455-4677-8899-aabbccddeeff"
    ) == bytes.fromhex(
        "0a0515040302011214121209774655443322110011ffeeddccbbaa99881a060a020a001001"
    )


@pytest.mark.parametrize(
    ("state", "ground", "stage"),
    [
        ({}, KNOWN, None),
        ({}, None, None),
        ({}, MissionGround(1, 2, False), "new_area"),
        ({}, MissionGround(1, 1, False), "unmapped"),
        ({}, MissionGround(None, None, False), "unmapped"),
        # Nothing to do with the map while the robot cleans.
        (
            {"cleaning": True, "charging_idle": False},
            MissionGround(1, 2, False),
            None,
        ),
        ({"state_codes": (103,)}, KNOWN, "mapping"),
        ({"state_codes": (117,)}, KNOWN, "labeling_rooms"),
        ({"state_codes": (118,)}, None, "clearing_map"),
    ],
)
def test_what_the_robot_does_with_its_map(
    state: dict, ground: MissionGround | None, stage: str | None
) -> None:
    idle = {
        "battery_percentage": 90,
        "state_codes": (),
        "error_codes": (),
        "charging_idle": True,
        "charging": False,
        "low_charge": False,
        "paused": False,
        "cleaning": False,
        "returning": False,
    }
    assert mapping_stage(RobotOperationalState(**{**idle, **state}), ground) == stage


async def test_a_parked_robot_that_ignores_the_command_did_not_start(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """It still reports the drive that ended there, which is no sign of mapping."""
    monkeypatch.setattr(send_once, "READBACK_TIMEOUT_SECONDS", 0.05)
    monkeypatch.setattr(send_once, "READBACK_INTERVAL_SECONDS", 0.01)
    sent = []

    async def send(channel, _payload, *, before_send, on_attempted=None) -> None:
        await before_send()
        sent.append(channel)

    async def get_state() -> RobotOperationalState:
        return decode_operational_state(
            KabukiOutputWire(states=[104, 109, 212]).SerializeToString()
        )

    client = SimpleNamespace(
        async_get_state=get_state,
        _connection=SimpleNamespace(_async_send_channel_payload=send),
    )
    mapping = RobotMapping(client)
    monkeypatch.setattr(
        mapping, "async_get_ground", AsyncMock(return_value=MissionGround(1, 2, False))
    )
    with pytest.raises(RequestTimeoutError, match="did not start mapping"):
        await mapping.async_find_itself(lambda: None)
    assert sent == ["user_command"]
