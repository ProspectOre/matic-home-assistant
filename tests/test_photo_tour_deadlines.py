"""Photo tour validation and cleanup deadline tests."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from homeassistant.exceptions import HomeAssistantError

from custom_components.matic_robot import photo_tours
from tests.test_photo_tours import (
    _RUNNER_ONLY,
    _commands,
    _entry,
    _hass,
    _photo,
    _photograph_kitchen,
    _Photos,
    _run_rooms,
)
from tests.test_photo_tours import (
    clock as clock,
)
from tests.test_photo_tours import (
    robot_commands as robot_commands,
)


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

    async def photograph(_hass, _entry, _entity, _room, arrivals, *_):
        arrivals.append("Kitchen")
        clock[0] = photo_tours.MAX_TOUR_SECONDS
        return _photo(1)

    monkeypatch.setattr(photo_tours, "_async_photograph", photograph)
    monkeypatch.setattr(photo_tours, "async_check_schedule", AsyncMock())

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
    monkeypatch.setattr(photo_tours, "async_check_schedule", AsyncMock())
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
    monkeypatch.setattr(photo_tours, "async_check_schedule", AsyncMock())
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
