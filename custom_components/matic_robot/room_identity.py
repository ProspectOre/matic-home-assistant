"""Stable native room and floor identity shared by cadence, history and dispatch."""

import hashlib
import struct
from collections import Counter
from collections.abc import Collection, Mapping

from .client import FloorPlan


def room_cadence_identity(floor_plan: FloorPlan, room_id: str) -> str:
    """Bind cadence to robot-owned floor and room IDs, excluding room labels.

    Mission, partition, and native room identity prevent a reused room ID on
    another mapped floor from inheriting progress. Geometry and names remain
    free to change without affecting the schedule identity.
    """
    room = next(
        (candidate for candidate in floor_plan.rooms if candidate.id == room_id), None
    )
    if room is None:
        raise ValueError("room is not present on the current map")
    digest = hashlib.sha256(b"matic-room-cadence-identity-v1\0")
    digest.update(struct.pack(">q", floor_plan.mission_id))
    for value in (
        floor_plan.partition_id_wire,
        floor_plan.partition_protocol_id.encode(),
        room.id_wire,
        room.protocol_id.encode(),
        room.id.encode(),
    ):
        digest.update(struct.pack(">I", len(value)))
        digest.update(value)
    return digest.hexdigest()


def native_statistics_have_ambiguous_floor(floor_plan: FloorPlan) -> bool:
    """Whether room-name-only history could belong to another known floor."""
    known_floor_ids = {floor.mission_id for floor in floor_plan.mapped_floors}
    return len(known_floor_ids | {floor_plan.mission_id}) > 1


def recreated_rooms(
    removed: Mapping[str, str | None],
    room_map: Mapping[str, str],
    taken: Collection[str],
) -> dict[str, str]:
    """Match removed rooms to the rooms that took their names, old ID to new.

    A map edit in the Matic app can re-create a room under a new ID. A match
    needs one removed room and one room on the map to share the name, and a
    new ID that is not already ``taken``.
    """
    claims = Counter(name.casefold() for name in removed.values() if name)
    by_name: dict[str, list[str]] = {}
    for room_id, name in room_map.items():
        by_name.setdefault(name.casefold(), []).append(room_id)
    matches: dict[str, str] = {}
    for room_id, removed_name in removed.items():
        key = removed_name.casefold() if removed_name else ""
        found = by_name.get(key, []) if claims[key] == 1 else []
        if len(found) == 1 and found[0] not in taken:
            matches[room_id] = found[0]
    return matches
