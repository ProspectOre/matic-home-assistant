"""Classify how a room ends from the robot's state and session identity."""

import asyncio
from unittest.mock import AsyncMock, patch

import pytest
from homeassistant.exceptions import ServiceValidationError

from custom_components.matic_robot.client.exceptions import MaticError
from custom_components.matic_robot.client.models import RobotActivity
from custom_components.matic_robot.managed_observation import (
    LegOutcomeObserver,
    _async_wait_for_robot_activity,
    async_active_session_state,
    async_wait_for_active_session_resolution,
    async_wait_with_native_identity,
)
from custom_components.matic_robot.managed_run import (
    PlanCancelledError,
    RobotConnectionLostError,
    RoomRunOutcome,
)
from tests.plans.fakes import OWNED_SESSION, plan_room
from tests.session_fakes import FakeRobot


async def async_wait_for_room_outcome(
    robot, room, cancel_event=None, *, initial_observed=False
) -> RoomRunOutcome:
    """The next outcome a fresh observer of a one-room leg reports."""
    observer = LegOutcomeObserver(
        robot, [room], room, initial_observed=initial_observed
    )
    try:
        outcome, _changed = await observer.next(cancel_event)
    finally:
        observer.close()
    return outcome


async def test_a_task_that_ends_in_place_is_not_a_completion_candidate(hass) -> None:
    """Ending in place is a stop; only a return can end a room normally.

    Live traces on firmware v172.12: a stopped task goes straight to ``idle``
    where it stood, while a finished one goes ``returning`` first.  The robot's
    own record calls both completed, so this transition is the only thing that
    distinguishes them.
    """
    robot = FakeRobot()
    room = plan_room("Kitchen", "room-kitchen")
    robot.show("cleaning", current_area="Kitchen")

    async def settle(state: str) -> None:
        await asyncio.sleep(0)
        robot.show(state, current_area="Kitchen")

    hass.async_create_task(settle("idle"), eager_start=True)
    assert (
        await async_wait_for_room_outcome(robot.port(), room)
        is RoomRunOutcome.STOPPED_IN_PLACE
    )

    robot.show("cleaning", current_area="Kitchen")
    hass.async_create_task(settle("returning"), eager_start=True)
    assert (
        await async_wait_for_room_outcome(robot.port(), room)
        is RoomRunOutcome.HANDOFF_CANDIDATE
    )

    robot.show("cleaning", current_area="Kitchen")
    hass.async_create_task(settle("docked"), eager_start=True)
    assert (
        await async_wait_for_room_outcome(robot.port(), room)
        is RoomRunOutcome.HANDOFF_CANDIDATE
    )


async def test_room_outcome_requires_target_evidence_and_classifies_recharge(
    hass,
) -> None:
    robot = FakeRobot()
    room = plan_room("Study", "room-study")
    robot.show("returning")
    assert (
        await async_wait_for_room_outcome(robot.port(), room)
        is RoomRunOutcome.INTERRUPTED
    )

    robot.show("returning", current_area="Study", low_charge=True)
    assert (
        await async_wait_for_room_outcome(robot.port(), room)
        is RoomRunOutcome.SUSPENDED
    )

    robot.show("paused", current_area="Study")
    assert (
        await async_wait_for_room_outcome(robot.port(), room) is RoomRunOutcome.PAUSED
    )

    robot.show("cleaning", current_area=None)
    waiting = asyncio.create_task(async_wait_for_room_outcome(robot.port(), room))
    await asyncio.sleep(0)
    robot.show("idle")
    assert await waiting is RoomRunOutcome.STOPPED_IN_PLACE

    robot.show("cleaning", current_area="room-study")
    waiting = asyncio.create_task(async_wait_for_room_outcome(robot.port(), room))
    await asyncio.sleep(0)
    robot.show("returning", previous_area="Study")
    robot.show("docked")
    assert await waiting is RoomRunOutcome.HANDOFF_CANDIDATE


