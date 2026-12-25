"""Rooms a run finished before its queue changed."""

from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from custom_components.matic_robot.client import (
    CleaningSession,
    FinishedRoom,
    MaticError,
    QueueAction,
    RoomsLeft,
)
from custom_components.matic_robot.native_history import (
    reconcile_pending_native_history,
)
from custom_components.matic_robot.observed_rooms import (
    async_keep_rooms_left,
    cleaned_at,
    cleaned_before_change,
    cleaned_rooms,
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
LEFT_AT = datetime(2026, 11, 1, 10, tzinfo=UTC)
DONE = FinishedRoom(DONE_ROOM, LEFT_AT)
NOTED = LEFT_AT.isoformat()


def _cleaned_first(client) -> None:
    client.queue_progress._cleaned[DONE_ROOM.name] = LEFT_AT


async def test_finished_rooms_are_saved_before_the_change_is_sent(monkeypatch) -> None:
    client = _client(monkeypatch, _readback(LIVE), _readback(LIVE[:4] + LIVE[6:]))
    _cleaned_first(client)
    send = client._connection._async_send_user_payload
    on_finished = AsyncMock(side_effect=lambda _rooms: send.assert_not_awaited())

    await client.async_change_queue(
        FLOOR, QueueAction.SKIP, ROOMS[2], on_finished=on_finished
    )

    on_finished.assert_awaited_once_with((DONE,))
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
    await record((DONE,))
    assert cleaned_rooms(repository, SERIAL, None) == {}

    await manager.ledger.async_begin_run(
        SERIAL, "plan", "run-1", 2, trigger="user", service="run_selected_plan"
    )
    await record((DONE,))
    later = LEFT_AT + timedelta(minutes=5)
    await record((DONE, FinishedRoom(CURRENT_ROOM, later)))

    assert cleaned_rooms(repository, SERIAL, "run-1") == {
        DONE_ROOM.id: LEFT_AT.isoformat(),
        CURRENT_ROOM.id: later.isoformat(),
    }
    assert cleaned_rooms(repository, SERIAL, "another-run") == {}


async def test_rooms_left_are_not_saved_once_the_run_has_ended(hass) -> None:
    manager = memory_manager(hass)
    progress = Mock()
    entry = Mock()
    entry.runtime_data = SimpleNamespace(
        cleaning_plans=manager,
        session=SimpleNamespace(client=SimpleNamespace(queue_progress=progress)),
    )
    await manager.ledger.async_begin_run(
        SERIAL, "plan", "run-1", 2, trigger="user", service="run_selected_plan"
    )
    async_keep_rooms_left(hass, entry, SERIAL)
    progress.on_left(RoomsLeft("0" * 64, {"Kitchen": LEFT_AT}))
    # The run ends while the save waits its turn.
    save = entry.async_create_background_task.call_args.args[1]
    await manager.ledger.async_finish_run(SERIAL, "run-1", "completed", "test", 2)

    await save

    assert manager.repository.last_run(SERIAL).rooms_left is None


def test_a_room_is_never_finished_after_its_clean_ended() -> None:
    left, ended = "2026-11-01T10:00:00+00:00", "2026-11-01T02:30:00-08:00"

    assert cleaned_at(left, ended) == left
    # The robot's clock and Home Assistant's can differ.
    assert cleaned_at("2026-11-01T11:00:00+00:00", ended) == ended
    assert cleaned_at("not a time", ended) == ended


def test_the_record_decides_for_every_room_it_names() -> None:
    session = CleaningSession(None, None, None, (" study ",), (), True)

    assert cleaned_before_change(session, "Kitchen")
    assert not cleaned_before_change(session, "Study")
    # A record without rooms says nothing yet.
    assert not cleaned_before_change(replace(session, rooms=()), "Kitchen")


@pytest.mark.parametrize(
    ("changes", "credited"),
    [
        ({"cleaned_rooms": {"room-kitchen": NOTED}}, ["room-kitchen", "room-study"]),
        ({}, ["room-study"]),
        (
            {"cleaned_rooms": {"room-kitchen": NOTED}, "run_id": "later"},
            ["room-study"],
        ),
        ({"cleaned_rooms": {"room-kitchen": "no time"}}, ["room-study"]),
    ],
    ids=["noted", "not_noted", "another_run", "damaged"],
)
def test_a_late_record_credits_only_rooms_this_run_noted(changes, credited) -> None:
    floor, key = _floor_plan(), _session_key()
    robot = _robot(_marker(floor, session_key=key))
    robot["last_run"].update(changes)
    robot["rooms"] = {"room-kitchen": {"last_duration_seconds": 900}}
    reconciled: list[dict] = []
    record = _record(key, rooms=("Study",), completed_rooms=("Study",))

    assert reconcile_pending_native_history(
        robot, floor, [record], on_reconciled=reconciled.append
    )

    assert [event["room_id"] for event in reconciled] == credited
    assert ("last_completed" in robot["rooms"]["room-kitchen"]) is (
        "room-kitchen" in credited
    )
    if "room-kitchen" in credited:
        assert robot["rooms"]["room-kitchen"]["last_completed"] == NOTED
        assert reconciled[0]["reason_code"] == "cleaning_observed"
        assert "last_duration_seconds" not in robot["rooms"]["room-kitchen"]
