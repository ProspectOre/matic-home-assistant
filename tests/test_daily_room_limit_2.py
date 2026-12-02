"""Daily Room Limit tests."""

import json
from dataclasses import replace
from datetime import UTC, timedelta
from http import HTTPStatus
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from homeassistant.config_entries import ConfigEntryState
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.util import dt as dt_util

from custom_components.matic_robot import daily_room_limit, plan_model
from custom_components.matic_robot.client.models import (
    CleaningModeResult,
    CleaningSession,
    CleaningSessionRecord,
)
from custom_components.matic_robot.daily_limit_view import MaticDailyLimitView
from custom_components.matic_robot.plan_model import (
    CleaningRoom,
    SharedRoomScheduleLockedError,
    plan_floor_token,
    room_cadence_identity,
)
from custom_components.matic_robot.plan_repository import MetadataAdmissionClosedError
from custom_components.matic_robot.plans import CleaningPlanManager
from custom_components.matic_robot.robot_commands import RobotCommands
from custom_components.matic_robot.vacuum import MaticVacuum
from tests.daily_limit_support import (
    ROOM_ID,
    SERIAL,
    _daily_limit_request,
    _daily_limit_runtime,
    _floor,
)
from tests.entity_test_support import _entry
from tests.plans.fakes import memory_manager


async def test_verified_completion_is_persisted_once_and_blocks_preview(hass):
    manager = memory_manager(hass)
    floor = _floor()
    identity = room_cadence_identity(floor, ROOM_ID)
    await manager.cadence.async_set_daily_limit(
        SERIAL, ROOM_ID, room_identity=identity, limit=1, require_current=lambda: True
    )
    await manager.catalog.async_save_plan(
        SERIAL,
        "home",
        {
            "name": "Home",
            "rooms": [
                {
                    "room_id": ROOM_ID,
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                }
            ],
        },
    )
    run = "run-one"
    preview = manager.planning.preview(
        SERIAL, {ROOM_ID: "Kitchen"}, "home", floor_plan=floor
    )
    cadence = {**preview["rooms"][0]["cadence"], "identity": identity}
    await manager.ledger.async_begin_run(
        SERIAL,
        "home",
        run,
        1,
        trigger="user",
        service="run_selected_plan",
    )
    await manager.recovery.async_set_recovery_checkpoint(
        SERIAL, run, {"completed_room_ids": [], "cadence_by_room": {ROOM_ID: cadence}}
    )
    room = CleaningRoom(ROOM_ID, "Kitchen", "vacuum", "standard")
    assert await manager.ledger.async_mark_completed(SERIAL, "home", room, run_id=run)
    assert await manager.ledger.async_mark_completed(SERIAL, "home", room, run_id=run)
    assert (
        manager.cadence.daily_limit_state(SERIAL, ROOM_ID, identity)["completed_today"]
        == 1
    )
    preview = manager.planning.preview(
        SERIAL, {ROOM_ID: "Kitchen"}, "home", floor_plan=floor
    )
    assert preview["rooms"] == []
    assert preview["daily_limit_held_rooms"][0]["completed_today"] == 1
    persisted = manager.repository.data
    restored = CleaningPlanManager(hass)
    restored.repository.store = SimpleNamespace(
        async_load=AsyncMock(return_value=persisted), async_save=AsyncMock()
    )
    await restored.async_load()
    assert (
        restored.cadence.daily_limit_state(SERIAL, ROOM_ID, identity)["reached"] is True
    )


async def test_daily_limit_setter_validates_map_policy_and_rolls_back(hass):
    manager = memory_manager(hass)
    identity = room_cadence_identity(_floor(), ROOM_ID)
    for limit in (0, 101, True):
        with pytest.raises(ValueError):
            await manager.cadence.async_set_daily_limit(
                SERIAL,
                ROOM_ID,
                room_identity=identity,
                limit=limit,
                require_current=lambda: True,
            )
    with pytest.raises(ValueError, match="room map changed"):
        await manager.cadence.async_set_daily_limit(
            SERIAL,
            ROOM_ID,
            room_identity=identity,
            limit=1,
            require_current=lambda: False,
        )
    manager.repository.store.async_save.side_effect = OSError("disk")
    with pytest.raises(OSError):
        await manager.cadence.async_set_daily_limit(
            SERIAL,
            ROOM_ID,
            room_identity=identity,
            limit=1,
            require_current=lambda: True,
        )
    assert not manager.cadence.has_daily_limit(SERIAL, ROOM_ID)