async def test_room_outcome_propagates_errors_and_cancellation(hass) -> None:
    robot = FakeRobot()
    room = plan_room("Study", "room-study")
    robot.show("error")
    with pytest.raises(ServiceValidationError, match="reported an error"):
        await async_wait_for_room_outcome(robot.port(), room)

    robot.show("cleaning", current_area="Study")
    cancel = asyncio.Event()
    waiting = asyncio.create_task(
        async_wait_for_room_outcome(robot.port(), room, cancel)
    )
    await asyncio.sleep(0)
    cancel.set()
    with pytest.raises(PlanCancelledError):
        await waiting

    cancel.clear()
    robot.show("cleaning", current_area="Study")
    waiting = asyncio.create_task(
        async_wait_for_room_outcome(robot.port(), room, cancel)
    )
    await asyncio.sleep(0)
    robot.show("returning")
    assert await waiting is RoomRunOutcome.HANDOFF_CANDIDATE

    robot.show("cleaning", current_area="Study")
    stopped = asyncio.create_task(async_wait_for_room_outcome(robot.port(), room))
    await asyncio.sleep(0)
    robot.show("idle", current_area="Study")
    # Ending in place is a stop, never a finished room.
    assert await stopped is RoomRunOutcome.STOPPED_IN_PLACE


async def test_room_outcome_ignores_transit_through_other_mapped_rooms(hass) -> None:
    robot = FakeRobot()
    room = plan_room("Study", "room-study")
    robot.show("cleaning", current_area="Study")
    waiting = asyncio.create_task(async_wait_for_room_outcome(robot.port(), room))
    await asyncio.sleep(0)
    robot.show("cleaning", current_area=None)
    await asyncio.sleep(0)
    assert waiting.done() is False
    robot.show("cleaning", current_area="Hallway transit")
    await asyncio.sleep(0)
    assert waiting.done() is False
    robot.show("cleaning", current_area="the Kitchen")
    await asyncio.sleep(0)
    assert waiting.done() is False
    robot.show("docked", current_area="Kitchen")
    assert await waiting is RoomRunOutcome.HANDOFF_CANDIDATE


async def test_wait_handles_error_unavailable_transition_and_cancel(hass) -> None:
    robot = FakeRobot()
    robot.show("error")
    with pytest.raises(ServiceValidationError, match="error"):
        await _async_wait_for_robot_activity(robot.port(), {RobotActivity.CLEANING}, 10)

    robot.show("unavailable")
    waiting = asyncio.create_task(
        _async_wait_for_robot_activity(robot.port(), {RobotActivity.CLEANING}, 10)
    )
    await asyncio.sleep(0)
    robot.show("cleaning")
    assert await waiting is RobotActivity.CLEANING

    cancel = asyncio.Event()
    waiting = asyncio.create_task(
        _async_wait_for_robot_activity(robot.port(), {RobotActivity.DOCKED}, 10, cancel)
    )
    await asyncio.sleep(0)
    cancel.set()
    with pytest.raises(PlanCancelledError):
        await waiting

    room = plan_room("Study", "room-study")
    robot.show("cleaning", current_area="Kitchen")
    target_wait = asyncio.create_task(
        _async_wait_for_robot_activity(
            robot.port(), {RobotActivity.CLEANING}, 10, room=room
        )
    )
    await asyncio.sleep(0)
    assert target_wait.done() is False
    robot.show("cleaning", current_area=" The   Study ")
    assert await target_wait is RobotActivity.CLEANING


async def test_activity_wait_discards_a_robot_fault_when_cancellation_wins(
    hass,
) -> None:
    robot = FakeRobot()
    robot.show("idle")
    cancel = asyncio.Event()
    waiting = asyncio.create_task(
        _async_wait_for_robot_activity(robot.port(), {RobotActivity.DOCKED}, 10, cancel)
    )
    await asyncio.sleep(0)
    loop = asyncio.get_running_loop()
    previous_handler = loop.get_exception_handler()
    unhandled = []
    loop.set_exception_handler(lambda _loop, context: unhandled.append(context))
    try:
        cancel.set()
        robot.show("error")
        with pytest.raises(PlanCancelledError):
            await waiting
        del waiting
        await asyncio.sleep(0)
        assert not unhandled
    finally:
        loop.set_exception_handler(previous_handler)


