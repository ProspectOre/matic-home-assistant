"""Identify the managed session before and after each dispatch."""

import asyncio
from contextlib import nullcontext
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID

import pytest
from homeassistant.core import ServiceCall
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError

from custom_components.matic_robot.client.commands import UserCommand
from custom_components.matic_robot.client.exceptions import MaticError
from custom_components.matic_robot.managed_executor import async_execute_rooms
from custom_components.matic_robot.managed_leg import async_run_room_leg
from custom_components.matic_robot.managed_run import (
    PlanCancelledError,
)
from custom_components.matic_robot.plan_model import (
    CleaningRoom,
    plan_floor_token,
)
from custom_components.matic_robot.robot_commands import (
    RobotCommands,
)
from tests.plans.fakes import memory_manager
from tests.session_fakes import ORIGINAL, REPLACEMENT, ROOM, FakeRobot, run_step
from tests.wire_builders import _session_identity


@pytest.mark.parametrize("multi_room", [False, True])
async def test_started_task_with_unknown_identity_retires_without_stopping(
    hass, multi_room
):
    robot = FakeRobot()

    manager = memory_manager(hass)
    sender = AsyncMock()
    rooms = [ROOM]
    if multi_room:
        rooms.append(replace(ROOM, room_id="room-office", name="Office"))

    async def send_command(command):
        robot.show("cleaning", current_area=ROOM.name)

    robot.on_start = send_command
    call = ServiceCall(
        hass,
        "matic_robot",
        "run_selected_plan",
        {
            "plan_id": "test-plan",
            "start_timeout": 10,
            "completion_timeout": 10,
        },
    )
    with pytest.raises(ServiceValidationError):
        await async_run_room_leg(
            hass,
            call,
            manager,
            "vacuum.matic",
            "serial",
            rooms,
            robot.port(
                session_identity=AsyncMock(
                    side_effect=lambda: None if robot.started else b""
                )
            ),
            7,
            managed_user_command=sender,
            floor_token="floor",
            checkpoint_dispatch=AsyncMock(),
            advance=run_step,
        )
    sender.assert_not_awaited()
    assert manager.history.snapshot("serial")["active_plan"] is None


async def test_owned_start_binds_new_identity_before_activity_projection(hass):
    robot = FakeRobot()
    from custom_components.matic_robot.managed_observation import (
        async_wait_for_owned_start,
    )

    identity = _session_identity(UUID("22222222-2222-4222-8222-222222222222"))
    reader = AsyncMock(return_value=identity)
    bound = []
    robot.show("cleaning", current_area=ROOM.name)

    state = await async_wait_for_owned_start(
        robot.port(session_identity=reader), 1, None, ROOM, bound.append, b"", None
    )

    assert state == "cleaning"
    assert bound == [identity]


async def test_owned_start_wait_honors_cancellation_before_identity_read(hass):
    robot = FakeRobot()
    from custom_components.matic_robot.managed_observation import (
        async_wait_for_owned_start,
    )

    cancel_event = asyncio.Event()
    cancel_event.set()
    reader = AsyncMock(return_value=REPLACEMENT)

    with pytest.raises(PlanCancelledError):
        await async_wait_for_owned_start(
            robot.port(session_identity=reader),
            1,
            cancel_event,
            ROOM,
            lambda _: None,
            b"",
            None,
        )
    reader.assert_not_awaited()


