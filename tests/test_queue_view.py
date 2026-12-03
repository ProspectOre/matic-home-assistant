"""Safe room labels and settings in the live queue projection."""

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from aiohttp.test_utils import make_mocked_request
from homeassistant.exceptions import Unauthorized
from homeassistant.helpers.http import KEY_HASS

from custom_components.matic_robot.client import CleaningMode, CoverageSetting
from custom_components.matic_robot.client.models import Room
from custom_components.matic_robot.client.queue_snapshot import QueueRoom, QueueSnapshot
from custom_components.matic_robot.plan_model import CleaningRoom
from custom_components.matic_robot.queue_view import (
    MaticQueueView,
    _managed_rows,
    _robot_rows,
)

CURRENT = "11111111-1111-4111-8111-111111111111"
NEXT = "22222222-2222-4222-8222-222222222222"
LAST = "33333333-3333-4333-8333-333333333333"


def _room(identity: str, label: str, room_id: str) -> Room:
    return Room(room_id, label, identity, bytes.fromhex(identity.replace("-", "")), ())


def test_robot_queue_maps_wire_ids_to_private_room_labels_and_settings():
    rooms = {
        room.protocol_id: room
        for room in (
            _room(CURRENT, "Room A", "room_1"),
            _room(NEXT, "Room B", "room_2"),
        )
    }
    visits = (
        QueueRoom(CURRENT, CleaningMode.MOP, CoverageSetting.OPTIMAL),
        QueueRoom(NEXT, CleaningMode.VACUUM, CoverageSetting.QUICK),
    )

    rows = _robot_rows(visits, rooms, "room_1")

    assert [row["name"] for row in rows] == ["Room A", "Room B"]
    assert [row["position"] for row in rows] == ["current", "waiting"]
    assert rows[0]["cleaning_mode"] == "mop"
    assert rows[1]["coverage_setting"] == "quick"


def test_robot_queue_refuses_unmapped_region_ids():
    rows = _robot_rows(
        (QueueRoom(LAST, None, None),),
        {CURRENT: _room(CURRENT, "Room A", "room_1")},
        "room_1",
    )

    assert rows == []


def test_executor_fallback_starts_at_current_unsettled_room_and_keeps_settings():
    checkpoint = SimpleNamespace(
        cleaning_rooms=lambda: [
            CleaningRoom("old", "Old", "vacuum", "quick"),
            CleaningRoom("room_2", "Current", "mop", "standard"),
            CleaningRoom("room_3", "Next", "vacuum", "heavy_duty"),
        ],
        completed_room_ids=frozenset({"old"}),
        settled_room_ids=frozenset(),
    )
    run = SimpleNamespace(live_checkpoint=checkpoint)
    rooms = {
        "room_2": _room(NEXT, "Current", "room_2"),
        "room_3": _room(LAST, "Next", "room_3"),
    }

    rows = _managed_rows(run, rooms, "room_2")

    assert [row["room_id"] for row in rows] == ["room_2", "room_3"]
    assert [row["position"] for row in rows] == ["current", "waiting"]
    assert [row["cleaning_mode"] for row in rows] == ["mop", "vacuum"]


def test_executor_fallback_does_not_guess_when_current_room_is_not_in_plan():
    checkpoint = SimpleNamespace(
        cleaning_rooms=lambda: [CleaningRoom("room_1", "A", "vacuum", "standard")],
        completed_room_ids=frozenset(),
        settled_room_ids=frozenset(),
    )

    assert (
        _managed_rows(SimpleNamespace(live_checkpoint=checkpoint), {}, "room_2") == []
    )


@pytest.mark.parametrize(
    ("mode", "coverage"), [("unknown", "quick"), ("mop", "unknown")]
)
def test_queue_omits_a_checkpoint_with_unrecognized_settings(mode, coverage):
    run = SimpleNamespace(
        live_checkpoint=SimpleNamespace(
            cleaning_rooms=lambda: [CleaningRoom("room_1", "Room A", mode, coverage)],
            completed_room_ids=frozenset(),
            settled_room_ids=frozenset(),
        )
    )
    assert not _managed_rows(
        run, {"room_1": _room(CURRENT, "Room A", "room_1")}, "room_1"
    )


def _active_runtime(*, run_id=None, queue=None):
    floor = SimpleNamespace(rooms=[_room(CURRENT, "Room A", "room_1")])
    operational = SimpleNamespace(
        cleaning=True,
        current_area="Room A",
        native_session_activity=lambda: True,
    )
    run = (
        None if run_id is None else SimpleNamespace(run_id=run_id, live_checkpoint=None)
    )
    history = SimpleNamespace(running_run=lambda _serial: run)
    runtime = SimpleNamespace(
        session=SimpleNamespace(
            floor=SimpleNamespace(value=floor),
            info=SimpleNamespace(serial_number="private-serial"),
            state=SimpleNamespace(value=SimpleNamespace(operational=operational)),
        ),
        slam_map=SimpleNamespace(floor_plan_is_current=lambda _floor: True),
        cleaning_plans=SimpleNamespace(history=history),
        client=SimpleNamespace(async_get_active_queue=AsyncMock(return_value=queue)),
    )
    return runtime, history


