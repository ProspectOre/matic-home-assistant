"""Rooms a run finished before its queue changed."""

from __future__ import annotations

from dataclasses import replace
from unittest.mock import AsyncMock

import pytest

from custom_components.matic_robot.client import (
    CleaningSession,
    MaticError,
    QueueAction,
)
from custom_components.matic_robot.native_history import (
    reconcile_pending_native_history,
)
from custom_components.matic_robot.observed_rooms import (
    cleaned_before_change,
    cleaned_room_ids,
    finished_room_recorder,
)
from tests.plans.fakes import memory_manager
from tests.test_grouped_native_reconciliation import (
    _floor_plan,
    _marker,
    _record,
    _robot,
    _session_key,
)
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
    session = CleaningSession(None, None, None, (" study ",), (), True)

    assert cleaned_before_change(session, "Kitchen")
    assert not cleaned_before_change(session, "Study")
    # A record without rooms says nothing yet.
    assert not cleaned_before_change(replace(session, rooms=()), "Kitchen")


@pytest.mark.parametrize(
    ("changes", "credited"),
    [
        ({"cleaned_room_ids": ["room-kitchen"]}, ["room-kitchen", "room-study"]),
        ({}, ["room-study"]),
        ({"cleaned_room_ids": ["room-kitchen"], "run_id": "later"}, ["room-study"]),
    ],
    ids=["noted", "not_noted", "another_run"],
)
def test_a_late_record_credits_only_rooms_this_run_noted(changes, credited) -> None:
    floor, key = _floor_plan(), _session_key()
    robot = _robot(_marker(floor, session_key=key))
    robot["last_run"].update(changes)
    reconciled: list[dict] = []
    record = _record(key, rooms=("Study",), completed_rooms=("Study",))

    assert reconcile_pending_native_history(
        robot, floor, [record], on_reconciled=reconciled.append
    )

    assert [event["room_id"] for event in reconciled] == credited
    assert ("room-kitchen" in robot["rooms"]) is ("room-kitchen" in credited)
    if "room-kitchen" in credited:
        assert reconciled[0]["reason_code"] == "cleaning_observed"
        assert "last_duration_seconds" not in robot["rooms"]["room-kitchen"]