@pytest.mark.parametrize("multi_room", [False, True])
@pytest.mark.parametrize(
    "dispatch_result", ["rejected", "unchanged", "new_task", "cancelled"]
)
async def test_existing_oem_task_is_not_adopted_by_a_managed_start(
    hass, multi_room, dispatch_result
):
    robot = FakeRobot()

    manager = memory_manager(hass)
    identity = ORIGINAL
    started, command_returned = asyncio.Event(), asyncio.Event()
    original_resume = manager.ledger.async_mark_resumed

    async def resume(*args):
        await original_resume(*args)
        started.set()

    manager.ledger.async_mark_resumed = resume
    robot.show("cleaning", current_area=ROOM.name)
    sender, history = AsyncMock(), AsyncMock(return_value=())
    commands = []

    async def dispatch(call):
        commands.append(call)
        nonlocal identity
        command_returned.set()
        if dispatch_result == "rejected":
            raise MaticError("command rejected")
        if dispatch_result == "new_task":
            identity = REPLACEMENT
        elif dispatch_result == "cancelled":
            identity = _session_identity(call.session_id)
            raise asyncio.CancelledError

    robot.on_start = dispatch
    rooms = [ROOM]
    if multi_room:
        rooms.append(replace(ROOM, room_id="room-office", name="Office"))
    call = ServiceCall(
        hass,
        "matic_robot",
        "run_selected_plan",
        {
            "plan_id": "test-plan",
            "start_timeout": 0.03,
            "completion_timeout": 10,
            "return_to_base": True,
        },
    )
    runner = asyncio.create_task(
        async_execute_rooms(
            hass,
            call,
            manager,
            "vacuum.matic",
            "serial",
            rooms,
            floor_token="floor",
            robot=robot.port(
                session_identity=AsyncMock(side_effect=lambda: identity),
                session_history=history,
            ),
            managed_user_command=sender,
        )
    )
    await asyncio.wait_for(command_returned.wait(), 1)
    if dispatch_result == "new_task":
        with pytest.raises(ServiceValidationError) as error:
            await runner
        assert error.value.translation_key == "room_taken_over"
        assert not started.is_set()
        sender.assert_not_awaited()
    elif dispatch_result == "cancelled":
        with pytest.raises(asyncio.CancelledError):
            await runner
        assert sender.await_count == 1
        assert sender.await_args.args[1] is UserCommand.STOP
    else:
        with pytest.raises(ServiceValidationError) as error:
            await runner
        assert error.value.translation_key == (
            "robot_command_failed"
            if dispatch_result == "rejected"
            else "room_taken_over"
        )
        assert not started.is_set()
        sender.assert_not_awaited()
    assert len(commands) == 1
    history.assert_not_awaited()  # A tracked start reads no baseline.
    assert all(
        value["runs"] == 0 and value["at"] is None
        for value in manager.history.snapshot("serial")[
            "last_completed_by_room"
        ].values()
    )
    assert manager.history.snapshot("serial")["active_plan"] is None
    assert not manager.control.lock("serial").locked()


@pytest.mark.parametrize("multi_room", [False, True])
async def test_unknown_pre_dispatch_identity_sends_no_cleaning_command(
    hass, multi_room
):
    robot = FakeRobot()

    manager = memory_manager(hass)
    command, sender = AsyncMock(), AsyncMock()
    robot.on_start = command
    rooms = [ROOM]
    if multi_room:
        rooms.append(replace(ROOM, room_id="room-office", name="Office"))
    call = ServiceCall(
        hass,
        "matic_robot",
        "run_selected_plan",
        {
            "plan_id": "test-plan",
            "start_timeout": 10,
            "completion_timeout": 10,
        },
    )
    with pytest.raises(ServiceValidationError) as error:
        await async_run_room_leg(
            hass,
            call,
            manager,
            "vacuum.matic",
            "serial",
            rooms,
            robot.port(session_identity=AsyncMock(return_value=None)),
            7,
            managed_user_command=sender,
            floor_token="floor",
            checkpoint_dispatch=AsyncMock(),
            advance=run_step,
        )
    assert error.value.translation_key == "room_not_sent_connection_lost"
    command.assert_not_awaited()
    sender.assert_not_awaited()


@pytest.mark.parametrize("transient", [None, MaticError("temporary read failure")])
@pytest.mark.parametrize("baseline", [b"", ORIGINAL])
async def test_dispatch_retries_a_transient_unknown_baseline(hass, transient, baseline):
    robot = FakeRobot()
    from custom_components.matic_robot.managed_dispatch import (
        async_dispatch_leg_command,
    )

    sent = []
    current_identity = None
    baseline_reads = iter((transient, baseline))

    async def send_command(command):
        nonlocal current_identity
        sent.append(command)
        current_identity = _session_identity(command.session_id)

    async def read_identity():
        if current_identity is not None:
            return current_identity
        value = next(baseline_reads)
        if isinstance(value, Exception):
            raise value
        return value

    robot.on_start = send_command
    reader = AsyncMock(side_effect=read_identity)
    identity_observed = []
    prepared = await async_dispatch_leg_command(
        robot.port(session_identity=reader),
        [ROOM],
        7,
        on_identity=identity_observed.append,
        floor_token="floor",
    )
    dispatch_session = sent[0].session_id
    assert prepared.native_identity_baseline == baseline
    assert prepared.native_identity == _session_identity(dispatch_session)
    assert identity_observed == [_session_identity(dispatch_session)]
    assert reader.await_count == 3


