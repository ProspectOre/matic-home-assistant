"""Photo tour: room visits, photo links and the photo view."""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from homeassistant.exceptions import HomeAssistantError

from custom_components.matic_robot import photo_tours
from custom_components.matic_robot.client.exceptions import CannotConnectError
from custom_components.matic_robot.photo_tours import TourStop
from tests import photo_tour_fakes
from tests.photo_tour_fakes import (
    CLEANING,
    DOCKED,
    MOVING,
    _commands,
    _entry,
    _hass,
    _parked_in,
    _photo,
    _Photos,
    _run_rooms,
    _state,
)

clock = photo_tour_fakes.clock
robot_commands = photo_tour_fakes.robot_commands


async def test_tour_stops_if_native_schedule_overlaps() -> None:
    from custom_components.matic_robot.client.models import CleaningSchedule

    hass = _hass()
    entry = _entry([DOCKED], _Photos())
    now = datetime(2026, 10, 31, 12, 0, tzinfo=UTC)
    entry.runtime_data.session.telemetry.value.schedules = (
        CleaningSchedule(
            name="Scheduled run",
            weekdays=("saturday",),
            minute_of_day=12 * 60,
            timezone="UTC",
            ordered=False,
            enabled=True,
            room_ids=("kitchen",),
        ),
    )
    with patch.object(photo_tours.dt_util, "now", return_value=now):
        with pytest.raises(HomeAssistantError) as raised:
            await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen"])

    assert raised.value.translation_key == "photo_tour_schedule_conflict"
    assert _commands(hass) == []


async def test_tour_stops_after_battery_drops_below_floor_between_rooms() -> None:
    hass = _hass()
    entry = _entry(
        [
            DOCKED,
            MOVING,
            _parked_in("Kitchen"),
            _parked_in("Kitchen"),
            _parked_in("Kitchen"),
            _state(photo_tours.PARKED_STATE_CODE, area="Kitchen", battery=19),
            _parked_in("Kitchen"),
        ],
        _Photos(None, _photo(1)),
    )

    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(
            hass,
            entry,
            "vacuum.matic",
            ["Kitchen", "Dining"],
        )

    assert raised.value.translation_key == "photo_tour_low_battery"
    assert [command for _, command, _ in _commands(hass)] == [
        "go_to_room",
        "emote",
        "",
    ]
    assert _commands(hass)[-1][0] == "return_to_base"


async def test_a_clean_started_during_the_tour_keeps_the_robot() -> None:
    hass = _hass()
    # Kitchen is photographed, then a clean takes the robot away from it.
    entry = _entry(
        [DOCKED, _parked_in("Kitchen"), _parked_in("Kitchen"), CLEANING, CLEANING],
        _Photos(None, _photo(1)),
    )

    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen", "Den"])

    assert raised.value.translation_key == "photo_tour_robot_busy"
    assert [command for _, command, _ in _commands(hass)] == ["go_to_room", "emote"]
    hass.bus.async_fire.assert_not_called()


async def test_tour_stops_when_it_cannot_read_photos_before_the_snap() -> None:
    hass = _hass()
    store = _Photos(CannotConnectError("offline"))
    entry = _entry([DOCKED, _parked_in("Kitchen"), _parked_in("Kitchen")], store)

    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen"])

    assert raised.value.translation_key == "photo_tour_unreachable"
    assert [service for service, _, _ in _commands(hass)] == [
        "robot",
        "return_to_base",
    ]


async def test_a_robot_moved_by_someone_else_ends_the_tour() -> None:
    hass = _hass()
    # After the kitchen photo, another Go to room takes the robot away.
    entry = _entry(
        [DOCKED, _parked_in("Kitchen"), _parked_in("Kitchen"), MOVING, MOVING],
        _Photos(None, _photo(1)),
    )

    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen", "Den"])

    assert raised.value.translation_key == "photo_tour_robot_busy"
    assert [command for _, command, _ in _commands(hass)] == ["go_to_room", "emote"]