async def test_active_session_readers_are_bounded_and_cancel_safe(hass) -> None:
    robot = FakeRobot()
    room = plan_room("Study", "room-study")
    with patch(
        "custom_components.matic_robot.managed_executor.asyncio.sleep", AsyncMock()
    ):
        assert (
            await async_active_session_state(AsyncMock(side_effect=[None, None, False]))
            is False
        )
        assert (
            await async_active_session_state(
                AsyncMock(side_effect=[MaticError("temporary"), False])
            )
            is False
        )

    robot.show("cleaning", current_area=room.name)
    assert (
        await async_wait_for_active_session_resolution(
            robot.port(session_identity=AsyncMock(return_value=OWNED_SESSION)),
            rooms=[room],
            expected_identity=OWNED_SESSION,
        )
        is True
    )
    robot.show("error")
    with pytest.raises(ServiceValidationError, match="reported an error"):
        await async_wait_for_active_session_resolution(
            robot.port(session_identity=AsyncMock(return_value=OWNED_SESSION)),
            rooms=[room],
            expected_identity=OWNED_SESSION,
        )

    robot.show("returning")
    with (
        patch(
            "custom_components.matic_robot.managed_executor.asyncio.sleep", AsyncMock()
        ),
        patch("custom_components.matic_robot.managed_run.RECONNECT_SECONDS", 0),
    ):
        with pytest.raises(RobotConnectionLostError):
            await async_wait_for_active_session_resolution(
                robot.port(session_identity=AsyncMock(return_value=None)),
                rooms=[room],
                expected_identity=OWNED_SESSION,
            )
        assert (
            await async_wait_for_active_session_resolution(
                robot.port(
                    session_identity=AsyncMock(
                        side_effect=[MaticError("temporary"), b""]
                    )
                ),
                rooms=[room],
                expected_identity=OWNED_SESSION,
            )
            is False
        )

    cancelled = asyncio.Event()
    cancelled.set()
    with pytest.raises(PlanCancelledError):
        await async_wait_for_active_session_resolution(
            robot.port(session_identity=AsyncMock(return_value=OWNED_SESSION)),
            cancelled,
            rooms=[room],
            expected_identity=OWNED_SESSION,
        )

    cancelled.clear()

    async def set_cancel() -> bytes:
        cancelled.set()
        return OWNED_SESSION

    with pytest.raises(PlanCancelledError):
        await async_wait_for_active_session_resolution(
            robot.port(session_identity=set_cancel),
            cancelled,
            rooms=[room],
            expected_identity=OWNED_SESSION,
        )

    with patch(
        "custom_components.matic_robot.managed_observation.ACTIVE_SESSION_UNKNOWN_RETRY_SECONDS",
        0,
    ):
        assert (
            await async_wait_for_active_session_resolution(
                robot.port(
                    session_identity=AsyncMock(side_effect=[OWNED_SESSION, b""])
                ),
                asyncio.Event(),
                rooms=[room],
                expected_identity=OWNED_SESSION,
            )
            is False
        )


async def test_a_stop_ends_the_wait_for_a_robot_that_isnt_answering(
    hass, monkeypatch
) -> None:
    """After the outcome settles only identity is awaited; a Stop still ends it."""
    monkeypatch.setattr(
        "custom_components.matic_robot.managed_observation.ACTIVE_SESSION_UNKNOWN_RETRY_SECONDS",
        0.01,
    )
    cancelled, read = asyncio.Event(), asyncio.Event()

    async def unanswered() -> None:
        read.set()

    async def handoff() -> RoomRunOutcome:
        return RoomRunOutcome.HANDOFF_CANDIDATE

    waiter = asyncio.create_task(
        async_wait_with_native_identity(
            handoff, unanswered, OWNED_SESSION, cancel_event=cancelled
        )
    )
    await asyncio.wait_for(read.wait(), 1)
    cancelled.set()
    # The next retry, far inside the two-minute reconnect window.
    with pytest.raises(PlanCancelledError):
        await asyncio.wait_for(waiter, 1.5)


@pytest.mark.parametrize("resumes_in_target", [True, False])
async def test_returning_through_another_room_does_not_resume_the_clean(
    monkeypatch, resumes_in_target
) -> None:
    """A cleaning pulse in transit must not consume the leg's return signal."""
    monkeypatch.setattr(
        "custom_components.matic_robot.managed_observation.ACTIVE_SESSION_UNKNOWN_RETRY_SECONDS",
        0,
    )
    robot = FakeRobot()
    room = plan_room("Study", "room-study")
    robot.show("cleaning", current_area="Hall")
    reads = 0

    async def identity():
        nonlocal reads
        reads += 1
        if reads == 2:
            if resumes_in_target:
                robot.show("cleaning", current_area=room.room_id)
            else:
                robot.show("docked")
        return OWNED_SESSION if resumes_in_target or reads == 1 else b""

    resumed = await asyncio.wait_for(
        async_wait_for_active_session_resolution(
            robot.port(session_identity=identity),
            rooms=[room],
            expected_identity=OWNED_SESSION,
        ),
        timeout=1,
    )
    assert resumed is resumes_in_target
    assert reads >= 2
