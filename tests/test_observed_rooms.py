"""Rooms a run finished before its queue changed."""

from __future__ import annotations

from unittest.mock import AsyncMock

import pytest

from custom_components.matic_robot.client import (
    CleaningSession,
    MaticError,
    QueueAction,
)
from custom_components.matic_robot.observed_rooms import (
    cleaned_room_ids,
    finished_room_recorder,
    observed_credit,
)
from tests.plans.fakes import memory_manager, plan_room
from tests.test_queue_changes import FLOOR, LIVE, ROOMS, _client, _readback

SERIAL = "synthetic-serial"
DONE_ROOM, CURRENT_ROOM = ROOMS[0], ROOMS[1]


def _cleaned_first(client) -> None:
    client.queue_progress._cleaned.add(DONE_ROOM.name)


async def test_finished_rooms_are_saved_before_the_change_is_sent(monkeypatch) -> None:
    client = _client(monkeypatch, _readback(LIVE), _readback(LIVE[:4] + LIVE[6:]))
    _cleaned_first(client)
    send = client._connection._async_send_user_payload
    on_finished = AsyncMock(side_effect=lambda _rooms: send.assert_not_awaited())

    await client.async_change_queue(
        FLOOR, QueueAction.SKIP, ROOMS[2], on_finished=on_finished
    )

    on_finished.assert_awaited_once_with((DONE_ROOM,))
    send.assert_awaited_once()


async def test_a_change_that_cannot_be_saved_is_not_sent(monkeypatch) -> None:
    client = _client(monkeypatch, _readback(LIVE))
    _cleaned_first(client)

    with pytest.raises(MaticError):
        await client.async_change_queue(
            FLOOR,
            QueueAction.SKIP,
            ROOMS[2],
            on_finished=AsyncMock(side_effect=MaticError("storage")),
        )

    client._connection._async_send_user_payload.assert_not_awaited()


async def test_a_run_remembers_each_finished_room_once(hass) -> None:
    manager = memory_manager(hass)
    repository = manager.repository
    record = finished_room_recorder(repository, SERIAL)
    # A clean outside a plan has no run to credit.
    await record((DONE_ROOM,))
    assert cleaned_room_ids(repository, SERIAL, None) == frozenset()

    await manager.ledger.async_begin_run(
        SERIAL, "plan", "run-1", 2, trigger="user", service="run_selected_plan"
    )
    await record((DONE_ROOM,))
    await record((DONE_ROOM, CURRENT_ROOM))

    assert repository.robot(SERIAL)["last_run"]["cleaned_room_ids"] == [
        DONE_ROOM.id,
        CURRENT_ROOM.id,
    ]
    assert cleaned_room_ids(repository, SERIAL, "run-1") == {
        DONE_ROOM.id,
        CURRENT_ROOM.id,
    }
    assert cleaned_room_ids(repository, SERIAL, "another-run") == frozenset()


def test_the_record_decides_for_every_room_it_names() -> None:
    ended = "2026-01-01T10:00:00+00:00"
    session = CleaningSession(
        "2026-01-01T09:00:00+00:00", ended, 3600, (" study ",), (), True
    )
    rooms = [plan_room(name, f"room-{name.lower()}") for name in ("Kitchen", "Study")]

    assert observed_credit(session, rooms, {"room-kitchen", "room-study"}) == {
        "room-kitchen": (ended, None)
    }
    assert observed_credit(session, rooms, ()) == {}
