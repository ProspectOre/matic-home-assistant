"""Shared fixtures for test_restart.py tests."""

import hashlib

import pytest

from custom_components.matic_robot.client.commands import _wrapped_uuid
from custom_components.matic_robot.plan_model import AreaLeg
from tests.plans.fakes import save_run_checkpoint


async def _set_interrupted_mixed_dispatch(manager, entry, checkpoint):
    session_id = "33333333-3333-4333-8333-333333333333"
    identity = _wrapped_uuid(session_id)
    expected_hash = hashlib.sha256(session_id.encode("ascii")).hexdigest()
    checkpoint.update(
        {
            "phase": "dispatching",
            "mixed_initial_session_hash": expected_hash,
        }
    )
    checkpoint.pop("dispatched_at", None)
    checkpoint.pop("completion_deadline", None)
    await manager.recovery.async_set_recovery_checkpoint("serial", "run", checkpoint)
    entry.runtime_data.client.async_get_cleaning_session_identity.return_value = (
        identity
    )
    return identity, expected_hash


def _area_entry(area_id: str = "rug", name: str = "Rug") -> dict:
    return {
        "kind": "area",
        "area_id": area_id,
        "name": name,
        "cleaning_mode": "vacuum",
        "coverage_setting": "quick",
        "fingerprint": "f" * 64,
    }


async def _area_leg_checkpoint(manager, checkpoint, room, **changes):
    """Make the fixture's accepted leg a custom area after a verified room."""
    checkpoint.update(
        {
            "entries": [{"kind": "room", "room_id": room.room_id}, _area_entry()],
            "leg_index": 1,
            "completed_room_ids": [room.room_id],
            **changes,
        }
    )
    await save_run_checkpoint(manager, checkpoint)
    await manager.ledger.areas.async_mark_started(
        "serial",
        "plan",
        AreaLeg("rug", "Rug", "vacuum", "quick", "f" * 64),
        run_id="run",
    )


@pytest.fixture(name="fast_area_polls")
def fast_area_polls(monkeypatch):
    monkeypatch.setattr(
        "custom_components.matic_robot.managed_observation.ROOM_STATUS_REFRESH_SECONDS",
        0.001,
    )