async def test_daily_credit_deduplicates_run_even_without_recovery_checkpoint(hass):
    manager = memory_manager(hass)
    identity = room_cadence_identity(_floor(), ROOM_ID)
    await manager.cadence.async_set_daily_limit(
        SERIAL, ROOM_ID, room_identity=identity, limit=2, require_current=lambda: True
    )
    await manager.ledger.async_begin_run(
        SERIAL, "home", "run", 1, trigger="user", service="clean_room_sequence"
    )
    room = CleaningRoom(ROOM_ID, "Kitchen", "vacuum", "standard")
    await manager.ledger.async_mark_completed(SERIAL, "home", room, run_id="run")
    await manager.ledger.async_mark_completed(SERIAL, "home", room, run_id="run")
    receipts = manager.repository.robot(SERIAL)["daily_room_completions"][ROOM_ID][
        "receipts"
    ]
    assert len(receipts) == 1
    # The daily cap does not guess a map identity absent from an old checkpoint.
    assert manager.cadence.daily_limit_state(SERIAL, ROOM_ID, identity)["reached"]


async def test_late_native_verified_completion_is_counted_once(hass):
    manager = memory_manager(hass)
    floor = _floor()
    identity = room_cadence_identity(floor, ROOM_ID)
    await manager.cadence.async_set_daily_limit(
        SERIAL, ROOM_ID, room_identity=identity, limit=1, require_current=lambda: True
    )
    room = CleaningRoom(ROOM_ID, "Kitchen", "vacuum", "standard")
    now = dt_util.utcnow()
    await manager.ledger.async_begin_run(
        SERIAL, "home", "run", 1, trigger="user", service="clean_room_sequence"
    )
    await manager.ledger.async_mark_started(SERIAL, "home", room)
    await manager.ledger.async_mark_failed(
        SERIAL,
        "home",
        room,
        "unverified",
        native_reconciliation={
            "plan_id": "home",
            "room_id": ROOM_ID,
            "room": "Kitchen",
            "dispatched_at": (now - timedelta(seconds=5)).isoformat(),
            "run_id": "run",
        },
    )
    record = CleaningSessionRecord(
        b"session",
        CleaningSession(
            (now - timedelta(seconds=10)).isoformat(),
            (now - timedelta(seconds=1)).isoformat(),
            9,
            ("Kitchen",),
            (("Kitchen", 9),),
            True,
            ("Kitchen",),
        ),
    )
    await manager.ledger.native.async_import_history(SERIAL, floor, [record])
    await manager.ledger.native.async_import_history(SERIAL, floor, [record])
    assert (
        manager.cadence.daily_limit_state(SERIAL, ROOM_ID, identity)["completed_today"]
        == 1
    )


@pytest.mark.parametrize("native_key", [b"native-session", b""])
async def test_external_native_uncertainty_is_bounded_and_never_counts_as_completion(
    hass,
    native_key,
):
    manager = memory_manager(hass)
    floor = _floor()
    identity = room_cadence_identity(floor, ROOM_ID)
    await manager.cadence.async_set_daily_limit(
        SERIAL, ROOM_ID, room_identity=identity, limit=2, require_current=lambda: True
    )
    now = dt_util.utcnow()

    def record(status):
        return CleaningSessionRecord(
            native_key,
            CleaningSession(
                (now - timedelta(minutes=2)).isoformat(),
                now.isoformat(),
                120,
                ("Kitchen",),
                (),
                None,
                mode_results=(CleaningModeResult("Kitchen", "vacuum", status, 90),),
            ),
        )

    await manager.ledger.native.async_import_history(SERIAL, floor, [record("partial")])
    assert (
        manager.cadence.daily_limit_state(SERIAL, ROOM_ID, identity)["reached"] is False
    )
    await manager.ledger.native.async_import_history(
        SERIAL, floor, [record("completed")]
    )
    await manager.ledger.native.async_import_history(
        SERIAL, floor, [record("completed")]
    )
    state = manager.cadence.daily_limit_state(SERIAL, ROOM_ID, identity)
    assert state["completed_today"] == 0
    assert state["reason"] == "completion_history_unverified"
    assert (
        len(
            manager.repository.robot(SERIAL)["daily_room_completions"][ROOM_ID][
                "receipts"
            ]
        )
        == 1
    )