@pytest.mark.parametrize("transient_error", [MaticError, TimeoutError])
async def test_successful_dispatch_recovers_transient_post_dispatch_identity_read(
    hass, transient_error
):
    robot = FakeRobot()
    from custom_components.matic_robot.managed_dispatch import (
        async_dispatch_leg_command,
    )

    sent = []
    current_identity = b""
    failed_post_dispatch_read = False

    async def send_command(command):
        nonlocal current_identity
        sent.append(command)
        session_id = command.session_id
        current_identity = _session_identity(session_id)

    async def read_identity():
        nonlocal failed_post_dispatch_read
        if not sent:
            return b""
        if not failed_post_dispatch_read:
            failed_post_dispatch_read = True
            raise transient_error("synthetic transient post-dispatch read failure")
        return current_identity

    robot.on_start = send_command
    reader = AsyncMock(side_effect=read_identity)
    bound = []

    prepared = await async_dispatch_leg_command(
        robot.port(session_identity=reader),
        [ROOM],
        7,
        on_identity=bound.append,
        floor_token="floor",
    )

    expected_identity = _session_identity(sent[0].session_id)
    assert prepared.native_identity == expected_identity
    assert bound == [expected_identity]
    assert reader.await_count == 3


async def test_mixed_dispatch_rejects_replacement_during_vacuum_refresh(
    hass, monkeypatch
):
    robot = FakeRobot()
    from tests.entity_test_support import _entry

    manager = memory_manager(hass)
    session_id = UUID("77777777-7777-4777-8777-777777777777")
    monkeypatch.setattr(
        "custom_components.matic_robot.managed_dispatch.uuid4", lambda: session_id
    )
    current_identity = b""
    bound = []
    sender = AsyncMock()
    entry = _entry()
    entry.runtime_data.cleaning_plans = manager

    async def start_mixed_coverage(*_args, **kwargs):
        nonlocal current_identity
        current_identity = _session_identity(kwargs["session_id"])

    async def refresh_after_dispatch():
        nonlocal current_identity
        current_identity = REPLACEMENT

    entry.runtime_data.session.client.async_start_mixed_coverage = AsyncMock(
        side_effect=start_mixed_coverage
    )
    entry.runtime_data.session.heartbeat.async_request_refresh = AsyncMock(
        side_effect=refresh_after_dispatch
    )

    async def send_command(command):
        await RobotCommands(hass, entry, "vacuum.matic").async_start_plan_leg(command)

    async def read_identity():
        return current_identity

    robot.on_start = send_command
    rooms = [
        CleaningRoom("room-1", "Kitchen", "vacuum", "standard"),
        CleaningRoom("room-2", "Study", "mop", "quick"),
    ]
    motion_token = manager.control.begin_managed_motion("synthetic-serial")

    with pytest.raises(ServiceValidationError) as error:
        await async_run_room_leg(
            hass,
            ServiceCall(
                hass,
                "matic_robot",
                "run_selected_plan",
                {
                    "plan_id": "synthetic-plan",
                    "start_timeout": 10,
                    "completion_timeout": 10,
                },
            ),
            manager,
            "vacuum.matic",
            "synthetic-serial",
            rooms,
            robot.port(
                session_history=AsyncMock(return_value=()),
                session_identity=read_identity,
            ),
            motion_token,
            managed_user_command=sender,
            on_native_identity=bound.append,
            floor_token=plan_floor_token(entry.runtime_data.session.floor.value),
            checkpoint_dispatch=AsyncMock(),
            advance=run_step,
        )

    assert error.value.translation_key == "room_taken_over"
    client = entry.runtime_data.session.client
    client.async_start_mixed_coverage.assert_awaited_once()
    assert (
        client.async_start_mixed_coverage.await_args.kwargs["session_id"] == session_id
    )
    entry.runtime_data.session.heartbeat.async_request_refresh.assert_awaited_once()
    assert bound == [None]
    sender.assert_not_awaited()


