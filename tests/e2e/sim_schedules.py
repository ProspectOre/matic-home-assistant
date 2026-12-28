"""How the simulated robot changes its schedules when it is sent an edit."""

from __future__ import annotations

from typing import TYPE_CHECKING

from .sim_mission import bytes_field, fixed32_int, read_fields, uuid_wire

if TYPE_CHECKING:
    from uuid import UUID

    from .hermes_sim import SimulatedRobot

_ON, _OFF, _SUGGESTED = (bytes_field(number, b"") for number in (8, 9, 10))
# Each channel's collection, and what its request fields ask for.
EDIT_CHANNELS = {
    "edit_schedule": ("schedule_events", {2: "save", 3: "remove", 4: "toggle"}),
    "edit_sink_summon_schedule": ("sink_summons", {1: "save", 2: "remove"}),
}


# A robot keeps the setting of a Heavy duty vacuum goal, sent as 0, as 3.
_HEAVY_DUTY = b"\x1a\x08\x08\x00", b"\x1a\x08\x08\x03"


def refill_key(event_id: UUID, *, mission_id: int = 42) -> bytes:
    """Encode the key a real robot stores a refill schedule under."""
    return bytes_field(1, bytes_field(1, uuid_wire(event_id))) + bytes_field(
        2, fixed32_int(2, mission_id)
    )


def edit_schedule(robot: SimulatedRobot, channel: str, payload: bytes) -> None:
    """Save, remove or flip one schedule, storing a saved one as a robot does."""
    if robot.ignore_schedule_edits:
        return
    collection, requests = EDIT_CHANNELS[channel]
    ((number, _, body),) = read_fields(payload)
    assert isinstance(body, bytes)
    stored = dict(robot.entries(collection) or [])
    match requests[number]:
        case "save":
            (_, _, key), (_, _, event) = read_fields(body)
            stored[key] = event.replace(*_HEAVY_DUTY)
        case "remove":
            stored.pop(body, None)
        case "toggle":
            value = stored[body]
            old, new = (_ON, _OFF) if _ON in value else (_OFF, _ON)
            # The app sends the same flip to use a suggestion.
            stored[body] = value.replace(old, new).replace(_SUGGESTED, _ON)
    robot.set_collection(collection, stored.items())