async def test_a_paused_clean_near_a_room_ends_the_tour() -> None:
    hass = _hass()
    paused = SimpleNamespace(
        state_codes=(109, 200, 119),
        cleaning=True,
        paused=True,
        returning=False,
        current_area=None,
    )
    entry = _entry(
        [DOCKED, _parked_in("Kitchen"), _parked_in("Kitchen"), paused, paused],
        _Photos(None, _photo(1)),
    )

    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen", "Den"])

    # The paused clean isn't docked either.
    assert raised.value.translation_key == "photo_tour_robot_busy"
    assert [command for _, command, _ in _commands(hass)] == ["go_to_room", "emote"]


async def test_a_robot_moved_before_the_snap_is_not_photographed() -> None:
    hass = _hass()
    # Another Go to room starts while the tour reads the photos.
    entry = _entry(
        [DOCKED, _parked_in("Kitchen"), MOVING, MOVING], _Photos(None, _photo(1))
    )

    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen"])

    assert raised.value.translation_key == "photo_tour_robot_busy"
    assert [command for _, command, _ in _commands(hass)] == ["go_to_room"]


@pytest.mark.parametrize(
    ("after_refresh", "expected"),
    [
        (MOVING, "photo_tour_robot_busy"),
        (_parked_in("Den"), "photo_tour_robot_busy"),
        (
            _state(photo_tours.PARKED_STATE_CODE, area="Kitchen", battery=None),
            "photo_tour_battery_unknown",
        ),
        (
            _state(photo_tours.PARKED_STATE_CODE, area="Kitchen", battery=19),
            "photo_tour_low_battery",
        ),
    ],
)
async def test_tour_rechecks_robot_after_schedule_refresh(
    after_refresh, expected
) -> None:
    hass = _hass()
    entry = _entry([], _Photos(None))
    current = [DOCKED]
    entry.runtime_data.client.async_get_state.side_effect = lambda: current[0]
    arrived = _parked_in("Kitchen")

    async def arrive(*_args, **_kwargs):
        current[0] = arrived
        return arrived

    async def refresh_schedule(_entry):
        current[0] = after_refresh

    with (
        patch.object(photo_tours, "_async_wait_for", arrive),
        patch.object(photo_tours, "_async_check_schedule", refresh_schedule),
        pytest.raises(HomeAssistantError) as raised,
    ):
        await photo_tours._async_photograph(
            hass,
            entry,
            "vacuum.matic",
            photo_tours._Shot(TourStop(room="Kitchen"), "Kitchen"),
            [],
            "album",
        )

    assert raised.value.translation_key == expected
    assert [command for _, command, _ in _commands(hass)] == ["go_to_room"]


async def test_a_robot_moved_while_the_photo_was_saved_is_not_mislabeled() -> None:
    hass = _hass()
    entry = _entry(
        [
            DOCKED,
            _parked_in("Kitchen"),
            _parked_in("Kitchen"),
            _parked_in("Den"),
            _parked_in("Den"),
        ],
        _Photos(None, _photo(1)),
    )

    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen"])

    assert raised.value.translation_key == "photo_tour_robot_busy"
    assert [command for _, command, _ in _commands(hass)] == ["go_to_room", "emote"]
    hass.bus.async_fire.assert_not_called()


async def test_a_robot_sent_to_another_room_is_left_there() -> None:
    hass = _hass()
    kitchen = _state(photo_tours.PARKED_STATE_CODE, area="Kitchen")
    den = _state(photo_tours.PARKED_STATE_CODE, area="Den")
    # During the kitchen photo someone sends the robot to the den, and it
    # arrives there before the tour looks again.
    entry = _entry([DOCKED, kitchen, kitchen, den, den], _Photos(None, _photo(1)))

    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen", "Hall"])

    assert raised.value.translation_key == "photo_tour_robot_busy"
    assert [command for _, command, _ in _commands(hass)] == ["go_to_room", "emote"]


async def test_tour_leaves_a_robot_it_cannot_read_at_the_end() -> None:
    hass = _hass()
    entry = _entry(
        [
            DOCKED,
            _parked_in("Kitchen"),
            _parked_in("Kitchen"),
            _parked_in("Kitchen"),
            CannotConnectError("offline"),
        ],
        _Photos(None, _photo(1)),
    )

    result = await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen"])

    assert [photo["photo_id"] for photo in result] == ["photo-1"]
    assert [command for _, command, _ in _commands(hass)] == ["go_to_room", "emote"]