async def test_unavailable_native_history_baseline_fails_before_start(hass):
    """A failed configured reader cannot authorize an unverifiable mission."""
    robot = FakeRobot()

    manager = SimpleNamespace(
        ledger=SimpleNamespace(
            native=SimpleNamespace(async_claim_session=AsyncMock()),
            async_mark_started=AsyncMock(return_value=False),
            async_mark_completed=AsyncMock(),
            async_mark_failed=AsyncMock(),
        ),
        control=SimpleNamespace(
            async_replace_managed_motion=AsyncMock(),
            cancellation_reason=MagicMock(return_value=None),
            managed_reconciliation=MagicMock(return_value=nullcontext(True)),
            managed_motion_is_current=MagicMock(return_value=True),
        ),
    )
    sent = []

    async def send_command(command):
        sent.append(command)

    robot.on_start = send_command
    events = []
    hass.bus.async_listen("matic_robot_room_failed", events.append)
    sender = AsyncMock()
    with pytest.raises(HomeAssistantError):
        await async_run_room_leg(
            hass,
            ServiceCall(
                hass,
                "matic_robot",
                "run_selected_plan",
                {
                    "plan_id": "synthetic-plan",
                    "start_timeout": 1,
                    "completion_timeout": 1,
                    "return_to_base": True,
                },
            ),
            manager,
            "vacuum.matic",
            "synthetic-serial",
            [ROOM],
            robot.port(
                session_history=AsyncMock(side_effect=MaticError("offline")),
                session_identity=robot.accepting,
            ),
            7,
            managed_user_command=sender,
            floor_token="floor",
            # Only a handoff reads history before a tracked start.
            expected_dispatch_history=frozenset(),
            checkpoint_dispatch=AsyncMock(),
            advance=run_step,
        )

    assert sent == []
    sender.assert_not_awaited()
    manager.ledger.async_mark_failed.assert_awaited_once()
    manager.ledger.async_mark_completed.assert_not_awaited()
    await hass.async_block_till_done()
    assert len(events) == 1
    assert events[0].data["reason_code"] == "native_history_baseline_unavailable"
    assert "cleaning history could not be read" in events[0].data["error"]
    assert "Try again before starting this plan" in events[0].data["error"]
    assert events[0].data["cause"] == "unknown"


@pytest.mark.parametrize("reported", ["command", "replacement", "double_cancel"])
async def test_cancelled_managed_dispatch_stops_only_its_exact_session(hass, reported):
    robot = FakeRobot()
    from custom_components.matic_robot.managed_executor import async_execute_rooms

    manager = memory_manager(hass)
    current_identity = b""
    transmitted = asyncio.Event()
    recovery_started = asyncio.Event()
    release_recovery = asyncio.Event()
    replacement_identity = _session_identity(
        UUID("55555555-5555-4555-8555-555555555555")
    )
    sent = []

    async def stalled_after_transmission(call):
        nonlocal current_identity
        session_id = call.session_id
        current_identity = (
            _session_identity(session_id)
            if reported in {"command", "double_cancel"}
            else replacement_identity
        )
        transmitted.set()
        await asyncio.Future()

    async def read_identity():
        if reported == "double_cancel" and transmitted.is_set():
            recovery_started.set()
            await release_recovery.wait()
        return current_identity

    async def send_managed_command(token, command):
        async with manager.control.managed_command("serial", token):
            sent.append(command)

    robot.show("cleaning", current_area=ROOM.name)
    robot.on_start = stalled_after_transmission
    runner = asyncio.create_task(
        async_execute_rooms(
            hass,
            ServiceCall(
                hass,
                "matic_robot",
                "run_selected_plan",
                {
                    "plan_id": "synthetic-plan",
                    "start_timeout": 1,
                    "completion_timeout": 1,
                    "return_to_base": True,
                },
            ),
            manager,
            "vacuum.matic",
            "serial",
            [ROOM],
            floor_token="floor",
            robot=robot.port(
                session_identity=read_identity,
                session_history=AsyncMock(return_value=()),
            ),
            managed_user_command=send_managed_command,
        )
    )
    await transmitted.wait()
    runner.cancel()
    if reported == "double_cancel":
        await recovery_started.wait()
        runner.cancel()
        release_recovery.set()
    with pytest.raises(asyncio.CancelledError):
        await runner
    assert sent == ([UserCommand.STOP] if reported == "command" else [])