def _request():
    request = make_mocked_request("GET", "/queue", app={KEY_HASS: SimpleNamespace()})
    request["hass_user"] = SimpleNamespace(is_admin=True)
    return request


@pytest.mark.parametrize("current_area", ["The Room A", "room_1"])
async def test_queue_route_returns_private_robot_readback(monkeypatch, current_area):
    snapshot = QueueSnapshot(
        current_region_id=CURRENT,
        rooms=(QueueRoom(CURRENT, CleaningMode.VACUUM, CoverageSetting.STANDARD),),
    )
    runtime, _history = _active_runtime(run_id="run-1", queue=snapshot)
    runtime.session.state.value.operational.current_area = current_area
    monkeypatch.setattr(
        "custom_components.matic_robot.queue_view.runtime_for_entry", lambda *_: runtime
    )

    response = await MaticQueueView().get(_request(), "entry-1")
    body = json.loads(response.body)

    assert response.status == 200
    assert response.headers["Cache-Control"] == "private, no-store, max-age=0"
    assert body["source"] == "robot"
    assert body["entry_id"] == "entry-1"
    assert body["run_id"] == "run-1"
    assert body["rooms"][0]["name"] == "Room A"
    assert "private-serial" not in response.text


async def test_queue_route_withholds_a_replaced_run(monkeypatch):
    runtime, history = _active_runtime(run_id="run-before", queue=None)
    run_reads = iter(("run-before", "run-after"))
    history.running_run = lambda _serial: SimpleNamespace(run_id=next(run_reads))
    monkeypatch.setattr(
        "custom_components.matic_robot.queue_view.runtime_for_entry", lambda *_: runtime
    )

    response = await MaticQueueView().get(_request(), "entry-1")
    body = json.loads(response.body)

    assert body["source"] == "unavailable"
    assert body["rooms"] == []
    assert "private-serial" not in response.text


async def test_queue_route_without_runtime_is_private_not_found(monkeypatch):
    monkeypatch.setattr(
        "custom_components.matic_robot.queue_view.runtime_for_entry", lambda *_: None
    )

    response = await MaticQueueView().get(_request(), "entry-1")

    assert response.status == 404
    assert response.headers["Cache-Control"] == "private, no-store, max-age=0"


async def test_queue_route_rejects_non_admin_before_runtime_lookup(monkeypatch):
    def unexpected_runtime(*_args):
        raise AssertionError("a non-admin request must not read the runtime")

    monkeypatch.setattr(
        "custom_components.matic_robot.queue_view.runtime_for_entry", unexpected_runtime
    )
    request = _request()
    request["hass_user"] = SimpleNamespace(is_admin=False)

    with pytest.raises(Unauthorized):
        await MaticQueueView().get(request, "entry-1")


async def test_queue_route_rejects_a_floor_that_is_not_current(monkeypatch):
    runtime, _history = _active_runtime()
    runtime.slam_map.floor_plan_is_current = lambda _floor: False
    monkeypatch.setattr(
        "custom_components.matic_robot.queue_view.runtime_for_entry",
        lambda *_: runtime,
    )

    response = await MaticQueueView().get(_request(), "entry-1")

    assert response.status == 409
    runtime.client.async_get_active_queue.assert_not_awaited()


@pytest.mark.parametrize(
    ("cleaning", "activity"),
    [(False, True), (True, False)],
)
async def test_queue_route_withholds_non_native_or_inactive_cleaning(
    monkeypatch, cleaning, activity
):
    runtime, _history = _active_runtime()
    runtime.session.state.value.operational.cleaning = cleaning
    runtime.session.state.value.operational.native_session_activity = lambda: activity
    monkeypatch.setattr(
        "custom_components.matic_robot.queue_view.runtime_for_entry",
        lambda *_: runtime,
    )

    response = await MaticQueueView().get(_request(), "entry-1")
    body = json.loads(response.body)

    assert body["source"] == "unavailable"
    assert body["rooms"] == []
    runtime.client.async_get_active_queue.assert_not_awaited()


