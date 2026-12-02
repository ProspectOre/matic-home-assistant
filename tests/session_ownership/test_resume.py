"""Resuming a managed run requires the same robot session and target."""

import asyncio
from dataclasses import replace
from unittest.mock import AsyncMock

import pytest
from homeassistant.core import ServiceCall
from homeassistant.exceptions import ServiceValidationError

from custom_components.matic_robot.client.exceptions import MaticError
from custom_components.matic_robot.client.models import RobotActivity
from custom_components.matic_robot.managed_executor import async_execute_rooms
from custom_components.matic_robot.managed_observation import (
    async_wait_for_owned_resume,
)
from custom_components.matic_robot.managed_run import (
    PlanCancelledError,
    RobotConnectionLostError,
    RoomTakenOverError,
)
from tests.plans.fakes import memory_manager
from tests.session_fakes import ORIGINAL, REPLACEMENT, ROOM, FakeRobot
from tests.wire_builders import _session_identity


@pytest.mark.parametrize("multi_room", [False, True])
@pytest.mark.parametrize(
    "suspension,replacement",
    [
        (suspension, replacement)
        for suspension in ("low_charge", "paused", "returning", "cleaning")
        for replacement in (b"", REPLACEMENT, None, MaticError("offline"))
        # A cleared session during an ordinary return permits history
        # verification; its absence alone does not imply replacement.
        if not (suspension in ("returning", "cleaning") and replacement == b"")
    ],
)
async def test_lost_session_releases_plan_without_stop_credit_or_next_leg(
    hass, multi_room, replacement, suspension
):
    robot = FakeRobot()
    manager = memory_manager(hass)
    suspended = asyncio.Event()
    started = asyncio.Event()
    original_suspend = manager.ledger.async_mark_suspended
    original_resume = manager.ledger.async_mark_resumed

    async def suspend(*args):
        await original_suspend(*args)
        suspended.set()

    async def resume(*args):
        await original_resume(*args)
        started.set()

    manager.ledger.async_mark_suspended = suspend
    manager.ledger.async_mark_resumed = AsyncMock(side_effect=resume)
    identity = ORIGINAL
    returning = asyncio.Event()

    async def read_identity():
        if not dispatched:
            return b""
        current = robot.port().observed()
        if current is not None and current.activity is RobotActivity.RETURNING:
            returning.set()
        if isinstance(identity, Exception):
            raise identity
        return identity

    dispatched = []

    async def send_command(command):
        nonlocal identity
        dispatched.append(command)
        identity = _session_identity(command.session_id)
        robot.show("cleaning", current_area=ROOM.name)

    robot.on_start = send_command
    rooms = [ROOM]
    if multi_room:
        rooms.append(replace(ROOM, room_id="room-office", name="Office"))
    sender = AsyncMock()
    history = AsyncMock(return_value=())
    presence = AsyncMock(return_value=None)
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
            robot=robot.port(
                session_identity=read_identity,
                active_session=presence,
                session_history=history,
            ),
            managed_user_command=sender,
        )
    )
    await asyncio.wait_for(started.wait(), 1)
    credit_before = manager.history.snapshot("serial")["last_completed_by_room"]
    robot.show(
        "paused"
        if suspension == "paused"
        else ("cleaning" if suspension == "cleaning" else "returning"),
        current_area=ROOM.name,
        low_charge=suspension == "low_charge",
    )
    if suspension != "cleaning":
        await asyncio.wait_for(
            (returning if suspension == "returning" else suspended).wait(), 1
        )
    identity = replacement
    # Identical target room must not disguise an independent OEM mission.
    robot.show(
        "cleaning" if replacement else "docked",
        current_area=ROOM.name,
        low_charge=False,
    )
    with pytest.raises(ServiceValidationError) as error:
        await asyncio.wait_for(runner, 1)
    # A suspended task that ends is still the owned task, so it is interrupted
    # without credit. Only another task is a takeover; a robot that stops
    # answering is lost contact.
    assert error.value.translation_key == (
        "room_interrupted"
        if replacement == b""
        else "room_taken_over"
        if replacement == REPLACEMENT
        else "room_connection_lost"
    )
    assert len(dispatched) == 1
    sender.assert_not_awaited()
    presence.assert_not_awaited()
    history.assert_not_awaited()  # A tracked start reads no baseline; none credited.
    manager.ledger.async_mark_resumed.assert_awaited_once()
    snapshot = manager.history.snapshot("serial")
    assert snapshot["active_plan"] is None
    assert snapshot["last_completed_by_room"] == credit_before
    assert snapshot["native_reconciliation_pending"] is False
    assert not manager.control.lock("serial").locked()
    assert not manager.control.stop_pending("serial")
    assert ORIGINAL.decode() not in str(snapshot)
    assert REPLACEMENT.decode() not in str(snapshot)


