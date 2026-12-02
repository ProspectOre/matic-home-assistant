"""Validate persisted room and custom-area entries in saved plans."""

from collections.abc import Mapping, Sequence
from typing import Any

from .const import MAX_ROOM_SEQUENCE_SIZE
from .plan_model import (
    DuplicatePlanAreaError,
    PlanAreaLimitError,
    PlanAreaMissingError,
    plan_entries,
)


def normalized_plan_entries(
    robot: Mapping[str, Any],
    raw_entries: object,
    rooms: Sequence[Mapping[str, Any]],
) -> list[dict[str, Any]]:
    """Validate entry order, area references and per-entry stop settings."""
    entries = plan_entries(
        {"rooms": list(rooms), "entries": raw_entries},
        include_smart_stop=True,
    )
    for entry in entries:
        if entry["kind"] == "area":
            entry["smart_stop"] = entry.get("smart_stop") is True
    area_ids = [entry["area_id"] for entry in entries if entry["kind"] == "area"]
    if len(area_ids) > MAX_ROOM_SEQUENCE_SIZE:
        raise PlanAreaLimitError(
            f"A plan can include at most {MAX_ROOM_SEQUENCE_SIZE} custom areas"
        )
    if len(set(area_ids)) != len(area_ids):
        raise DuplicatePlanAreaError("a custom area appears more than once")
    if any(area_id not in robot["areas"] for area_id in area_ids):
        raise PlanAreaMissingError("plan custom area is missing")
    return entries