async def test_native_completion_with_unresolved_room_identity_is_held(
    hass, monkeypatch
):
    manager = memory_manager(hass)
    floor = _floor()
    identity = room_cadence_identity(floor, ROOM_ID)
    await manager.cadence.async_set_daily_limit(
        SERIAL, ROOM_ID, room_identity=identity, limit=1, require_current=lambda: True
    )
    now = dt_util.utcnow()
    session = CleaningSession(
        (now - timedelta(minutes=2)).isoformat(),
        now.isoformat(),
        120,
        ("Kitchen",),
        (),
        None,
        mode_results=(CleaningModeResult("Kitchen", "vacuum", "completed", 90),),
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.native_history.room_cadence_identity",
        MagicMock(side_effect=ValueError("map identity unavailable")),
    )
    await manager.ledger.native.async_import_history(
        SERIAL, floor, [CleaningSessionRecord(b"native", session)]
    )
    assert manager.cadence.daily_limit_state(SERIAL, ROOM_ID, identity)["reason"] == (
        "completion_history_unverified"
    )


async def test_native_completion_without_time_holds_then_expires(hass):
    manager = memory_manager(hass)
    floor = _floor()
    identity = room_cadence_identity(floor, ROOM_ID)
    await manager.cadence.async_set_daily_limit(
        SERIAL, ROOM_ID, room_identity=identity, limit=1, require_current=lambda: True
    )
    now = dt_util.utcnow()
    session = CleaningSession(
        now.isoformat(),
        None,
        None,
        ("Kitchen",),
        (),
        None,
        mode_results=(CleaningModeResult("Kitchen", "vacuum", "completed", 90),),
    )
    await manager.ledger.native.async_import_history(
        SERIAL, floor, [CleaningSessionRecord(b"unknown-time", session)]
    )
    robot = manager.repository.robot(SERIAL)
    assert manager.cadence.daily_limit_state(SERIAL, ROOM_ID, identity)["reason"] == (
        "completion_history_unverified"
    )
    assert (
        daily_room_limit.daily_state(
            robot, ROOM_ID, identity, now=now + timedelta(hours=73), timezone=UTC
        )["reached"]
        is False
    )


async def test_daily_limit_preserves_area_entries_in_mixed_plan(hass):
    from tests.plan_entry_support import (
        SERIAL as plan_serial,
    )
    from tests.plan_entry_support import (
        _area_entry,
        _manager,
        _room,
        _room_entry,
    )
    from tests.plan_entry_support import (
        _floor as plan_floor,
    )

    floor = plan_floor()
    manager = await _manager(hass, floor)
    room_id = "room-kitchen"
    identity = room_cadence_identity(floor, room_id)
    await manager.catalog.async_save_plan(
        plan_serial,
        "mixed",
        {
            "name": "Mixed",
            "rooms": [_room(room_id)],
            "entries": [_room_entry(room_id), _area_entry("rug")],
        },
    )
    await manager.cadence.async_set_daily_limit(
        plan_serial,
        room_id,
        room_identity=identity,
        limit=1,
        require_current=lambda: True,
    )
    now = dt_util.utcnow()
    daily_room_limit.record_completion(
        manager.repository.robot(plan_serial),
        room_id,
        identity,
        now.isoformat(),
        now=now,
    )
    preview = manager.planning.preview(
        plan_serial,
        {room.id: room.name for room in floor.rooms},
        "mixed",
        floor_plan=floor,
    )
    assert preview["rooms"] == []
    assert [entry["kind"] for entry in preview["entries"]] == ["area"]
    assert preview["daily_limit_held_rooms"][0]["room_id"] == room_id


async def test_untracked_vacuum_room_clean_is_refused_when_policy_enabled(hass):
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    floor = entry.runtime_data.session.floor.value
    room = floor.rooms[0]
    identity = room_cadence_identity(floor, room.id)
    await manager.cadence.async_set_daily_limit(
        "synthetic-serial",
        room.id,
        room_identity=identity,
        limit=2,
        require_current=lambda: True,
    )
    vacuum = MaticVacuum(entry)
    with pytest.raises(ServiceValidationError) as raised:
        await vacuum._commands.async_clean([room.id])
    assert raised.value.translation_key == "daily_room_limit_requires_managed"
    entry.runtime_data.session.client.async_start_coverage.assert_not_awaited()


