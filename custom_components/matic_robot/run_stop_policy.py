"""Immutable room and area Smart Stop settings for a managed run."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from .plan_model import (
    bounded_stop_threshold,
    managed_stop_policy,
    normalize_plan_smart_stop,
)
from .plan_schema import RunTarget


@dataclass(frozen=True, slots=True)
class ManagedStopPolicy:
    """A run's immutable room thresholds and enabled custom areas.

    An omitted target has Smart Stop off. Runs saved by older releases used
    the same pair for every target and must keep that behavior after restart.
    """

    rooms: tuple[tuple[str, int], ...] = ()
    areas: frozenset[str] = frozenset()
    legacy: tuple[bool, int] | None = None

    @classmethod
    def from_plan(cls, plan: Mapping[str, Any]) -> ManagedStopPolicy:
        settings = normalize_plan_smart_stop(plan)
        rooms = settings.get("rooms")
        areas = settings.get("entries")
        return cls(
            tuple(
                sorted(
                    (room["room_id"], room["smart_stop_threshold"])
                    for room in (rooms if isinstance(rooms, list) else [])
                    if isinstance(room, Mapping)
                    and isinstance(room.get("room_id"), str)
                    and room["room_id"]
                    and room.get("smart_stop") is True
                )
            ),
            frozenset(
                entry["area_id"]
                for entry in (areas if isinstance(areas, list) else [])
                if isinstance(entry, Mapping)
                and isinstance(entry.get("area_id"), str)
                and entry["area_id"]
                and entry.get("kind") == "area"
                and entry.get("smart_stop") is True
            ),
        )

    @classmethod
    def for_admission(
        cls,
        plan: Mapping[str, Any],
        legacy_enabled: bool | None,
        legacy_threshold: int | None,
    ) -> ManagedStopPolicy:
        """Preserve explicit plan-wide settings supplied by older run callers."""
        if legacy_enabled is None and legacy_threshold is None:
            return cls.from_plan(plan)
        enabled, threshold = managed_stop_policy(plan)
        return cls(
            legacy=(
                enabled if legacy_enabled is None else legacy_enabled,
                threshold
                if legacy_threshold is None
                else bounded_stop_threshold(legacy_threshold),
            )
        )

    def for_target(self, target: RunTarget) -> tuple[bool, int | None]:
        """Areas do not expose a progress estimate."""
        if self.legacy is not None:
            enabled, threshold = self.legacy
            return enabled, threshold if target["kind"] == "room" else None
        if target["kind"] == "area":
            return target["id"] in self.areas, None
        for room_id, threshold in self.rooms:
            if room_id == target["id"]:
                return True, threshold
        return False, None

    def stored(self) -> dict[str, Any]:
        if self.legacy is not None:
            enabled, threshold = self.legacy
            return {
                "finish_current_room": enabled,
                "finish_current_room_threshold": threshold,
            }
        return {
            "smart_stop_entries": {
                "rooms": dict(self.rooms),
                "areas": sorted(self.areas),
            }
        }
