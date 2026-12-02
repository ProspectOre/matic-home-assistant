"""A Stop uses the admitted policy for this target in this plan."""

from unittest.mock import patch

import pytest

from custom_components.matic_robot.plan_records import RecoveryCheckpoint
from custom_components.matic_robot.run_stop_policy import ManagedStopPolicy
from tests.plans.fakes import memory_manager


@pytest.mark.parametrize(
    ("kind", "enabled", "threshold", "progress", "expected"),
    [
        ("room", True, 80, 85, "after_room"),
        ("room", True, 80, 80, "after_room"),
        ("room", True, 80, 60, "immediate"),
        ("room", True, 0, 0, "after_room"),
        ("room", True, 100, None, "after_room"),
        ("room", False, 50, 100, "immediate"),
        ("area", True, None, None, "after_room"),
        ("area", False, None, None, "immediate"),
    ],
)
async def test_stop_uses_only_the_active_entry(
    hass, kind, enabled, threshold, progress, expected
):
    manager = memory_manager(hass)
    # An area and a room may share an ID. The other kind has the opposite switch.
    policy = ManagedStopPolicy.from_plan(
        {
            "rooms": [
                {
                    "room_id": "entry",
                    "smart_stop": enabled if kind == "room" else not enabled,
                    "smart_stop_threshold": threshold if kind == "room" else 50,
                }
            ],
            "entries": [
                {
                    "kind": "area",
                    "area_id": "entry",
                    "smart_stop": enabled if kind == "area" else not enabled,
                }
            ],
        }
    )
    robot = manager.repository.robot("serial")
    robot["active_plan"] = {
        "plan_id": "home",
        "run_id": "one",
        f"{kind}_id": "entry",
        kind: "Entry",
        **policy.stored(),
    }
    robot["last_run"] = {"plan_id": "home", "run_id": "one", "outcome": "running"}
    assert manager.history.run_summary("serial")["smart_stop_enabled"] is enabled
    with patch(
        "custom_components.matic_robot.run_control.plan_timing.room_timing",
        return_value={"estimated_percent": progress},
    ) as timing:
        async with manager.control.lock("serial"):
            decision = manager.control.request_stop("serial")
    assert decision.behavior == expected
    if kind == "room" and enabled:
        timing.assert_called_once()
    else:
        timing.assert_not_called()
    assert manager.control.finish_room_event("serial").is_set() is (
        expected == "after_room"
    )
    assert manager.control.cancellation_event("serial").is_set() is (
        expected == "immediate"
    )
    if expected == "after_room":
        assert decision.target == {"kind": kind, "id": "entry", "name": "Entry"}


def test_mixed_plan_policy_survives_checkpoint_round_trip_and_later_edits():
    rooms = [
        {"room_id": "entry", "smart_stop": True, "smart_stop_threshold": 80},
        {"room_id": "hall", "smart_stop": True, "smart_stop_threshold": 10},
    ]
    original = {
        "rooms": rooms,
        "entries": [{"kind": "area", "area_id": "rug", "smart_stop": True}],
    }
    frozen = ManagedStopPolicy.from_plan(original)
    checkpoint = RecoveryCheckpoint.parse(frozen.stored())
    rooms[0]["smart_stop"] = False
    rooms[1]["smart_stop_threshold"] = 100
    assert checkpoint.restored_stop_policy(original) == frozen
    entry = {"kind": "room", "id": "entry", "name": "Entry"}
    assert frozen.for_target(entry) == (True, 80)
    assert ManagedStopPolicy.from_plan(original).for_target(entry) == (False, None)
    assert frozen.for_target({"kind": "room", "id": "hall", "name": "Hall"}) == (
        True,
        10,
    )
    assert frozen.for_target({"kind": "area", "id": "rug", "name": "Rug"}) == (
        True,
        None,
    )


@pytest.mark.parametrize(
    "plan",
    [
        {"rooms": None, "entries": 42},
        {
            "rooms": [None, {"smart_stop": True}, {"room_id": [], "smart_stop": True}],
            "entries": [None, {"kind": "area", "smart_stop": True}],
        },
    ],
)
def test_malformed_saved_targets_cannot_defer_a_stop(plan):
    assert ManagedStopPolicy.from_plan(plan) == ManagedStopPolicy()