async def test_same_session_resumes_only_after_cleaning_in_target_room(hass):
    robot = FakeRobot()
    robot.show("docked", current_area=ROOM.name)
    reader = AsyncMock(return_value=ORIGINAL)
    resumed = asyncio.create_task(
        async_wait_for_owned_resume(
            robot.port(session_identity=reader), 10, None, ROOM, ORIGINAL
        )
    )
    await asyncio.sleep(0.005)
    assert not resumed.done()
    robot.show("cleaning", current_area="Hallway")
    await asyncio.sleep(0.005)
    assert not resumed.done()
    robot.show("cleaning", current_area=ROOM.name)
    await asyncio.wait_for(resumed, 1)


async def test_unknown_read_at_resume_must_recover_identity_before_acceptance(hass):
    robot = FakeRobot()
    robot.show("cleaning", current_area=ROOM.name)
    reader = AsyncMock(side_effect=[None, MaticError("offline"), ORIGINAL])
    await async_wait_for_owned_resume(
        robot.port(session_identity=reader), 10, None, ROOM, ORIGINAL
    )
    assert reader.await_count == 3


@pytest.mark.parametrize(
    "expected,reader,error",
    [
        (None, AsyncMock(), RoomTakenOverError),
        (ORIGINAL, None, RobotConnectionLostError),
    ],
)
async def test_unknown_original_identity_cannot_resume(hass, expected, reader, error):
    robot = FakeRobot()
    with pytest.raises(error):
        await async_wait_for_owned_resume(
            robot.port(session_identity=reader), 10, None, ROOM, expected
        )


@pytest.mark.parametrize("cancel_first", [False, True])
async def test_resume_wait_honors_cancellation(hass, cancel_first):
    robot = FakeRobot()
    robot.show("docked")
    cancel = asyncio.Event()
    if cancel_first:
        cancel.set()
    resumed = asyncio.create_task(
        async_wait_for_owned_resume(
            robot.port(session_identity=AsyncMock(return_value=ORIGINAL)),
            10,
            cancel,
            ROOM,
            ORIGINAL,
        )
    )
    await asyncio.sleep(0.005)
    cancel.set()
    with pytest.raises(PlanCancelledError):
        await resumed


async def test_resume_wait_propagates_robot_error_and_cleans_listener(hass):
    robot = FakeRobot()
    robot.show("error")
    with pytest.raises(ServiceValidationError):
        await async_wait_for_owned_resume(
            robot.port(session_identity=AsyncMock(return_value=ORIGINAL)),
            10,
            None,
            ROOM,
            ORIGINAL,
        )


@pytest.mark.parametrize("identity, expected_result", [(ORIGINAL, True), (b"", False)])
async def test_returning_session_checks_identity_before_accepting_cleaning(
    hass, identity, expected_result
):
    robot = FakeRobot()
    from custom_components.matic_robot.managed_observation import (
        async_wait_for_active_session_resolution,
    )

    robot.show("cleaning", current_area=ROOM.name)
    presence = AsyncMock(return_value=True)
    assert (
        await async_wait_for_active_session_resolution(
            robot.port(
                active_session=presence,
                session_identity=AsyncMock(return_value=identity),
            ),
            expected_identity=ORIGINAL,
        )
        is expected_result
    )
    presence.assert_not_awaited()


@pytest.mark.parametrize(
    "identity,error",
    [(REPLACEMENT, RoomTakenOverError), (None, RobotConnectionLostError)],
)
async def test_returning_session_replacement_or_unknown_cannot_resume(
    hass, identity, error
):
    robot = FakeRobot()
    from custom_components.matic_robot.managed_observation import (
        async_wait_for_active_session_resolution,
    )

    robot.show("cleaning", current_area=ROOM.name)
    with pytest.raises(error):
        await async_wait_for_active_session_resolution(
            robot.port(session_identity=AsyncMock(return_value=identity)),
            expected_identity=ORIGINAL,
        )