async def test_direct_redo_and_reached_room_refuse_bypassing_daily_limit(hass):
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    floor = entry.runtime_data.session.floor.value
    room = floor.rooms[0]
    identity = room_cadence_identity(floor, room.id)
    serial = "synthetic-serial"
    await manager.cadence.async_set_daily_limit(
        serial, room.id, room_identity=identity, limit=1, require_current=lambda: True
    )
    now = dt_util.utcnow()
    daily_room_limit.record_completion(
        manager.repository.robot(serial), room.id, identity, now.isoformat(), now=now
    )
    vacuum = MaticVacuum(entry)
    with pytest.raises(ServiceValidationError) as redo:
        await vacuum.async_redo_last_clean()
    assert redo.value.translation_key == "daily_room_limit_requires_managed"
    with pytest.raises(ServiceValidationError) as clean:
        await vacuum._commands.async_clean([room.id])
    assert clean.value.translation_key == "daily_room_limit_reached"
    entry.runtime_data.session.client.async_start_coverage.assert_not_awaited()


async def test_direct_clean_refuses_when_room_identity_cannot_be_resolved(
    hass, monkeypatch
):
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    floor = entry.runtime_data.session.floor.value
    room = floor.rooms[0]
    await manager.cadence.async_set_daily_limit(
        "synthetic-serial",
        room.id,
        room_identity=room_cadence_identity(floor, room.id),
        limit=1,
        require_current=lambda: True,
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.robot_commands.room_cadence_identity",
        MagicMock(side_effect=ValueError("map identity unavailable")),
    )
    with pytest.raises(ServiceValidationError) as clean:
        await MaticVacuum(entry)._commands.async_clean([room.id])
    assert clean.value.translation_key == "daily_room_limit_reached"


async def test_redo_rechecks_daily_policy_after_loading_native_history(hass):
    # Idle: clean again starts only while the robot holds no task.
    entry = _entry(idle=True)
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    floor = entry.runtime_data.session.floor.value
    room = floor.rooms[0]
    now = dt_util.utcnow()
    session = CleaningSession(
        (now - timedelta(minutes=2)).isoformat(),
        now.isoformat(),
        120,
        (room.name,),
        (),
        None,
    )

    async def history(**_: object):
        await manager.cadence.async_set_daily_limit(
            "synthetic-serial",
            room.id,
            room_identity=room_cadence_identity(floor, room.id),
            limit=1,
            require_current=lambda: True,
        )
        return [CleaningSessionRecord(b"native", session)]

    client = entry.runtime_data.session.client
    client.async_get_cleaning_session_records = AsyncMock(side_effect=history)
    with pytest.raises(ServiceValidationError) as redo:
        await MaticVacuum(entry).async_redo_last_clean()
    assert redo.value.translation_key == "daily_room_limit_requires_managed"
    client.async_redo_clean.assert_not_awaited()


async def test_daily_policy_set_during_stop_wait_blocks_the_write(hass, monkeypatch):
    entry = _entry()
    manager = memory_manager(hass)
    entry.runtime_data.cleaning_plans = manager
    floor = entry.runtime_data.session.floor.value
    room = floor.rooms[0]
    identity = room_cadence_identity(floor, room.id)
    applied = False
    writes = []

    async def wait_for_stop(_commands, _serial):
        nonlocal applied
        if not applied:
            applied = True
            await manager.cadence.async_set_daily_limit(
                "synthetic-serial",
                room.id,
                room_identity=identity,
                limit=2,
                require_current=lambda: True,
            )

    async def start_coverage(*_args, require_current, **_kwargs):
        require_current()
        writes.append("sent")

    monkeypatch.setattr(RobotCommands, "async_ensure_stop_settled", wait_for_stop)
    entry.runtime_data.session.client.async_start_coverage = AsyncMock(
        side_effect=start_coverage
    )
    with pytest.raises(ServiceValidationError) as raised:
        await MaticVacuum(entry)._commands.async_clean([room.id])
    assert raised.value.translation_key == "daily_room_limit_requires_managed"
    assert writes == []


@pytest.mark.parametrize("limit", [True, 0, 101, "1"])
async def test_daily_limit_view_rejects_invalid_limit_without_writing(limit):
    floor = _floor()
    setter = AsyncMock()
    request_hass, _ = _daily_limit_runtime(floor, setter)
    response = await MaticDailyLimitView().post(
        _daily_limit_request(
            request_hass,
            {
                "room_id": ROOM_ID,
                "floor_token": plan_floor_token(floor),
                "limit": limit,
            },
        ),
        "entry",
    )
    assert response.status == HTTPStatus.BAD_REQUEST
    setter.assert_not_awaited()


