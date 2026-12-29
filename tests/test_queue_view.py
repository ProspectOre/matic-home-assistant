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
from custom_components.matic_robot.plan_records import RecoveryCheckpoint
from custom_components.matic_robot.queue_revision import queue_revision
from custom_components.matic_robot.queue_steps import run_steps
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


def _checkpoint(rooms, **fields):
    """A stored checkpoint of ``rooms`` as (id, name, mode, coverage)."""
    return RecoveryCheckpoint.parse(
        {
            "rooms": [
                {
                    "room_id": room_id,
                    "name": name,
                    "cleaning_mode": mode,
                    "coverage_setting": coverage,
                }
                for room_id, name, mode, coverage in rooms
            ],
            **fields,
        }
    )


def test_executor_fallback_keeps_settings_without_recreating_a_waiting_queue():
    checkpoint = _checkpoint(
        [
            ("old", "Old", "vacuum", "quick"),
            ("room_2", "Current", "mop", "standard"),
            ("room_3", "Next", "vacuum", "heavy_duty"),
        ],
        completed_room_ids=["old"],
    )
    rooms = {
        "room_2": _room(NEXT, "Current", "room_2"),
        "room_3": _room(LAST, "Next", "room_3"),
    }
    steps = run_steps(checkpoint, {})
    assert steps is not None

    rows = _managed_rows(steps.rooms, rooms, "room_2")

    assert [row["id"] for row in rows] == ["room_2"]
    assert [row["position"] for row in rows] == ["current"]
    assert [row["cleaning_mode"] for row in rows] == ["mop"]
    assert {row["source"] for row in rows} == {"current_room"}


def test_executor_fallback_does_not_guess_when_current_room_is_not_in_plan():
    rooms = [CleaningRoom("room_1", "A", "vacuum", "standard")]

    assert _managed_rows(rooms, {}, "room_2") == []


@pytest.mark.parametrize(
    ("mode", "coverage"), [("unknown", "quick"), ("mop", "unknown")]
)
def test_queue_omits_a_checkpoint_with_unrecognized_settings(mode, coverage):
    rooms = [CleaningRoom("room_1", "Room A", mode, coverage)]
    assert not _managed_rows(
        rooms, {"room_1": _room(CURRENT, "Room A", "room_1")}, "room_1"
    )


