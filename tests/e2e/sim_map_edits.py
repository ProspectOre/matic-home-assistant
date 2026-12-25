"""A simulated robot whose zones can be added and removed."""

from __future__ import annotations

import struct

from .hermes_sim import SimulatedRobot
from .sim_drawn_region import Region, drawn_regions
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


def _ring(points: Outline) -> bytes:
    return b"".join(
        bytes_field(1, fixed32_float(1, x) + fixed32_float(2, y)) for x, y in points
    )


def zone_value(outline: Outline, holes: tuple[Outline, ...] = ()) -> bytes:
    rings = (bytes_field(3, _ring(hole)) for hole in holes)
    return bytes_field(1, bytes_field(2, _ring(outline)) + b"".join(rings))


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


def _drawn_circles(drawn: bytes | None) -> list[tuple[float, float, float]]:
    """Read every circle of a drawn area, which has nothing but circles."""
    assert drawn
    circles = []
    for number, _, circle in read_fields(drawn):
        assert number == 1
        assert isinstance(circle, bytes)
        centre = message(circle, 1) or b""
        circles.append((_float(centre, 1), _float(centre, 2), _float(circle, 2)))
    return circles


class EditableRobot(SimulatedRobot):
    """Applies zone edits to its ``zones``; the channel decides the kind.

    ``ignore_edits`` takes the command and changes nothing.
    ``lose_on_edit`` names a region that vanishes with the next edit.
    ``draws_wider`` is how much further than drawn a new region reaches.
    """

    def __init__(self) -> None:
        super().__init__()
        self.ignore_edits = False
        self.lose_on_edit: bytes | None = None
        self.draws_wider = 0.0
        self.floor_zones_made = 0
        self.set_collection("zones", [])
        self.set_collection("semantics_override", [])

    def add_zone(self, outline: Outline, region_id: int, class_value: int = 0) -> bytes:
        """Give the robot a region, as if drawn in the Matic app."""
        assert self.floor is not None
        key = zone_key(self.floor.mission_id, region_id, class_value)
        self._zones([*(self.entries("zones") or []), (key, zone_value(outline))])
        return key

    def add_floor_zone(
        self,
        outline: Outline,
        uuid: bytes,
        floor_type: int,
        holes: tuple[Outline, ...] = (),
    ) -> bytes:
        """Give the robot a carpet or hard-floor zone, as if from the Matic app."""
        assert self.floor is not None
        mission = bytes_field(1, fixed32_int(2, self.floor.mission_id))
        key = mission + bytes_field(2, bytes_field(2, uuid))
        value = zone_value(outline, holes) + varint_field(2, floor_type)
        entries = self.entries("semantics_override") or []
        self.set_collection("semantics_override", [*entries, (key, value)])
        return key

    def _edit_floor(self, payload: bytes) -> None:
        assert self.floor is not None
        mission = bytes_field(1, fixed32_int(2, self.floor.mission_id))
        assert payload.startswith(mission)
        removed = message(payload, 3)
        if removed is not None:
            key = mission + bytes_field(2, removed)
            entries = self.entries("semantics_override") or []
            self.set_collection(
                "semantics_override", [entry for entry in entries if entry[0] != key]
            )
            return
        drawn = self._drawn(message(payload, 2, 3, 2))
        ((_, _, floor_type),) = (
            field for field in read_fields(message(payload, 2) or b"") if field[0] == 2
        )
        assert isinstance(floor_type, int)
        for outline, holes in drawn:
            self.floor_zones_made += 1
            uuid = b"".join(
                bytes([number << 3 | 1]) + word.to_bytes(8, "little")
                for number, word in ((1, 0xA0), (2, self.floor_zones_made))
            )
            self.add_floor_zone(outline, uuid, floor_type, holes)

    def _drawn(self, area: bytes | None) -> list[Region]:
        return drawn_regions(
            (x, y, radius + self.draws_wider) for x, y, radius in _drawn_circles(area)
        )

    def apply_command(self, channel: str, payload: bytes) -> None:
        if channel == "semantics_override":
            if not self.ignore_edits:
                self._edit_floor(payload)
            return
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
        for outline, holes in self._drawn(message(payload, 4, 2)):
            taken = {key for key, _ in zones}
            key = next(
                key
                for number in range(len(zones) + 1)
                if (key := zone_key(mission_id, number, class_value)) not in taken
            )
            zones.append((key, zone_value(outline, holes)))
        self._zones(zones)

    def _zones(self, zones: list[tuple[bytes, bytes]]) -> None:
        self.set_collection("zones", zones)
