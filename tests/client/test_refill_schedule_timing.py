"""Read-only timing for refill events that contain unfamiliar fields."""

import pytest

from custom_components.matic_robot.client.schedule_edits import _stored
from custom_components.matic_robot.client.schedule_messages import (
    ScheduleKind,
    encode_zone,
)
from custom_components.matic_robot.client.wire_encoding import bytes_field, varint_field


def event(*, days=(1,), minute=540, enabled=1, extra=True):
    """Build a synthetic event with independently controlled fields."""
    day_fields = b"".join(varint_field(day, 1) for day in days)
    time_fields = (
        varint_field(1, minute) if minute is not None else b""
    ) + bytes_field(4, encode_zone("UTC", 0))
    weekly = bytes_field(1, day_fields) + bytes_field(3, time_fields)
    return (
        bytes_field(1, weekly)
        + bytes_field(4, varint_field(1, 1800))
        + (varint_field(6, enabled) if enabled is not None else b"")
        + (varint_field(11, 1) if extra else b"")
    )


@pytest.mark.parametrize(
    "payload",
    [
        # Duplicate or incorrectly typed fields cannot establish a time.
        event() + varint_field(6, 1),
        event() + bytes_field(1, b""),
        bytes_field(1, bytes_field(1, varint_field(1, 1)) * 2) + varint_field(6, 1),
        bytes_field(1, bytes_field(1, varint_field(1, 1) * 2)) + varint_field(6, 1),
        bytes_field(1, bytes_field(1, bytes_field(1, b"x"))) + varint_field(6, 1),
        bytes_field(
            1,
            bytes_field(1, varint_field(1, 1))
            + bytes_field(3, varint_field(1, 540) * 2),
        )
        + varint_field(6, 1),
        bytes_field(
            1,
            bytes_field(1, varint_field(1, 1))
            + bytes_field(3, varint_field(1, 540)) * 2,
        )
        + varint_field(6, 1),
    ],
)
def test_ambiguous_timing_is_never_used(payload):
    from custom_components.matic_robot.client.schedule_messages import (
        decode_refill_timing,
    )

    assert decode_refill_timing(payload) is None


async def test_an_unfamiliar_refill_still_cannot_be_edited():
    from unittest.mock import AsyncMock, patch
    from uuid import UUID

    from custom_components.matic_robot.client.schedule_edits import (
        ScheduleChangedError,
        ScheduleEditor,
    )

    key = ScheduleKind.REFILL.encode_key(42, UUID(int=7))
    editor = ScheduleEditor(None)
    payload = event()
    current = _stored(ScheduleKind.REFILL, key, payload)
    with patch.object(editor, "_async_entries", AsyncMock(return_value={key: payload})):
        with pytest.raises(ScheduleChangedError):
            await editor.async_change(key, current.revision, lambda value: value)
