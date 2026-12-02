"""Photo tour: room visits, photo links and the photo view."""

from __future__ import annotations

from unittest.mock import AsyncMock, Mock

import pytest
from homeassistant.exceptions import HomeAssistantError

from custom_components.matic_robot import photo_tours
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


async def test_a_return_to_the_dock_ends_the_tour() -> None:
    hass = _hass()
    returning = _state(104)
    entry = _entry(
        [DOCKED, _parked_in("Kitchen"), _parked_in("Kitchen"), returning, returning],
        _Photos(None, _photo(1)),
    )

    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen", "Den"])

    assert raised.value.translation_key == "photo_tour_robot_busy"
    assert [command for _, command, _ in _commands(hass)] == ["go_to_room", "emote"]


async def test_tour_refuses_an_unknown_battery_level() -> None:
    hass = _hass()
    entry = _entry(
        [_state(photo_tours.PARKED_STATE_CODE, area="Den", battery=None)],
        _Photos(None, _photo(1)),
        battery=None,
    )
    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(hass, entry, "vacuum.matic", ["Den"])
    assert raised.value.translation_key == "photo_tour_battery_unknown"


async def test_tour_refuses_when_fresh_state_is_busy() -> None:
    hass = _hass()
    entry = _entry([CLEANING], _Photos())

    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen"])

    assert raised.value.translation_key == "photo_tour_robot_busy"
    assert _commands(hass) == []


async def test_only_one_tour_runs_per_robot() -> None:
    hass = _hass()
    entry = _entry([], _Photos())
    entry.runtime_data.photo_tours._task = Mock()
    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(hass, entry, "vacuum.matic", ["Den"])

    assert raised.value.translation_key == "photo_tour_running"
    assert _commands(hass) == []


@pytest.mark.parametrize(
    ("patches", "options", "expected"),
    [
        (
            ("_assert_photos_allowed", "_resolve_rooms"),
            {},
            "photo_tour_rooms_unavailable",
        ),
        (
            ("_assert_photos_allowed", "_resolve_rooms", "_current_room_ids"),
            {},
            "photo_tour_rooms_unavailable",
        ),
        (
            ("_assert_photos_allowed", "_resolve_rooms"),
            {"photo_no_photo_rooms": ["kitchen"]},
            "photo_tour_room_blocked",
        ),
    ],
)
async def test_tour_rejects_inconsistent_room_resolution(
    monkeypatch, patches, options, expected
) -> None:
    hass = _hass()
    entry = _entry([], _Photos())
    entry.options.update(options)
    monkeypatch.setattr(photo_tours, "_assert_photos_allowed", lambda *_: None)
    if expected == "photo_tour_rooms_unavailable" and len(patches) == 3:
        monkeypatch.setattr(photo_tours, "_resolve_rooms", lambda *_: set())
        monkeypatch.setattr(photo_tours, "_current_room_ids", lambda *_: None)
    elif expected == "photo_tour_rooms_unavailable":
        monkeypatch.setattr(photo_tours, "_resolve_rooms", lambda *_: None)
    else:
        monkeypatch.setattr(photo_tours, "_resolve_rooms", lambda *_: {"kitchen"})
        monkeypatch.setattr(photo_tours, "_current_room_ids", lambda *_: {"kitchen"})

    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen"])

    assert raised.value.translation_key == expected
    assert _commands(hass) == []


async def test_tour_enforces_cooldown_and_schedule_timeouts(monkeypatch) -> None:
    hass = _hass()
    entry = _entry([], _Photos())
    entry.options["photo_cooldown_seconds"] = 900
    photo_tours._last_tour_started[entry.entry_id] = 0
    with pytest.raises(HomeAssistantError) as cooldown:
        await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen"])
    assert cooldown.value.translation_key == "photo_tour_cooldown"

    entry.options["photo_cooldown_seconds"] = 0

    async def timeout_schedule(_entry):
        raise TimeoutError

    monkeypatch.setattr(photo_tours, "_async_check_schedule", timeout_schedule)
    with pytest.raises(HomeAssistantError) as timeout:
        await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen"])
    assert timeout.value.translation_key == "photo_tour_timeout"