@pytest.mark.parametrize(
    ("error", "status", "reason"),
    [
        (SharedRoomScheduleLockedError(), HTTPStatus.CONFLICT, "room_reserved"),
        (MetadataAdmissionClosedError(), HTTPStatus.CONFLICT, "runtime_unloading"),
        (plan_model.RoomMapChangedError(), HTTPStatus.CONFLICT, "map_rechecking"),
        (ValueError("bad value"), HTTPStatus.BAD_REQUEST, "invalid_request"),
    ],
)
async def test_daily_limit_view_reports_write_refusals(error, status, reason):
    floor = _floor()
    request_hass, _ = _daily_limit_runtime(floor, AsyncMock(side_effect=error))
    response = await MaticDailyLimitView().post(
        _daily_limit_request(
            request_hass,
            {"room_id": ROOM_ID, "floor_token": plan_floor_token(floor), "limit": 1},
        ),
        "entry",
    )
    assert response.status == status
    assert json.loads(response.body) == {"error": reason}


async def test_daily_limit_view_rejects_invalid_or_missing_requests():
    floor = _floor()
    request_hass, runtime = _daily_limit_runtime(floor, AsyncMock())
    body = {"room_id": ROOM_ID, "floor_token": plan_floor_token(floor), "limit": 1}
    view = MaticDailyLimitView()
    request_hass.config_entries.async_get_entry.return_value = None
    assert (
        await view.post(_daily_limit_request(request_hass, body), "entry")
    ).status == 404
    request_hass.config_entries.async_get_entry.return_value = SimpleNamespace(
        domain="matic_robot",
        state=ConfigEntryState.LOADED,
        entry_id="entry",
        runtime_data=runtime,
    )
    assert (
        await view.post(_daily_limit_request(request_hass, {}), "entry")
    ).status == 400
    request = _daily_limit_request(request_hass, body)
    request._read_bytes = b"invalid-json"
    assert (await view.post(request, "entry")).status == 400
    large = _daily_limit_request(request_hass, {"data": "x" * 5000})
    assert (await view.post(large, "entry")).status == 413
    response = await view.post(
        _daily_limit_request(request_hass, {**body, "room_id": "unknown"}), "entry"
    )
    assert json.loads(response.body) == {"error": "room_identity_unconfirmed"}


async def test_daily_limit_view_binds_write_to_live_floor_identity(monkeypatch):
    floor = _floor()
    identity = room_cadence_identity(floor, ROOM_ID)
    setter = AsyncMock(
        return_value={"limit": 2, "completed_today": 1, "reached": False}
    )
    request_hass, runtime = _daily_limit_runtime(floor, setter)
    token = plan_floor_token(floor)

    response = await MaticDailyLimitView().post(
        _daily_limit_request(
            request_hass,
            {"room_id": ROOM_ID, "floor_token": token, "limit": 2},
        ),
        "entry",
    )

    assert response.status == HTTPStatus.OK
    assert json.loads(response.body) == {
        "limit": 2,
        "completed_today": 1,
        "reached": False,
    }
    assert response.headers["Cache-Control"] == "private, no-store, max-age=0"
    setter.assert_awaited_once()
    assert setter.await_args.args == (SERIAL, ROOM_ID)
    assert setter.await_args.kwargs["room_identity"] == identity
    assert setter.await_args.kwargs["limit"] == 2
    assert setter.await_args.kwargs["require_current"]()
    monkeypatch.setattr(
        "custom_components.matic_robot.daily_limit_view.room_cadence_identity",
        MagicMock(side_effect=ValueError("room disappeared")),
    )
    assert not setter.await_args.kwargs["require_current"]()
    runtime.session.floor.value = replace(floor, mission_id=2)
    assert not setter.await_args.kwargs["require_current"]()


async def test_daily_limit_view_rejects_stale_and_unauthorized_writes():
    floor = _floor()
    setter = AsyncMock()
    request_hass, runtime = _daily_limit_runtime(floor, setter)
    body = {
        "room_id": ROOM_ID,
        "floor_token": plan_floor_token(floor),
        "limit": 3,
    }
    runtime.slam_map.floor_plan_is_current.return_value = False

    stale = await MaticDailyLimitView().post(
        _daily_limit_request(request_hass, body), "entry"
    )
    assert stale.status == HTTPStatus.CONFLICT
    assert json.loads(stale.body) == {"error": "map_rechecking"}
    setter.assert_not_awaited()

    with pytest.raises(Unauthorized):
        await MaticDailyLimitView().post(
            _daily_limit_request(request_hass, body, admin=False), "entry"
        )
    setter.assert_not_awaited()
