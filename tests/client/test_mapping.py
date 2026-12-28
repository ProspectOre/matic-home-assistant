"""The map commands' bytes, and what the robot's state says about its map."""

from __future__ import annotations

import pytest

from custom_components.matic_robot.client.mapping import (
    encode_keep_mission,
    encode_label_rooms,
    mapping_stage,
)
from custom_components.matic_robot.client.mission import MissionGround
from custom_components.matic_robot.client.models import RobotOperationalState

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
