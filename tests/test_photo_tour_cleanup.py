"""Photo tour: room visits, photo links and the photo view."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from homeassistant.exceptions import HomeAssistantError

from custom_components.matic_robot import photo_tours
from tests import photo_tour_fakes
from tests.photo_tour_fakes import (
    _RUNNER_ONLY,
    DOCKED,
    MOVING,
    _commands,
    _entry,
    _hass,
    _parked_in,
    _photo,
    _photograph_kitchen,
    _Photos,
    _run_rooms,
)

clock = photo_tour_fakes.clock
robot_commands = photo_tour_fakes.robot_commands


async def test_dock_cleanup_errors_do_not_mask_tour_failures(monkeypatch) -> None:
    hass = _hass()
    entry = _entry([], _Photos())

    monkeypatch.setattr(photo_tours, "_async_photograph", _photograph_kitchen)
    monkeypatch.setattr(photo_tours, "_async_check_schedule", AsyncMock())
    monkeypatch.setattr(
        photo_tours, "_async_still_parked", AsyncMock(return_value=True)
    )
    hass.services.async_call.side_effect = RuntimeError("dock transport failed")
    with pytest.raises(HomeAssistantError) as dock:
        await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen"])
    assert dock.value.translation_key == "photo_tour_dock_timeout"

    hass = _hass()
    entry = _entry([], _Photos())

    async def failed_photograph(_hass, _entry, _entity, _room, arrivals, _album):
        arrivals.append("Kitchen")
        raise HomeAssistantError("original-photo-error")

    monkeypatch.setattr(photo_tours, "_async_photograph", failed_photograph)
    monkeypatch.setattr(photo_tours, "_async_check_schedule", AsyncMock())
    monkeypatch.setattr(
        photo_tours, "_async_still_parked", AsyncMock(return_value=True)
    )
    hass.services.async_call.side_effect = RuntimeError("dock transport failed")
    with pytest.raises(HomeAssistantError, match="original-photo-error"):
        await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen"])
    hass.services.async_call.assert_awaited_once()


async def test_dock_cleanup_verification_failure_is_bounded_and_safe(
    monkeypatch,
) -> None:
    hass = _hass()
    entry = _entry([], _Photos())

    monkeypatch.setattr(photo_tours, "_async_photograph", _photograph_kitchen)
    monkeypatch.setattr(photo_tours, "_async_check_schedule", AsyncMock())
    monkeypatch.setattr(
        photo_tours,
        "_async_still_parked",
        AsyncMock(side_effect=RuntimeError("status")),
    )

    result = await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen"])

    assert result[0]["photo_id"] == "photo-1"
    assert _commands(hass) == []


async def test_dock_failure_is_reported_while_the_caller_handles_an_error(
    monkeypatch,
) -> None:
    hass = _hass()
    entry = _entry([], _Photos())

    monkeypatch.setattr(photo_tours, "_async_photograph", _photograph_kitchen)
    monkeypatch.setattr(photo_tours, "_async_check_schedule", AsyncMock())
    monkeypatch.setattr(
        photo_tours, "_async_still_parked", AsyncMock(return_value=True)
    )
    hass.services.async_call.side_effect = RuntimeError("dock transport failed")

    # An error the caller is handling is not the tour's own failure.
    try:
        raise ValueError("caller")
    except ValueError:
        with pytest.raises(HomeAssistantError) as raised:
            await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen"])

    assert raised.value.translation_key == "photo_tour_dock_timeout"
    hass.services.async_call.assert_awaited_once()


def test_tour_permission_detects_room_map_change_after_initial_check(
    monkeypatch,
) -> None:
    entry = _entry([], _Photos())
    monkeypatch.setattr(photo_tours, "_resolve_rooms", lambda *_: None)
    with pytest.raises(HomeAssistantError) as raised:
        photo_tours._assert_photos_allowed(entry, ["Kitchen"])
    assert raised.value.translation_key == "photo_tour_rooms_unavailable"


async def test_full_resolution_tour_uses_authenticated_photo_url(monkeypatch) -> None:
    hass = _hass()
    entry = _entry([], _Photos())

    monkeypatch.setattr(photo_tours, "_async_photograph", _photograph_kitchen)
    monkeypatch.setattr(photo_tours, "_async_check_schedule", AsyncMock())
    monkeypatch.setattr(
        photo_tours, "_async_still_parked", AsyncMock(return_value=True)
    )

    result = await _run_rooms(
        hass, entry, "vacuum.matic", ["Kitchen"], full_resolution=True
    )

    assert result[0]["url"] == photo_tours.photo_url("e", "photo-1")
    assert result[0]["preview_url"] == photo_tours.photo_preview_url("e", "photo-1")


async def test_tour_rechecks_updated_blocklist_before_snap() -> None:
    hass = _hass()
    entry = _entry(
        [DOCKED, MOVING, _parked_in("Kitchen"), _parked_in("Kitchen")],
        _Photos(None),
    )

    async def block_current_room():
        entry.options["photo_no_photo_rooms"] = ["kitchen"]
        return False

    entry.runtime_data.photos.async_read = block_current_room
    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen"])

    assert raised.value.translation_key == "photo_tour_room_blocked"
    assert [command for _, command, _ in _commands(hass)] == ["go_to_room", ""]


async def test_tour_error_before_arrival_preserves_error_without_dock(
    monkeypatch,
) -> None:
    hass = _hass()
    entry = _entry([], _Photos())

    async def fail_before_arrival(_hass, _entry, _entity, _room, arrivals, _album):
        assert not arrivals
        raise HomeAssistantError("before-arrival-error")

    monkeypatch.setattr(photo_tours, "_async_photograph", fail_before_arrival)
    monkeypatch.setattr(photo_tours, "_async_check_schedule", AsyncMock())
    with pytest.raises(HomeAssistantError, match="before-arrival-error"):
        await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen"])
    assert _commands(hass) == []


async def test_tour_with_no_rooms_exits_without_cleanup(monkeypatch) -> None:
    hass = _hass()
    entry = _entry([], _Photos())
    monkeypatch.setattr(photo_tours, "_async_check_schedule", AsyncMock())

    assert await _run_rooms(hass, entry, "vacuum.matic", []) == []
    assert _commands(hass) == []


@pytest.mark.parametrize("question", ["   ", "x" * 501])
async def test_ai_question_is_validated_before_robot_state_access(question) -> None:
    hass = SimpleNamespace()
    entry = SimpleNamespace(entry_id="question-validation", runtime_data=_RUNNER_ONLY)

    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(
            hass,
            entry,
            "vacuum.matic",
            ["Kitchen"],
            question=question,
            ai_task_entity_id="ai_task.selected",
        )

    assert raised.value.translation_key == "photo_tour_ai_question_invalid"


async def test_unavailable_ai_task_is_refused_before_tour(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    hass = SimpleNamespace()
    entry = SimpleNamespace(entry_id="entity-validation", runtime_data=_RUNNER_ONLY)
    monkeypatch.setattr(
        photo_tours,
        "validate_ai_task_entity",
        MagicMock(side_effect=HomeAssistantError("private component detail")),
    )

    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(
            hass,
            entry,
            "vacuum.matic",
            ["Kitchen"],
            question="Is water visible?",
            ai_task_entity_id="ai_task.missing",
        )

    assert raised.value.translation_key == "photo_tour_ai_unavailable"


async def test_cleanup_deadline_expiry_skips_overdue_dock(monkeypatch, clock) -> None:
    hass = _hass()
    entry = _entry([], _Photos())

    async def photograph(_hass, _entry, _entity, _room, arrivals, _album):
        arrivals.append("Kitchen")
        clock[0] = photo_tours.MAX_TOUR_SECONDS
        return _photo(1)

    monkeypatch.setattr(photo_tours, "_async_photograph", photograph)
    monkeypatch.setattr(photo_tours, "_async_check_schedule", AsyncMock())

    result = await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen"])

    assert result[0]["photo_id"] == "photo-1"
    assert _commands(hass) == []


async def test_dock_deadline_expiry_after_ownership_check_is_reported(
    monkeypatch, clock
) -> None:
    hass = _hass()
    entry = _entry([], _Photos())

    async def still_parked(_entry, _area):
        clock[0] = photo_tours.MAX_TOUR_SECONDS
        return True

    monkeypatch.setattr(photo_tours, "_async_photograph", _photograph_kitchen)
    monkeypatch.setattr(photo_tours, "_async_check_schedule", AsyncMock())
    monkeypatch.setattr(photo_tours, "_async_still_parked", still_parked)

    with pytest.raises(HomeAssistantError) as raised:
        await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen"])

    assert raised.value.translation_key == "photo_tour_dock_timeout"
    assert _commands(hass) == []


async def test_cleanup_uses_remaining_absolute_tour_deadline(
    monkeypatch, clock
) -> None:
    hass = _hass()
    entry = _entry([], _Photos())

    async def still_parked(_entry, _area):
        clock[0] += 45
        return True

    async def dock(*_args, **_kwargs):
        clock[0] += 40

    monkeypatch.setattr(photo_tours, "_async_photograph", _photograph_kitchen)
    monkeypatch.setattr(photo_tours, "_async_check_schedule", AsyncMock())
    monkeypatch.setattr(photo_tours, "_async_still_parked", still_parked)
    hass.services.async_call.side_effect = dock
    real_timeout = photo_tours.asyncio.timeout
    timeouts: list[float] = []

    def tracked_timeout(seconds):
        timeouts.append(seconds)
        return real_timeout(seconds)

    monkeypatch.setattr(photo_tours.asyncio, "timeout", tracked_timeout)

    await _run_rooms(hass, entry, "vacuum.matic", ["Kitchen"])

    assert timeouts[-2:] == [
        photo_tours.MAX_TOUR_SECONDS,
        photo_tours.MAX_TOUR_SECONDS - 45,
    ]
    assert clock[0] == 85


def test_tour_permission_allows_empty_room_check(monkeypatch) -> None:
    entry = _entry([], _Photos())
    monkeypatch.setattr(photo_tours, "_resolve_rooms", lambda *_: None)
    photo_tours._assert_photos_allowed(entry, [])
