"""Canonical native room history is scoped to a floor partition and room UUID."""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from hashlib import sha256

from homeassistant.util import dt as dt_util

from custom_components.matic_robot import daily_room_limit, plan_model
from custom_components.matic_robot.client.models import (
    CleaningModeResult,
    CleaningSession,
    CleaningSessionRecord,
    FloorPlan,
    MappedFloor,
    Room,
)
from custom_components.matic_robot.native_history import (
    import_daily_native_uncertainty,
)
from custom_components.matic_robot.room_statistics import (
    native_room_statistics_by_session,
)


def _floor(mission: int, partition: str, *rooms: Room) -> FloorPlan:
    return FloorPlan(
        mission,
        partition,
        partition.encode(),
        tuple(rooms),
        mapped_floors=(MappedFloor(1, "Other", "other"),),
    )


def _record(
    ended_at: str,
    mission: int | None,
    partition: str | None,
    room_id: str | None,
    room: str = "Living",
) -> CleaningSessionRecord:
    return CleaningSessionRecord(
        key=f"{ended_at}:{mission}:{partition}".encode(),
        session=CleaningSession(
            started_at=None,
            ended_at=ended_at,
            duration_seconds=None,
            rooms=(room,),
            room_durations=(),
            completed=None,
            mission_id=mission,
            partition_id=partition,
            mode_results=(
                CleaningModeResult(room, "vacuum", "completed", 90, room_id),
            ),
        ),
    )


def _collect(
    floor: FloorPlan, record: CleaningSessionRecord, *, minimum_timestamp=None
):
    return native_room_statistics_by_session(
        [record],
        floor.rooms,
        now=dt_util.utcnow(),
        future_tolerance_seconds=30,
        multiple_floors_known=True,
        minimum_timestamp=minimum_timestamp,
        floor_plan=floor,
    )


def test_canonical_identity_uses_room_id_across_multiple_floors_and_rename():
    floor = _floor(7, "partition-new", Room("room-1", "Renamed", "room-1", b"", ()))
    ended = (dt_util.utcnow() - timedelta(days=1)).isoformat()
    record = _record(ended, 7, "partition-new", "room-1", "Old Name")

    stats = _collect(floor, record)

    assert stats["room-1"][0].room_name == "Renamed"
    assert stats["room-1"][0].partition_hash == sha256(b"partition-new").hexdigest()


def test_canonical_unknown_room_or_mismatched_floor_never_falls_back_to_name():
    floor = _floor(7, "partition-new", Room("room-1", "Living", "room-1", b"", ()))
    ended = dt_util.utcnow().isoformat()

    assert not _collect(floor, _record(ended, 7, "partition-new", "unknown"))
    assert not _collect(floor, _record(ended, 8, "partition-new", "room-1"))
    assert not _collect(floor, _record(ended, 7, "partition-old", "room-1"))


def test_floor_change_cutoff_only_filters_legacy_records():
    floor = _floor(7, "partition-new", Room("room-1", "Living", "room-1", b"", ()))
    ended = (dt_util.utcnow() - timedelta(days=3)).isoformat()
    cutoff = dt_util.utcnow().timestamp()

    assert _collect(
        floor, _record(ended, 7, "partition-new", "room-1"), minimum_timestamp=cutoff
    )
    assert not _collect(
        floor, _record(ended, None, None, None), minimum_timestamp=cutoff
    )


def test_canonical_daily_hold_uses_floor_and_room_uuid_not_duplicate_name():
    floor_a = _floor(7, "partition-a", Room("room-a", "Kitchen", "uuid-a", b"a", ()))
    floor_b = _floor(8, "partition-b", Room("room-b", "Kitchen", "uuid-b", b"b", ()))
    active_b = replace(
        floor_b,
        mapped_floors=(
            MappedFloor(7, "Main", "partition-a"),
            MappedFloor(8, "Upper", "partition-b"),
        ),
        history_floor_plans=(floor_a, floor_b),
    )
    ended = dt_util.utcnow().isoformat()
    floor_a_record = _record(ended, 7, "partition-a", "uuid-a", "Kitchen")
    robot: dict = {}

    assert not import_daily_native_uncertainty(robot, active_b, [floor_a_record])
    assert robot.get("daily_room_completions", {}) == {}

    assert import_daily_native_uncertainty(robot, floor_a, [floor_a_record])
    assert "room-a" in robot["daily_room_completions"]
    assert "room-b" not in robot["daily_room_completions"]


def test_daily_limit_follows_a_rename_but_not_a_reused_room_id():
    room = Room("kitchen", "Kitchen", "p", b"k", ())
    floor = _floor(2, "partition", room)
    renamed = replace(floor, rooms=(replace(room, name="Pantry"),))
    remapped = replace(renamed, mission_id=3)
    identity = plan_model.room_cadence_identity(floor, room.id)
    robot = {"daily_room_limits": {room.id: {"identity": identity, "limit": 6}}}
    now = datetime(2026, 12, 13, 18, tzinfo=UTC)
    daily_room_limit.record_completion(
        robot, room.id, identity, now.isoformat(), now=now
    )

    def state(current: FloorPlan):
        return daily_room_limit.daily_state(
            robot,
            room.id,
            plan_model.room_cadence_identity(current, room.id),
            now=now,
            timezone=UTC,
        )

    assert plan_model.plan_floor_token(renamed) == plan_model.plan_floor_token(floor)
    assert state(renamed)["completed_today"] == 1
    assert plan_model.plan_floor_token(remapped) != plan_model.plan_floor_token(floor)
    held = state(remapped)
    assert held["reason"] == "room_identity_unconfirmed"
    assert held["reached"] and held["completed_today"] == 0
