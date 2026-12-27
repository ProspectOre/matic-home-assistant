"""Decode the updater, the holiday songs and the brush roll question."""

from __future__ import annotations

import pytest

from custom_components.matic_robot.client.models import BrushRollPrompt
from custom_components.matic_robot.client.operational_state import (
    decode_operational_state,
)
from custom_components.matic_robot.client.robot_care import (
    HolidaySong,
    UpdateStatus,
    decode_song,
    decode_update_status,
)
from custom_components.matic_robot.client.telemetry_fields import (
    TELEMETRY_NESTED_MAX_BYTES,
)
from custom_components.matic_robot.client.wire_encoding import (
    bytes_field,
    varint_field,
)


@pytest.mark.parametrize(
    ("payload", "status"),
    [
        (b"\x0a\x00", UpdateStatus("idle")),
        (b"\x12\x00", UpdateStatus("busy")),
        (b"\x22\x00", UpdateStatus("error")),
        (b"\x2a\x00", UpdateStatus("complete")),
        # The robot can't check for an update, or is checking.
        (b"\x32\x02\x0a\x00", UpdateStatus("not_available")),
        (b"\x32\x02\x1a\x00", UpdateStatus("not_available")),
        (b"\x32\x02\x12\x00", UpdateStatus("available")),
        (
            b"\x32\x0a\x12\x08\x0a\x06v200.1",
            UpdateStatus("available", release="v200.1"),
        ),
        (b"\x1a\x05\x08\xc8\x01\x10\x32", UpdateStatus("progress", percentage=25)),
        (b"\x1a\x04\x08\x0a\x10\x14", UpdateStatus("progress", percentage=100)),
        (b"\x1a\x03\x08\xc8\x01", UpdateStatus("progress", percentage=0)),
        (b"\x1a\x00", UpdateStatus("progress")),
        (b"\x3a\x00", None),
        (b"\x08\x01", None),
        (b"\x0a\xff", None),
        (b"", None),
        (b"x" * (TELEMETRY_NESTED_MAX_BYTES + 1), None),
        (None, None),
    ],
)
def test_the_updater_state(payload: object, status: UpdateStatus | None) -> None:
    assert decode_update_status(payload) == status


@pytest.mark.parametrize(
    ("payload", "song"),
    [
        (b"\x08\x00", HolidaySong.OH_HANUKKAH),
        (b"\x08\x01", HolidaySong.DECK_THE_HALLS),
        (b"\x08\x02", HolidaySong.JINGLE_BELLS),
        (b"\x08\x03", None),
        (b"", None),
        (b"\x08\x01" * 8, None),
    ],
)
def test_the_song_that_plays(payload: bytes, song: HolidaySong | None) -> None:
    assert decode_song(payload) is song


@pytest.mark.parametrize(
    ("item", "prompt", "holiday"),
    [
        (bytes_field(16, bytes_field(1, b"")), BrushRollPrompt.CLEAN, False),
        (bytes_field(16, bytes_field(2, b"")), BrushRollPrompt.FEEDBACK, False),
        (bytes_field(16, b""), None, False),
        (varint_field(16, 1), None, False),
        (bytes_field(27, varint_field(1, 1)), None, True),
        # Another special event of the robot's.
        (bytes_field(27, varint_field(1, 2)), None, False),
        (bytes_field(17, b""), None, False),
    ],
)
def test_what_the_robot_state_asks_and_offers(
    item: bytes, prompt: BrushRollPrompt | None, holiday: bool
) -> None:
    state = decode_operational_state(varint_field(1, 106) + bytes_field(18, item))
    assert state.brush_roll is prompt
    assert state.holiday_music is holiday
