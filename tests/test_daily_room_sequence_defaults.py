"""Manual room sequencing applies robot cleaning defaults."""

from homeassistant.util import dt as dt_util

from custom_components.matic_robot.room_sequence import resolve_room_sequence
from tests import test_daily_room_limit as limit_tests


async def test_manual_sequence_omits_held_room_and_binds_preview_token(hass):
    manager = limit_tests.memory_manager(hass)
    floor = limit_tests._floor()
    identity = limit_tests.room_cadence_identity(floor, limit_tests.ROOM_ID)
    requested = [
        {"room": "Kitchen", "cleaning_mode": "vacuum", "coverage_setting": "standard"}
    ]

    def preview():
        return resolve_room_sequence(
            manager,
            limit_tests.SERIAL,
            floor,
            {limit_tests.ROOM_ID: "Kitchen"},
            requested,
            entry_id="entry",
            return_to_base=True,
            use_room_schedule=False,
            override_room_schedule=False,
            default_cleaning_mode="vacuum_and_mop",
            default_coverage_setting="standard",
        )

    before = preview()
    await manager.cadence.async_set_daily_limit(
        limit_tests.SERIAL,
        limit_tests.ROOM_ID,
        room_identity=identity,
        limit=1,
        require_current=lambda: True,
    )
    now = dt_util.utcnow()
    limit_tests.daily_room_limit.record_completion(
        manager.repository.robot(limit_tests.SERIAL),
        limit_tests.ROOM_ID,
        identity,
        now.isoformat(),
        now=now,
    )
    after = preview()
    assert after["rooms"] == []
    assert after["daily_limit_held_rooms"][0]["room_id"] == limit_tests.ROOM_ID
    assert before["preview_token"] != after["preview_token"]
