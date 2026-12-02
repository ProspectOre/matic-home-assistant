"""Manual room sequencing keeps daily limits across legacy room inputs."""

from types import SimpleNamespace

from homeassistant.util import dt as dt_util

from custom_components.matic_robot.service_option_sequence import (
    option_sequence_request,
    resolve_option_sequence,
)
from tests import test_daily_room_limit as limit_tests


async def test_manual_sequence_omits_held_room_and_binds_preview_token(hass):
    manager = limit_tests.memory_manager(hass)
    floor = limit_tests._floor()
    identity = limit_tests.room_cadence_identity(floor, limit_tests.ROOM_ID)
    requested = [
        {"room": "Kitchen", "cleaning_mode": "vacuum", "coverage_setting": "standard"}
    ]
    entry = SimpleNamespace(
        entry_id="entry",
        runtime_data=SimpleNamespace(
            cleaning_mode="vacuum_and_mop", coverage_setting="standard"
        ),
    )
    sequence = option_sequence_request(
        {"rooms": requested, "return_to_base": True}, entry
    )

    def preview():
        return resolve_option_sequence(
            manager,
            limit_tests.SERIAL,
            entry,
            floor,
            {limit_tests.ROOM_ID: "Kitchen"},
            sequence,
            plan_id="__matic_manual_room_sequence_daily_limit__",
            user_id=None,
        )["preview"]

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
