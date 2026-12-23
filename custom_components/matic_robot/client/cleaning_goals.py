"""Read and change the rooms of a cleaning schedule and how they are cleaned.

They count as read only when encoding them again gives the stored bytes, so a
change can't drop anything this version doesn't know. The one difference allowed
is a setting the robot itself stores as another number.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from functools import partial
from itertools import product
from uuid import UUID

from google.protobuf.message import DecodeError

from .commands import CleaningMode, CoverageSetting, encode_coverage_goals
from .telemetry_fields import telemetry_bytes
from .wire import WireField, decode_fields, first_bytes, first_varint, uuid_string
from .wire_encoding import wire_field

_MAX_BYTES = 64 * 1024
_MAX_GOALS = 1024
# Mopping has no coverage, so the first one listed stands for it.
_SETTINGS = (CoverageSetting.STANDARD, *CoverageSetting)
# The robot can store Heavy duty vacuuming (sent as 0) and, with double-pass
# mopping on, Standard mopping (sent as 1) as setting 3. That is never sent.
_STORED_SETTING = b"\x08\x03"
_SENT_SETTINGS = {0: b"\x08\x00", 1: b"\x08\x01"}


@dataclass(frozen=True, slots=True)
class CleaningGoals:
    """The rooms of one floor plan, all cleaned the same way."""

    partition_id: str
    region_ids: tuple[str, ...]
    cleaning_mode: CleaningMode
    coverage_setting: CoverageSetting
    ordered: bool
    # The goals of each room, as sent. A robot may number them again.
    stored: Mapping[str, bytes] = field(compare=False, repr=False)

    def changed(
        self,
        region_ids: Sequence[str],
        cleaning_mode: CleaningMode,
        coverage_setting: CoverageSetting,
    ) -> bytes:
        """Encode other rooms or settings; a room that stays as it was keeps its goals.

        Rooms keep their order and new ones follow.
        """
        same = cleaning_mode is self.cleaning_mode and (
            coverage_setting is self.coverage_setting
            or cleaning_mode is CleaningMode.MOP
        )
        kept = [region for region in self.region_ids if region in region_ids]
        added = [region for region in region_ids if region not in self.region_ids]
        return b"".join(
            self.stored[region]
            if same and region in self.stored
            else encode_coverage_goals(
                partition_id=self.partition_id,
                rooms=[(region, coverage_setting, cleaning_mode)],
                ordered=self.ordered,
            )
            for region in (*kept, *added)
        )


def decode_cleaning_goals(event: bytes) -> CleaningGoals | None:
    """Read an event's rooms and settings, or None unless all of it is known."""
    goal_ids: list[UUID] = []
    partitions: set[str] = set()
    stored: dict[str, bytes] = {}
    sent = b""
    try:
        goals = telemetry_bytes(event, 7, max_bytes=_MAX_BYTES, max_fields=_MAX_GOALS)
        fields = decode_fields(goals, max_fields=_MAX_GOALS)
        for item in fields:
            if not isinstance(item.value, bytes):
                return None
            goal = _as_sent(item.value)
            target = first_bytes(goal, 7)
            goal_ids.append(UUID(uuid_string(_nested(goal, 6, 1, 2))))
            partitions.add(uuid_string(_nested(target, 1, 1)))
            region = uuid_string(_nested(target, 3, 3, 2))
            as_sent = wire_field(WireField(item.number, item.wire_type, goal))
            sent += as_sent
            stored[region] = stored.get(region, b"") + as_sent
    except DecodeError:
        return None
    if len(partitions) != 1:
        return None
    (partition,) = partitions
    ordered = fields[0].number == 1
    for mode, setting in product(CleaningMode, _SETTINGS):
        if sent == encode_coverage_goals(
            partition_id=partition,
            rooms=[(region, setting, mode) for region in stored],
            ordered=ordered,
            command_id_factory=partial(next, iter(goal_ids), UUID(int=0)),
        ):
            return CleaningGoals(
                partition, tuple(stored), mode, setting, ordered, stored
            )
    return None


def _as_sent(goal: bytes) -> bytes:
    """Return a goal with the setting it was sent with; both take two bytes."""
    spec = _nested(goal, 6, 3)
    sent = _SENT_SETTINGS.get(first_varint(spec, 4))
    if sent is None or not spec.startswith(_STORED_SETTING):
        return goal
    return goal.replace(spec, sent + spec[len(sent) :], 1)


def _nested(message: bytes, *path: int) -> bytes:
    for number in path:
        message = first_bytes(message, number)
    return message
