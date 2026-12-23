"""A simulated robot whose no-go and pass-through areas can be added and removed."""

from __future__ import annotations

import math
import struct

from .hermes_sim import SimulatedRobot
from .sim_mission import (
    bytes_field,
    fixed32_float,
    fixed32_int,
    message,
    read_fields,
    varint_field,
)

type Outline = tuple[tuple[float, float], ...]


def square(x: float, y: float, half: float) -> Outline:
    """An outline around a point, reaching ``half`` metres each way."""
    return (
        (x - half, y - half),
        (x + half, y - half),
        (x + half, y + half),
        (x - half, y + half),
    )


def zone_key(mission_id: int, region_id: int, class_value: int = 0) -> bytes:
    """A region's key; a robot leaves out an ID or class of 0."""
    key = bytes_field(1, fixed32_int(2, mission_id))
    if region_id:
        key += varint_field(2, region_id)
    return key + varint_field(3, class_value) if class_value else key


def zone_value(outline: Outline) -> bytes:
    ring = b"".join(
        bytes_field(1, fixed32_float(1, x) + fixed32_float(2, y)) for x, y in outline
    )
    return bytes_field(1, bytes_field(2, ring))


def _float(payload: bytes, wanted: int) -> float:
    """One float of a message; a zero is left out on the wire."""
    for number, _, value in read_fields(payload):
        if number == wanted and isinstance(value, bytes):
            return float(struct.unpack("<f", value)[0])
    return 0.0


def _read_varints(packed: bytes) -> list[int]:
    values, value, shift = [], 0, 0
    for byte in packed:
        value |= (byte & 0x7F) << shift
        shift += 7
        if byte < 0x80:
            values.append(value)
            value = shift = 0
    return values


class EditableRobot(SimulatedRobot):
    """Applies zone edits to its ``zones``; the channel decides the kind.

    ``ignore_edits`` takes the command and changes nothing.
    ``lose_on_edit`` names a region that vanishes with the next edit.
    """

    def __init__(self) -> None:
        super().__init__()
        self.ignore_edits = False
        self.lose_on_edit: bytes | None = None
        self.set_collection("zones", [])

    def add_zone(self, outline: Outline, region_id: int, class_value: int = 0) -> bytes:
        """Give the robot a region, as if drawn in the Matic app."""
        assert self.floor is not None
        key = zone_key(self.floor.mission_id, region_id, class_value)
        self._zones([*(self.entries("zones") or []), (key, zone_value(outline))])
        return key

    def apply_command(self, channel: str, payload: bytes) -> None:
        class_value = {"nogo_command": 0, "no_clean_command": 3}.get(channel)
        if class_value is None:
            super().apply_command(channel, payload)
            return
        assert self.floor is not None
        mission = message(payload, 1)
        assert mission == fixed32_int(2, self.floor.mission_id)
        if self.ignore_edits:
            return
        mission_id = self.floor.mission_id
        zones = [
            (key, value)
            for key, value in self.entries("zones") or []
            if key != self.lose_on_edit
        ]
        removed = message(payload, 3)
        if removed is not None:
            keys = {
                zone_key(mission_id, region_id, class_value)
                for region_id in _read_varints(removed)
            }
            self._zones([zone for zone in zones if zone[0] not in keys])
            return
        circle = message(payload, 4, 2, 1)
        assert circle is not None
        x, y = (_float(message(circle, 1) or b"", number) for number in (1, 2))
        radius = _float(circle, 2)
        ring = tuple(
            (
                x + radius * math.cos(step * math.tau / 32),
                y + radius * math.sin(step * math.tau / 32),
            )
            for step in range(32)
        )
        taken = {key for key, _ in zones}
        region_id = next(
            number
            for number in range(len(zones) + 1)
            if zone_key(mission_id, number, class_value) not in taken
        )
        self._zones(
            [*zones, (zone_key(mission_id, region_id, class_value), zone_value(ring))]
        )

    def _zones(self, zones: list[tuple[bytes, bytes]]) -> None:
        self.set_collection("zones", zones)