async def test_queue_fallback_uses_the_checkpoint_after_the_robot_read(monkeypatch):
    runtime, history = _active_runtime(run_id="run-1")
    current = runtime.session.floor.value.rooms[0]
    runtime.session.state.value.operational.current_area = current.id
    runtime.session.floor.value.rooms = [current, _room(NEXT, "Room B", "room_2")]
    run = SimpleNamespace(
        run_id="run-1",
        live_checkpoint=SimpleNamespace(
            cleaning_rooms=lambda: [
                CleaningRoom("room_1", "Room A", "vacuum", "standard"),
                CleaningRoom("settled", "Room C", "vacuum", "quick"),
                CleaningRoom("room_2", "Room B", "mop", "quick"),
            ],
            completed_room_ids=frozenset(),
            settled_room_ids=frozenset({"settled"}),
        ),
    )

    async def timeout_after_checkpoint_changes(_floor):
        history.running_run = lambda _serial: run
        raise TimeoutError("late")

    runtime.client.async_get_active_queue.side_effect = timeout_after_checkpoint_changes
    monkeypatch.setattr(
        "custom_components.matic_robot.queue_view.runtime_for_entry",
        lambda *_: runtime,
    )

    response = await MaticQueueView().get(_request(), "entry-1")
    body = json.loads(response.body)

    assert body["source"] == "executor"
    assert [room["room_id"] for room in body["rooms"]] == ["room_1", "room_2"]
    assert [room["position"] for room in body["rooms"]] == ["current", "waiting"]


async def test_queue_route_falls_back_to_the_current_room_without_a_managed_run(
    monkeypatch,
):
    runtime, _history = _active_runtime()
    runtime.client.async_get_active_queue.return_value = None
    monkeypatch.setattr(
        "custom_components.matic_robot.queue_view.runtime_for_entry",
        lambda *_: runtime,
    )

    response = await MaticQueueView().get(_request(), "entry-1")
    body = json.loads(response.body)

    assert body["source"] == "current_room"
    assert body["current_room_id"] == "room_1"
    assert body["rooms"] == [
        {
            "room_id": "room_1",
            "name": "Room A",
            "position": "current",
            "cleaning_mode": None,
            "coverage_setting": None,
        }
    ]


async def test_queue_route_discards_invalid_managed_checkpoints(monkeypatch):
    runtime, history = _active_runtime(run_id="run-1")

    def invalid_checkpoint():
        raise ValueError("malformed checkpoint")

    run = SimpleNamespace(
        run_id="run-1",
        live_checkpoint=SimpleNamespace(
            cleaning_rooms=invalid_checkpoint,
            completed_room_ids=frozenset(),
            settled_room_ids=frozenset(),
        ),
    )
    history.running_run = lambda _serial: run
    runtime.client.async_get_active_queue.return_value = None
    monkeypatch.setattr(
        "custom_components.matic_robot.queue_view.runtime_for_entry",
        lambda *_: runtime,
    )

    response = await MaticQueueView().get(_request(), "entry-1")
    body = json.loads(response.body)

    assert body["source"] == "current_room"
    assert body["rooms"][0]["room_id"] == "room_1"


async def test_queue_route_discards_unmapped_managed_rooms(monkeypatch):
    runtime, history = _active_runtime(run_id="run-1")
    run = SimpleNamespace(
        run_id="run-1",
        live_checkpoint=SimpleNamespace(
            cleaning_rooms=lambda: [
                CleaningRoom("room_1", "Room A", "vacuum", "standard"),
                CleaningRoom("missing", "Unknown", "vacuum", "standard"),
            ],
            completed_room_ids=frozenset(),
            settled_room_ids=frozenset(),
        ),
    )
    history.running_run = lambda _serial: run
    runtime.client.async_get_active_queue.return_value = None
    monkeypatch.setattr(
        "custom_components.matic_robot.queue_view.runtime_for_entry",
        lambda *_: runtime,
    )

    response = await MaticQueueView().get(_request(), "entry-1")
    body = json.loads(response.body)

    assert body["source"] == "current_room"
    assert [room["room_id"] for room in body["rooms"]] == ["room_1"]


async def test_queue_route_rejects_a_robot_queue_for_another_current_room(monkeypatch):
    runtime, _history = _active_runtime(
        queue=QueueSnapshot(
            current_region_id=NEXT,
            rooms=(QueueRoom(NEXT, CleaningMode.VACUUM, CoverageSetting.STANDARD),),
        )
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.queue_view.runtime_for_entry",
        lambda *_: runtime,
    )

    response = await MaticQueueView().get(_request(), "entry-1")

    assert json.loads(response.body)["source"] == "unavailable"


async def test_queue_route_does_not_adopt_robot_rows_that_start_after_current(
    monkeypatch,
):
    runtime, _history = _active_runtime()
    current = runtime.session.floor.value.rooms[0]
    next_room = _room(NEXT, "Room B", "room_2")
    runtime.session.floor.value.rooms = [current, next_room]
    runtime.client.async_get_active_queue.return_value = QueueSnapshot(
        current_region_id=CURRENT,
        rooms=(
            QueueRoom(NEXT, CleaningMode.MOP, CoverageSetting.QUICK),
            QueueRoom(CURRENT, CleaningMode.VACUUM, CoverageSetting.STANDARD),
        ),
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.queue_view.runtime_for_entry",
        lambda *_: runtime,
    )

    response = await MaticQueueView().get(_request(), "entry-1")

    assert json.loads(response.body)["source"] == "current_room"
