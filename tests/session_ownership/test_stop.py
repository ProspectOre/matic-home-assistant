"""Stop and dock only the session that Home Assistant owns."""

import asyncio
from dataclasses import replace
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
from homeassistant.core import ServiceCall
from homeassistant.exceptions import ServiceValidationError

import custom_components.matic_robot.managed_observation as managed_observation_module
from custom_components.matic_robot.client.commands import UserCommand
from custom_components.matic_robot.client.exceptions import MaticError
from custom_components.matic_robot.managed_executor import async_execute_rooms
from custom_components.matic_robot.managed_observation import (
    async_wait_for_owned_resume,
)
from custom_components.matic_robot.managed_run import (
    RobotConnectionLostError,
    RoomTakenOverError,
)
from custom_components.matic_robot.run_control import ManagedMotionReplacedError
from tests.plans.fakes import memory_manager
from tests.session_fakes import ORIGINAL, REPLACEMENT, ROOM, FakeRobot
from tests.wire_builders import _session_identity


@pytest.mark.parametrize("multi_room", [False, True])
@pytest.mark.parametrize("identity", [ORIGINAL, REPLACEMENT, None])
@pytest.mark.parametrize("suspension", ["paused", "low_charge"])
async def test_unload_cleanup_rechecks_native_owner_before_stop(
    hass, multi_room, identity, suspension
):
    robot = FakeRobot()

    manager = memory_manager(hass)
    started, suspended = asyncio.Event(), asyncio.Event()
    original_resume = manager.ledger.async_mark_resumed
    original_suspend = manager.ledger.async_mark_suspended

    async def resume(*args):
        await original_resume(*args)
        started.set()

    async def suspend(*args):
        await original_suspend(*args)
        suspended.set()

    manager.ledger.async_mark_resumed = resume
    manager.ledger.async_mark_suspended = suspend
    reader = AsyncMock(return_value=ORIGINAL)
    sender = AsyncMock()
    dispatched = []
    reader.side_effect = lambda: reader.return_value if dispatched else b""

    async def dispatch(call):
        dispatched.append(call)
        reader.return_value = _session_identity(call.session_id)
        robot.show("cleaning", current_area=ROOM.name)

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
            "start_timeout": 10,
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
            robot=robot.port(session_identity=reader),
            managed_user_command=sender,
        )
    )
    await asyncio.wait_for(started.wait(), 1)
    credit_before = manager.history.snapshot("serial")["last_completed_by_room"]
    robot.show(
        "paused" if suspension == "paused" else "returning",
        current_area=ROOM.name,
        low_charge=suspension == "low_charge",
    )
    await asyncio.wait_for(suspended.wait(), 1)
    # Replace the native session and unload before the next polling interval.
    reader.return_value = (
        _session_identity(dispatched[0].session_id)
        if identity == ORIGINAL
        else identity
    )
    await asyncio.wait_for(manager.control.async_cancel_and_wait("serial"), 1)
    await runner
    if identity == ORIGINAL:
        assert sender.await_count == 1
        assert sender.await_args.args[1] is UserCommand.STOP
    else:
        sender.assert_not_awaited()
        assert (
            manager.history.snapshot("serial")["native_reconciliation_pending"] is False
        )
    assert len(dispatched) == 1
    assert manager.history.snapshot("serial")["active_plan"] is None
    assert manager.history.snapshot("serial")["last_completed_by_room"] == credit_before
    assert not manager.control.lock("serial").locked()


@pytest.mark.parametrize("multi_room", [False, True])
@pytest.mark.parametrize("stale_state", ["docked", "cleaning"])
@pytest.mark.parametrize("final_identity", [ORIGINAL, REPLACEMENT, None, b""])
@pytest.mark.parametrize("transient_readback_error", [None, MaticError, TimeoutError])
async def test_start_timeout_stops_only_the_task_bound_before_ha_confirmation(
    hass, monkeypatch, multi_room, stale_state, final_identity, transient_readback_error
):
    robot = FakeRobot()

    manager = memory_manager(hass)
    sender, history = AsyncMock(), AsyncMock(return_value=())
    dispatched = []
    bound = asyncio.Event()
    identity_changed = asyncio.Event()
    expire_start = asyncio.Event()
    identity = ORIGINAL
    dispatched_identity = None
    reads = 0
    injected_transient = False

    async def unconfirmed_start(*args):
        await expire_start.wait()
        raise TimeoutError

    # Control expiry after the post-bind read instead of racing a 30 ms timer.
    monkeypatch.setattr(
        "custom_components.matic_robot.managed_observation._async_wait_for_robot_activity",
        unconfirmed_start,
    )
    monkeypatch.setattr(managed_observation_module, "SESSION_HISTORY_RETRY_SECONDS", 0)
    # Two empty reads show history was asked again; all 151 cost wall time.
    monkeypatch.setattr(managed_observation_module, "SESSION_HISTORY_ATTEMPTS", 2)

    async def read_identity():
        nonlocal reads, injected_transient
        if not dispatched:
            return b""
        if transient_readback_error is not None and not injected_transient:
            injected_transient = True
            raise transient_readback_error("synthetic transient readback failure")
        reads += 1
        if bound.is_set():
            await identity_changed.wait()
            expire_start.set()
        bound.set()
        return identity

    async def dispatch(call):
        nonlocal identity, dispatched_identity
        dispatched.append(call)
        dispatched_identity = _session_identity(call.session_id)
        identity = dispatched_identity
        # The native task accepted the command, but HA still has the old
        # activity or an unrelated room. Neither confirms the new start.
        robot.show(stale_state, current_area="Hallway")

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
            "start_timeout": 10,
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
            robot=robot.port(session_identity=read_identity, session_history=history),
            managed_user_command=sender,
        )
    )
    await asyncio.wait_for(bound.wait(), 1)
    identity = dispatched_identity if final_identity == ORIGINAL else final_identity
    identity_changed.set()
    with pytest.raises(ServiceValidationError) as error:
        await asyncio.wait_for(runner, 1)
    # An ended owned task is not a takeover: history is asked and finds no
    # verdict, so the room is interrupted without credit.
    ended = final_identity == b""
    assert error.value.translation_key == (
        "room_taken_over"
        if final_identity == REPLACEMENT
        else "room_interrupted"
        if final_identity == b""
        else "plan_start_timeout"
    )
    if final_identity == ORIGINAL:
        sender.assert_awaited_once()
        assert sender.await_args.args[1] is UserCommand.STOP
    else:
        sender.assert_not_awaited()
    assert len(dispatched) == 1
    if ended:
        assert history.await_count > 1
    else:
        history.assert_not_awaited()  # A tracked start reads no baseline.
    snapshot = manager.history.snapshot("serial")
    assert snapshot["active_plan"] is None
    assert not snapshot["last_completed_by_room"]
    assert snapshot["native_reconciliation_pending"] is False
    assert not manager.control.lock("serial").locked()


