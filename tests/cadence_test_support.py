"""Shared fixtures for test_cadence_manager.py tests."""

from __future__ import annotations

import pytest

from custom_components.matic_robot.client.models import FloorPlan, Room


def _floor(*, mission_id: int = 7, name: str = "Kitchen") -> FloorPlan:
    return FloorPlan(
        mission_id,
        "partition-proto",
        b"partition-wire",
        (Room("room-a", name, "room-proto", b"room-wire", ()),),
    )


_CADENCE_COMPLETION_CASES = [
    pytest.param(
        (
            {"mop_every_n": 2},
            {"mop": 1, "coverage": 0},
            {"mop": 0, "coverage": 0},
        ),
        id="mop-only",
    ),
    pytest.param(
        (
            {"coverage_every_n": 2, "periodic_coverage_setting": "quick"},
            {"mop": 0, "coverage": 1},
            {"mop": 0, "coverage": 1},
        ),
        id="coverage-only",
    ),
    pytest.param(
        (
            {
                "mop_every_n": 2,
                "coverage_every_n": 2,
                "periodic_coverage_setting": "quick",
            },
            {"mop": 1, "coverage": 1},
            {"mop": 0, "coverage": 1},
        ),
        id="combined-due-coverage-stays-due",
    ),
]
