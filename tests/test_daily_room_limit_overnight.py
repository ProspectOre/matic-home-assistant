"""Overnight plans count rooms on their individual completion days."""

from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from homeassistant.util import dt as dt_util

from custom_components.matic_robot.client.models import FloorPlan, Room
from custom_components.matic_robot.plan_model import CleaningRoom, room_cadence_identity
from tests.plans.fakes import memory_manager

ROOM_ID = "kitchen"
SERIAL = "serial"


async def test_overnight_run_credits_each_room_on_its_own_local_day(hass, monkeypatch):
    manager = memory_manager(hass)
    floor = FloorPlan(
        1,
        "partition",
        b"partition",
        (
            Room(ROOM_ID, "Kitchen", "p", b"k", ()),
            Room("office", "Office", "p", b"o", ()),
        ),
    )
    names = {ROOM_ID: "Kitchen", "office": "Office"}
    midnight = datetime(
        2026, 12, 14, tzinfo=ZoneInfo(hass.config.time_zone)
    ).astimezone(UTC)
    now = midnight - timedelta(minutes=10)
    monkeypatch.setattr(dt_util, "utcnow", lambda: now)
    identities = {key: room_cadence_identity(floor, key) for key in names}
    for key, identity in identities.items():
        await manager.cadence.async_set_daily_limit(
            SERIAL, key, room_identity=identity, limit=1, require_current=lambda: True
        )
    await manager.catalog.async_save_plan(
        SERIAL,
        "night",
        {
            "name": "Night",
            "rooms": [
                {
                    "room_id": key,
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                }
                for key in names
            ],
        },
    )

    def preview():
        return manager.planning.preview(SERIAL, names, "night", floor_plan=floor)

    snapshots = {
        row["room_id"]: {**row["cadence"], "identity": identities[row["room_id"]]}
        for row in preview()["rooms"]
    }
    await manager.ledger.async_begin_run(
        SERIAL, "night", "overnight", 2, trigger="user", service="run_selected_plan"
    )
    await manager.recovery.async_set_recovery_checkpoint(
        SERIAL, "overnight", {"completed_room_ids": [], "cadence_by_room": snapshots}
    )
    # Both results arrive after midnight. Only Office used today's allowance.
    now = midnight + timedelta(minutes=1)
    for key, finish in [
        (ROOM_ID, midnight - timedelta(seconds=1)),
        ("office", midnight),
    ]:
        assert await manager.ledger.async_mark_completed(
            SERIAL,
            "night",
            CleaningRoom(key, names[key], "vacuum", "standard"),
            run_id="overnight",
            completed_at=finish.isoformat(),
        )
    result = preview()
    assert [room["room_id"] for room in result["rooms"]] == [ROOM_ID]
    assert [room["room_id"] for room in result["daily_limit_held_rooms"]] == ["office"]
    now = midnight + timedelta(days=1)
    assert {room["room_id"] for room in preview()["rooms"]} == set(names)
