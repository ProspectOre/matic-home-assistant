"""Plan Entries tests."""

import pytest

from custom_components.matic_robot.plan_model import (
    AreaLeg,
    leg_groups,
    plan_legs,
    run_entries,
)
from custom_components.matic_robot.plan_records import RecoveryCheckpoint
from tests.plan_entry_support import _FINGERPRINT, _legs, _room_entry, _rooms, _run_area


def test_run_entries_keep_room_only_plans_on_their_legacy_checkpoint() -> None:
    assert run_entries(None) is None
    assert run_entries("corrupt") is None
    assert run_entries([_room_entry("room-kitchen"), "corrupt"]) is None

    preview_entries = [
        {"kind": "room", "room_id": "room-kitchen", "name": "Kitchen"},
        {
            "kind": "area",
            "area_id": "rug",
            "name": "Rug",
            "cleaning_mode": "vacuum",
            "coverage_setting": "quick",
            "binding_status": "current",
            "binding_fingerprint": _FINGERPRINT,
        },
    ]
    assert run_entries(preview_entries) == [
        {"kind": "room", "room_id": "room-kitchen"},
        {**_run_area("rug"), "name": "Rug"},
    ]


def test_plan_legs_split_rooms_at_every_area_in_entry_order() -> None:
    rooms = _rooms()
    # Without areas the legs are exactly the room groups.
    assert plan_legs(rooms, None) == leg_groups(rooms)

    entries = [
        _run_area("rug"),
        _room_entry("room-kitchen"),
        _room_entry("room-study"),
        _run_area("mat", "vacuum_and_mop", "heavy_duty"),
        _room_entry("room-hall"),
    ]
    legs = plan_legs(rooms, entries)
    assert legs == [
        AreaLeg("rug", "Rug", "vacuum", "quick", _FINGERPRINT),
        rooms[:2],
        AreaLeg("mat", "Mat", "vacuum_and_mop", "heavy_duty", _FINGERPRINT),
        rooms[2:],
    ]
    # One mission per room still splits the rooms between two areas.
    assert plan_legs(rooms, entries, single_room_missions=True)[1:3] == [
        rooms[:1],
        rooms[1:2],
    ]
    assert plan_legs([], [_run_area("rug"), _run_area("mat")]) == [
        AreaLeg("rug", "Rug", "vacuum", "quick", _FINGERPRINT),
        AreaLeg("mat", "Mat", "vacuum", "quick", _FINGERPRINT),
    ]


@pytest.mark.parametrize(
    ("room_count", "entries", "message"),
    [
        (0, "corrupt", "invalid"),
        (0, ["corrupt"], "invalid"),
        (0, [{"kind": "zone"}], "invalid"),
        # Room entries must name the run's rooms, in order, exactly once.
        (1, [_room_entry("room-study")], "do not match"),
        (1, [_room_entry("room-kitchen")] * 2, "do not match"),
        (2, [_room_entry("room-kitchen")], "do not match"),
        (
            0,
            [{key: value for key, value in _run_area("rug").items() if key != "name"}],
            "invalid",
        ),
        (0, [{**_run_area("rug"), "extra": "x"}], "invalid"),
        (0, [{**_run_area("rug"), "name": ""}], "invalid"),
        (0, [{**_run_area("rug"), "name": 1}], "invalid"),
        (0, [_run_area("rug", "steam")], "invalid"),
        (0, [_run_area("rug", "vacuum", "deep")], "invalid"),
        (0, [{**_run_area("rug"), "fingerprint": "f" * 63}], "invalid"),
    ],
)
def test_plan_legs_reject_entries_that_do_not_describe_the_run(
    room_count, entries, message
) -> None:
    with pytest.raises(ValueError, match=message):
        plan_legs(_rooms()[:room_count], entries)


def test_checkpoint_legs_rebuild_the_runs_legs() -> None:
    rooms = _rooms()
    room_only_checkpoint = {
        "rooms": [
            {
                "room_id": room.room_id,
                "name": room.name,
                "cleaning_mode": room.cleaning_mode,
                "coverage_setting": room.coverage_setting,
            }
            for room in rooms
        ],
    }
    assert _legs(room_only_checkpoint) == [rooms]
    assert _legs({**room_only_checkpoint, "single_room_missions": True}) == [
        [room] for room in rooms
    ]

    checkpoint = {
        "rooms": [
            {
                "room_id": room.room_id,
                "name": room.name,
                "cleaning_mode": room.cleaning_mode,
                "coverage_setting": room.coverage_setting,
            }
            for room in rooms
        ],
        "entries": [
            _room_entry("room-kitchen"),
            _run_area("rug"),
            _room_entry("room-study"),
            _room_entry("room-hall"),
        ],
    }
    assert _legs(checkpoint) == [
        rooms[:1],
        AreaLeg("rug", "Rug", "vacuum", "quick", _FINGERPRINT),
        rooms[1:],
    ]
    smart_stop = {**checkpoint, "single_room_missions": True}
    assert _legs(smart_stop) == [[room] for room in rooms[:1]] + [
        AreaLeg("rug", "Rug", "vacuum", "quick", _FINGERPRINT),
        *[[room] for room in rooms[1:]],
    ]


def test_single_room_mission_grouping_is_opt_in_and_keeps_area_boundaries() -> None:
    rooms = _rooms()
    assert leg_groups(rooms, single_room_missions=True) == [[room] for room in rooms]


@pytest.mark.parametrize(
    ("entries", "leg_index", "dispatching"),
    [
        (None, 0, True),
        (None, 1, False),
        ([_room_entry("room-kitchen"), _run_area("rug")], 0, True),
        ([_room_entry("room-kitchen"), _run_area("rug")], 1, False),
        ([_room_entry("room-kitchen"), _run_area("rug")], 2, False),
        ([_room_entry("room-kitchen"), _run_area("rug")], -1, False),
        ([_room_entry("room-kitchen"), _run_area("rug")], True, False),
        ([_run_area("rug")], 0, False),
        ("corrupt", 0, False),
    ],
)
def test_only_a_room_leg_is_a_mixed_dispatch(entries, leg_index, dispatching) -> None:
    checkpoint = {
        "rooms": [
            {
                "room_id": "room-kitchen",
                "name": "Kitchen",
                "cleaning_mode": "vacuum",
                "coverage_setting": "standard",
            }
        ],
        "mixed_settings": True,
        "leg_index": leg_index,
    }
    if entries is not None:
        checkpoint["entries"] = entries
    assert RecoveryCheckpoint.parse(checkpoint).dispatching_room_leg() is dispatching