async def test_tour_maps_per_leg_timeout(monkeypatch) -> None:
    hass = _hass()
    entry = _entry([], _Photos())
    calls = 0

    async def timeout_second_schedule(_entry):
        nonlocal calls
        calls += 1
        if calls == 2:
            raise TimeoutError

    monkeypatch.setattr(photo_tours, "_async_check_schedule", timeout_second_schedule)
    with pytest.raises(HomeAssistantError) as timeout:
        await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen"])
    assert timeout.value.translation_key == "photo_tour_timeout"
    assert _commands(hass) == []


@pytest.mark.parametrize(
    ("battery", "expected"),
    [(None, "photo_tour_battery_unknown"), (19, "photo_tour_low_battery")],
)
async def test_tour_rechecks_battery_after_arrival(battery, expected) -> None:
    hass = _hass()
    entry = _entry(
        [
            DOCKED,
            MOVING,
            _parked_in("Kitchen"),
            _state(photo_tours.PARKED_STATE_CODE, area="Kitchen", battery=battery),
            _parked_in("Kitchen"),
        ],
        _Photos(None),
    )
    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen"])
    assert raised.value.translation_key == expected
    assert [command for _, command, _ in _commands(hass)] == ["go_to_room", ""]


def test_room_resolution_helpers_fail_closed_on_stale_or_unknown_maps() -> None:
    entry = _entry([], _Photos())
    entry.runtime_data.slam_map.floor_plan_is_current.return_value = False
    assert photo_tours._room_area_name(entry, "kitchen") == "kitchen"
    assert photo_tours._resolve_rooms(entry, ["Kitchen"]) is None
    assert photo_tours._current_room_ids(entry) is None

    entry.runtime_data.slam_map.floor_plan_is_current.return_value = True
    with pytest.raises(HomeAssistantError) as unknown:
        photo_tours._resolve_rooms(entry, ["not-a-room"])
    assert unknown.value.translation_key == "photo_tour_room_unknown"


def test_tour_permission_fails_when_map_becomes_stale() -> None:
    entry = _entry([], _Photos())
    entry.runtime_data.slam_map.floor_plan_is_current.return_value = False
    with pytest.raises(HomeAssistantError) as raised:
        photo_tours._assert_photos_allowed(entry, ["Kitchen"])
    assert raised.value.translation_key == "photo_tour_rooms_unavailable"


async def test_tour_rechecks_permission_before_the_next_room() -> None:
    hass = _hass()
    entry = _entry(
        [
            DOCKED,
            MOVING,
            _parked_in("Kitchen"),
            _parked_in("Kitchen"),
            _parked_in("Kitchen"),
            _parked_in("Kitchen"),
        ],
        _Photos(None, _photo(1)),
    )
    original_refresh = entry.runtime_data.photos.async_refresh

    async def revoke_opt_in_after_first_photo():
        changed = await original_refresh()
        entry.options["photo_allow_unattended"] = False
        return changed

    entry.runtime_data.photos.async_refresh = revoke_opt_in_after_first_photo
    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen", "Dining"])
    assert raised.value.translation_key == "photo_tour_not_opted_in"
    assert [command for _, command, _ in _commands(hass)] == ["go_to_room", "emote", ""]


@pytest.mark.parametrize("failure", ["raises", "timeout", "unreachable"])
async def test_schedule_refresh_must_be_fresh_and_complete(failure) -> None:
    entry = _entry([], _Photos())
    session = entry.runtime_data.session
    if failure in {"raises", "timeout"}:
        session.heartbeat.async_request_refresh = AsyncMock(
            side_effect=TimeoutError
            if failure == "timeout"
            else RuntimeError("offline")
        )
    else:
        session.error.value = RuntimeError("offline")

    with pytest.raises(HomeAssistantError) as raised:
        await photo_tours._async_check_schedule(entry)
    assert raised.value.translation_key == "photo_tour_schedule_conflict"