@pytest.mark.parametrize(
    "identity,allowed",
    [(b"", True), (ORIGINAL, True), (REPLACEMENT, False), (None, False)],
)
async def test_final_dock_cannot_interrupt_an_independent_native_task(
    hass, identity, allowed
):
    from custom_components.matic_robot.managed_dispatch import guard_native_commands

    manager = memory_manager(hass)
    token = manager.control.begin_managed_motion("serial")
    sender = AsyncMock()
    guarded = guard_native_commands(
        sender,
        manager,
        "serial",
        AsyncMock(return_value=identity),
        lambda: ORIGINAL,
        allow_ended_dock=True,
    )
    if allowed:
        await guarded(token, UserCommand.DOCK)
        sender.assert_awaited_once_with(token, UserCommand.DOCK)
    else:
        with pytest.raises(ManagedMotionReplacedError):
            await guarded(token, UserCommand.DOCK)
        sender.assert_not_awaited()


@pytest.mark.parametrize("phase", ["start", "resume", "return", "outcome"])
@pytest.mark.parametrize("after_transition", [REPLACEMENT, None, ORIGINAL])
async def test_state_transition_requires_a_new_identity_read(
    hass, phase, after_transition
):
    robot = FakeRobot()
    from custom_components.matic_robot.managed_observation import (
        async_wait_for_active_session_resolution,
        async_wait_for_owned_start,
        async_wait_with_native_identity,
    )

    read_started, release_read, transition = (
        asyncio.Event(),
        asyncio.Event(),
        asyncio.Event(),
    )
    reads = 0

    async def reader():
        nonlocal reads
        reads += 1
        if reads == 1:
            # This request captured the old identity before the state changed,
            # but its response arrives after the new cleaning state.
            read_started.set()
            await release_read.wait()
            return ORIGINAL
        return after_transition

    async def outcome():
        await transition.wait()
        return "transition"

    robot.show("docked", current_area=ROOM.name)
    if phase == "start":
        waiter = async_wait_for_owned_start(
            robot.port(session_identity=reader),
            10,
            None,
            ROOM,
            lambda _: None,
            b"",
            ORIGINAL,
        )
    elif phase == "resume":
        waiter = async_wait_for_owned_resume(
            robot.port(session_identity=reader), 10, None, ROOM, ORIGINAL
        )
    elif phase == "return":
        waiter = async_wait_for_active_session_resolution(
            robot.port(session_identity=reader), expected_identity=ORIGINAL
        )
    else:
        waiter = async_wait_with_native_identity(
            outcome, reader, ORIGINAL, cancel_event=None
        )
    task = asyncio.create_task(waiter)
    await asyncio.wait_for(read_started.wait(), 1)
    robot.show("cleaning", current_area=ROOM.name)
    transition.set()
    await hass.async_block_till_done()
    release_read.set()
    if after_transition == ORIGINAL:
        await asyncio.wait_for(task, 1)
    else:
        with pytest.raises(
            RoomTakenOverError if after_transition else RobotConnectionLostError
        ):
            await asyncio.wait_for(task, 1)
    assert reads >= 2


async def test_local_replacement_between_owner_read_and_stop_suppresses_stop(hass):
    from custom_components.matic_robot.managed_dispatch import guard_native_commands

    manager = memory_manager(hass)
    token = manager.control.begin_managed_motion("serial")
    expected_identity = _session_identity(UUID("66666666-6666-4666-8666-666666666666"))
    identity_read = asyncio.Event()
    release_identity = asyncio.Event()
    transmitted = []

    async def read_identity():
        identity_read.set()
        await release_identity.wait()
        return expected_identity

    async def send_command(command_token, command):
        async with manager.control.managed_command("serial", command_token):
            transmitted.append(command)

    guarded = guard_native_commands(
        send_command, manager, "serial", read_identity, lambda: expected_identity
    )
    assert guarded is not None
    stop = asyncio.create_task(guarded(token, UserCommand.STOP))
    await identity_read.wait()
    async with manager.control.external_motion("serial"):
        pass
    release_identity.set()
    with pytest.raises(ManagedMotionReplacedError):
        await stop
    assert transmitted == []