def _active_runtime(*, run_id=None, queue=None):
    floor = SimpleNamespace(
        mission_id=1,
        partition_id_wire=b"floor",
        partition_protocol_id="floor",
        rooms=[_room(CURRENT, "Room A", "room_1")],
    )
    operational = SimpleNamespace(
        cleaning=True,
        current_area="Room A",
        native_session_activity=lambda: True,
    )
    run = (
        None
        if run_id is None
        else SimpleNamespace(
            run_id=run_id, skipped_room_ids=(), rooms_left=None, live_checkpoint=None
        )
    )
    history = SimpleNamespace(running_run=lambda _serial: run)
    actor = SimpleNamespace(queue_editor=None)
    runtime = SimpleNamespace(
        session=SimpleNamespace(
            floor=SimpleNamespace(value=floor),
            info=SimpleNamespace(serial_number="private-serial"),
            state=SimpleNamespace(value=SimpleNamespace(operational=operational)),
        ),
        slam_map=SimpleNamespace(floor_plan_is_current=lambda _floor: True),
        cleaning_plans=SimpleNamespace(
            history=history, control=SimpleNamespace(actor=lambda _serial: actor)
        ),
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
    assert body["steps"][0]["name"] == "Room A"
    assert "private-serial" not in response.text


async def test_native_queue_uses_editor_revision_not_its_persisted_copy(monkeypatch):
    snapshot = QueueSnapshot(
        current_region_id=CURRENT,
        rooms=(QueueRoom(CURRENT, CleaningMode.VACUUM, CoverageSetting.STANDARD),),
        session_tag="native",
    )
    runtime, history = _active_runtime(run_id="run-1", queue=snapshot)
    actor = runtime.cleaning_plans.control.actor("private-serial")
    persisted = _checkpoint([], phase="verifying", leg_index=1)
    live = _checkpoint([], phase="accepted", leg_index=1)
    history.running_run = lambda _: SimpleNamespace(
        run_id="run-1", skipped_room_ids=(), rooms_left=None, live_checkpoint=persisted
    )
    actor.queue_editor = SimpleNamespace(
        run=SimpleNamespace(run_id="run-1", progress=SimpleNamespace(checkpoint=live))
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.queue_view.runtime_for_entry", lambda *_: runtime
    )

    response = await MaticQueueView().get(_request(), "entry-1")
    floor = runtime.session.floor.value
    revision = json.loads(response.body)["queue_revision"]
    assert revision == queue_revision("private-serial", floor, "run-1", "native", live)
    assert revision != queue_revision(
        "private-serial", floor, "run-1", "native", persisted
    )


async def test_queue_route_withholds_a_replaced_run(monkeypatch):
    runtime, history = _active_runtime(run_id="run-before", queue=None)
    run_reads = iter(("run-before", "run-after"))
    history.running_run = lambda _serial: SimpleNamespace(
        run_id=next(run_reads),
        skipped_room_ids=(),
        rooms_left=None,
        live_checkpoint=None,
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.queue_view.runtime_for_entry", lambda *_: runtime
    )

    response = await MaticQueueView().get(_request(), "entry-1")
    body = json.loads(response.body)

    assert body["source"] == "unavailable"
    assert body["steps"] == []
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
    assert body["steps"] == []
    runtime.client.async_get_active_queue.assert_not_awaited()


async def test_queue_fallback_uses_the_checkpoint_after_the_robot_read(monkeypatch):
    runtime, history = _active_runtime(run_id="run-1")
    current = runtime.session.floor.value.rooms[0]
    runtime.session.state.value.operational.current_area = current.id
    runtime.session.floor.value.rooms = [current, _room(NEXT, "Room B", "room_2")]
    run = SimpleNamespace(
        run_id="run-1",
        skipped_room_ids=(),
        rooms_left=None,
        live_checkpoint=_checkpoint(
            [
                ("room_1", "Room A", "vacuum", "standard"),
                ("settled", "Room C", "vacuum", "quick"),
                ("room_2", "Room B", "mop", "quick"),
            ],
            settled_room_ids=["settled"],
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

    assert body["source"] == "current_room"
    assert [room["id"] for room in body["steps"]] == ["room_1"]
    assert body["steps"][0]["cleaning_mode"] == "vacuum"
    assert [room["position"] for room in body["steps"]] == ["current"]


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
    assert body["steps"] == [
        {
            "kind": "room",
            "id": "room_1",
            "name": "Room A",
            "position": "current",
            "source": "current_room",
            "cleaning_mode": None,
            "coverage_setting": None,
        }
    ]
    assert body["areas"] == []


async def test_queue_route_discards_invalid_managed_checkpoints(monkeypatch):
    runtime, history = _active_runtime(run_id="run-1")

    run = SimpleNamespace(
        run_id="run-1",
        skipped_room_ids=(),
        rooms_left=None,
        live_checkpoint=RecoveryCheckpoint.parse({"rooms": None}),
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
    assert body["steps"][0]["id"] == "room_1"


async def test_queue_route_discards_unmapped_managed_rooms(monkeypatch):
    runtime, history = _active_runtime(run_id="run-1")
    run = SimpleNamespace(
        run_id="run-1",
        skipped_room_ids=(),
        rooms_left=None,
        live_checkpoint=_checkpoint(
            [
                ("room_1", "Room A", "vacuum", "standard"),
                ("missing", "Unknown", "vacuum", "standard"),
            ]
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
    assert [room["id"] for room in body["steps"]] == ["room_1"]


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
