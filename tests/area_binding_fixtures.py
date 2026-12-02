"""Synthetic room plans and area bindings shared by the binding tests."""

from __future__ import annotations

from dataclasses import replace
from typing import Any
from unittest.mock import patch

import custom_components.matic_robot.area_binding_comparison as abcmp
import custom_components.matic_robot.area_binding_geometry as abg
from custom_components.matic_robot.area_binding import (
    binding_for_area,
)
from custom_components.matic_robot.area_binding_formats import (
    AREA_SCHEMA_VERSION,
    MAP_BINDING_VERSION,
)
from custom_components.matic_robot.client.models import FloorPlan, Room


def binding_kind(binding: dict) -> str:
    assert binding["version"] == MAP_BINDING_VERSION
    if "frame" not in binding:
        return "frameless"
    return "walls" if "segments_mm" in binding["local"] else "neighbourhood"


def make_room(
    room_id: str,
    name: str,
    boundary: tuple[tuple[float, float], ...],
) -> Room:
    return Room(room_id, name, f"protocol-{room_id}", room_id.encode(), boundary)


def example_floor_plan() -> FloorPlan:
    return FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (
            make_room(
                "kitchen",
                "Kitchen",
                ((-0.0, 0.0), (2.0, 0.0), (2.0, 1.5), (0.0, 1.5)),
            ),
            make_room(
                "study",
                "Study",
                ((2.0, 0.0), (3.0, 0.0), (3.0, 1.0), (2.0, 1.0)),
            ),
        ),
    )


def make_area(floor_plan: FloorPlan | None = None) -> dict[str, Any]:
    """An area whose binding has no room frames, so any map change needs review."""
    circles = [{"x": 0.5, "y": 0.5, "radius": 0.1}]
    with (
        patch.object(abcmp, "MAX_LOCAL_SEGMENT_MATCH_SEGMENTS", -1),
        patch.object(abg, "translation_room_anchors", return_value=[]),
    ):
        binding = binding_for_area(floor_plan or example_floor_plan(), circles)
    return {
        "schema_version": AREA_SCHEMA_VERSION,
        "circles": circles,
        "map_binding": binding,
    }


def make_scoped_area(
    floor_plan: FloorPlan | None = None,
    circles: list[dict[str, float]] | None = None,
) -> dict[str, object]:
    plan = floor_plan or example_floor_plan()
    saved_circles = circles or [{"x": 0.5, "y": 0.5, "radius": 0.1}]
    return {
        "schema_version": AREA_SCHEMA_VERSION,
        "circles": saved_circles,
        "map_binding": binding_for_area(plan, saved_circles),
    }


def refined_partition(
    floor_plan: FloorPlan, *, partition_changed: bool = True
) -> FloorPlan:
    """Add remote room geometry, optionally under a new partition identifier."""
    return replace(
        floor_plan,
        partition_protocol_id=(
            "refined-partition"
            if partition_changed
            else floor_plan.partition_protocol_id
        ),
        partition_id_wire=(
            b"refined-partition" if partition_changed else floor_plan.partition_id_wire
        ),
        rooms=(
            *floor_plan.rooms,
            make_room(
                "remote",
                "Remote",
                ((30.0, 30.0), (31.0, 30.0), (31.0, 31.0), (30.0, 31.0)),
            ),
        ),
    )
