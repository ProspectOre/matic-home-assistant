"""Observe pause, return and completion across concurrent persistence."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from homeassistant.core import ServiceCall
from homeassistant.exceptions import ServiceValidationError
from homeassistant.util import dt as dt_util

import custom_components.matic_robot.managed_observation as managed_observation_module
from custom_components.matic_robot.client.models import RobotActivity
from custom_components.matic_robot.managed_leg import async_run_room_leg
from custom_components.matic_robot.managed_observation import (
    LegOutcomeObserver,
    async_wait_for_owned_resume,
)
from custom_components.matic_robot.managed_run import (
    PlanCancelledError,
    PreparedRoomDispatch,
    RoomInterruptedError,
    RoomRunOutcome,
    RoomTakenOverError,
)
from custom_components.matic_robot.plan_model import (
    CleaningRoom,
)
from custom_components.matic_robot.plans import CleaningPlanManager
from tests.session_fakes import ORIGINAL, REPLACEMENT, ROOM, FakeRobot, run_step


async def _wait_forever(*_args, **_kwargs):
    await asyncio.Event().wait()


@pytest.mark.parametrize(
    ("start_state", "transitions", "suspended_outcome"),
    [
        ("paused", ("cleaning", "returning"), None),
        (
            "cleaning",
            ("returning", "cleaning", "returning"),
            RoomRunOutcome.SUSPENDED,
        ),
    ],
)
async def test_owned_resume_uses_observed_resume_when_terminal_arrives_during_save(
    hass, monkeypatch, start_state, transitions, suspended_outcome
):
    """A pause/resume/return burst during persistence must not strand the run."""

    robot = FakeRobot()
    robot.show(start_state, current_area=ROOM.name)
    observer = LegOutcomeObserver(
        robot.port(), [ROOM], ROOM, initial_observed=True, suppress_pause=True
    )
    try:
        # This burst can happen while a Store write is awaited. By the time
        # resume waiting starts, the latest state is terminal again.
        for index, state in enumerate(transitions):
            robot.show(
                state,
                current_area=ROOM.name,
                low_charge=index == 0 and suspended_outcome is not None,
            )
        await hass.async_block_till_done()

        monkeypatch.setattr(
            managed_observation_module, "_async_wait_for_robot_activity", _wait_forever
        )
        if suspended_outcome is not None:
            assert (await observer.next())[0] is suspended_outcome
        await asyncio.wait_for(
            async_wait_for_owned_resume(
                robot.port(session_identity=AsyncMock(return_value=ORIGINAL)),
                1,
                None,
                ROOM,
                ORIGINAL,
                resume_event=observer.resume_event,
            ),
            1,
        )
        outcome, changed = await observer.next()
        assert outcome is RoomRunOutcome.HANDOFF_CANDIDATE
        assert changed is None
    finally:
        observer.close()


async def test_leg_outcome_observer_overflow_fails_closed_and_close_is_idempotent(hass):
    robot = FakeRobot()
    observer = LegOutcomeObserver(robot.port(), [ROOM], ROOM, initial_observed=True)
    boundary = (RoomRunOutcome.ROOM_CHANGED, ROOM)
    try:
        for _ in range(observer._queue.maxsize):
            observer._enqueue(boundary)
        observer._enqueue(boundary)
        assert observer._overflowed
        with pytest.raises(RoomInterruptedError, match="bounded leg queue"):
            await observer.next()

        observer.close()
        observer._enqueue(boundary)
        assert observer._queue.qsize() == observer._queue.maxsize
        observer.close()
    finally:
        observer.close()


@pytest.mark.parametrize("current_area", ["Hall", None])
async def test_unmatched_cleaning_does_not_resume_an_observed_pause(hass, current_area):
    robot = FakeRobot()
    observer = LegOutcomeObserver(robot.port(), [ROOM], ROOM, initial_observed=True)
    try:
        robot.show("cleaning", current_area=ROOM.name)
        robot.show("paused", current_area=ROOM.name)
        await hass.async_block_till_done()
        assert (await observer.next())[0] is RoomRunOutcome.PAUSED

        resume = asyncio.create_task(
            async_wait_for_owned_resume(
                robot.port(session_identity=AsyncMock(return_value=ORIGINAL)),
                1,
                None,
                ROOM,
                ORIGINAL,
                resume_event=observer.resume_event,
            )
        )
        robot.show("cleaning", current_area=current_area)
        await hass.async_block_till_done()
        await asyncio.sleep(0)
        assert not observer.resume_event.is_set()
        assert not resume.done()

        robot.show("cleaning", current_area=ROOM.name)
        await hass.async_block_till_done()
        await asyncio.wait_for(resume, 1)
        assert observer.resume_event.is_set()
    finally:
        observer.close()


async def test_suspended_leg_reports_an_ordinary_return_only_once(hass):
    robot = FakeRobot()
    robot.show("returning")
    observer = LegOutcomeObserver(
        robot.port(), [ROOM], ROOM, initial_observed=True, initial_suspended=True
    )
    try:
        assert (await observer.next())[0] is RoomRunOutcome.HANDOFF_CANDIDATE
        robot.show("idle")
        robot.show("idle")
        robot.show("cleaning", current_area=ROOM.name)
        robot.show("idle")
        await hass.async_block_till_done()
        assert (await observer.next())[0] is RoomRunOutcome.STOPPED_IN_PLACE
        assert observer._queue.empty()
    finally:
        observer.close()


async def test_repeated_error_updates_preserve_first_robot_error_after_returning(hass):
    robot = FakeRobot()
    observer = LegOutcomeObserver(robot.port(), [ROOM], ROOM, initial_observed=True)
    try:
        robot.show("cleaning", current_area=ROOM.name)
        robot.show("returning", current_area=ROOM.name)
        boundary = (RoomRunOutcome.ROOM_CHANGED, ROOM)
        for _ in range(observer._queue.maxsize + 1):
            observer._enqueue(boundary)
        assert observer._overflowed
        for code in range(8):
            robot.show("error", error_code=code)
        await hass.async_block_till_done()

        assert not observer._overflowed
        assert observer._queue.qsize() == 1
        with pytest.raises(ServiceValidationError) as error:
            await observer.next()
        assert error.value.translation_key == "robot_error"
    finally:
        observer.close()


async def test_robot_error_wakes_waiter_and_simultaneous_cancel_wins(hass, monkeypatch):
    robot = FakeRobot()
    observer = LegOutcomeObserver(robot.port(), [ROOM], ROOM, initial_observed=True)
    try:
        waiter = asyncio.create_task(observer.next())
        await asyncio.sleep(0)
        robot.show("error")
        await hass.async_block_till_done()
        with pytest.raises(ServiceValidationError) as error:
            await asyncio.wait_for(waiter, 1)
        assert error.value.translation_key == "robot_error"

        observer.close()
        robot.show("idle")
        await hass.async_block_till_done()
        observer = LegOutcomeObserver(
            robot.port(), [ROOM], ROOM, initial_observed=True, classify_current=False
        )
        robot.show("paused", current_area=ROOM.name)
        await hass.async_block_till_done()
        cancel_event = asyncio.Event()
        original_gather = asyncio.gather

        def cancel_during_cleanup(*awaitables, **kwargs):
            def cancel_and_fault() -> None:
                cancel_event.set()
                robot.show("error", error_code=2)

            asyncio.get_running_loop().call_soon(cancel_and_fault)
            return original_gather(*awaitables, **kwargs)

        monkeypatch.setattr(asyncio, "gather", cancel_during_cleanup)
        waiter = asyncio.create_task(observer.next(cancel_event))
        await asyncio.sleep(0)
        with pytest.raises(PlanCancelledError):
            await asyncio.wait_for(waiter, 1)
        await hass.async_block_till_done()
        assert observer._fault is not None
    finally:
        observer.close()


async def test_repeated_pause_during_suspension_save_does_not_leave_stale_pause(
    hass, monkeypatch
):
    """A store await must not queue a duplicate PAUSED ahead of terminal state."""

    robot = FakeRobot()
    robot.show("cleaning", current_area=ROOM.name)
    observer = LegOutcomeObserver(robot.port(), [ROOM], ROOM, initial_observed=True)
    save_started, allow_save = asyncio.Event(), asyncio.Event()
    block_saves = False

    async def persist(data):
        if block_saves:
            assert data["robots"]["serial"]["active_plan"]["status"] == "suspended"
            save_started.set()
            await allow_save.wait()

    manager = CleaningPlanManager(hass)
    manager.repository.store = SimpleNamespace(
        async_save=AsyncMock(side_effect=persist)
    )
    await manager.ledger.async_mark_started("serial", "test-plan", ROOM)

    try:
        robot.show("paused", current_area=ROOM.name)
        await hass.async_block_till_done()
        assert (await observer.next())[0] is RoomRunOutcome.PAUSED

        block_saves = True
        persist_task = asyncio.create_task(
            manager.ledger.async_mark_suspended("serial", "test-plan", ROOM, "paused")
        )
        await save_started.wait()
        robot.show("paused", current_area=ROOM.name, battery=21)
        robot.show("cleaning", current_area=ROOM.name)
        robot.show("paused", current_area=ROOM.name, battery=20)
        robot.show("cleaning", current_area=ROOM.name)
        robot.show("returning", current_area=ROOM.name)
        await hass.async_block_till_done()
        allow_save.set()
        await persist_task

        monkeypatch.setattr(
            managed_observation_module, "_async_wait_for_robot_activity", _wait_forever
        )
        await async_wait_for_owned_resume(
            robot.port(session_identity=AsyncMock(return_value=ORIGINAL)),
            1,
            None,
            ROOM,
            ORIGINAL,
            resume_event=observer.resume_event,
        )
        observer.resume_after_initial_pause()
        assert (await observer.next())[0] is RoomRunOutcome.PAUSED
        await manager.ledger.async_mark_suspended("serial", "test-plan", ROOM, "paused")
        await asyncio.wait_for(
            async_wait_for_owned_resume(
                robot.port(session_identity=AsyncMock(return_value=ORIGINAL)),
                1,
                None,
                ROOM,
                ORIGINAL,
                resume_event=observer.resume_event,
            ),
            0.05,
        )
        observer.resume_after_initial_pause()
        outcome, changed = await observer.next()
        assert outcome is RoomRunOutcome.HANDOFF_CANDIDATE
        assert changed is None

        robot.show("cleaning", current_area=ROOM.name)
        await hass.async_block_till_done()
        robot.show("paused", current_area=ROOM.name)
        await hass.async_block_till_done()
        assert (await observer.next())[0] is RoomRunOutcome.PAUSED
    finally:
        allow_save.set()
        observer.close()


async def test_resume_from_initial_pause_does_not_suppress_a_second_pause(
    hass, monkeypatch
):
    """Initial pause suppression ends at its observed cleaning transition."""

    robot = FakeRobot()
    robot.show("paused", current_area=ROOM.name)
    observer = LegOutcomeObserver(
        robot.port(), [ROOM], ROOM, initial_observed=True, suppress_pause=True
    )
    save_started, allow_save = asyncio.Event(), asyncio.Event()
    block_saves = False

    async def persist(data):
        if block_saves:
            assert data["robots"]["serial"]["active_plan"]["status"] == "suspended"
            save_started.set()
            await allow_save.wait()

    manager = CleaningPlanManager(hass)
    manager.repository.store = SimpleNamespace(
        async_save=AsyncMock(side_effect=persist)
    )
    await manager.ledger.async_mark_started("serial", "test-plan", ROOM)

    try:
        block_saves = True
        persist_task = asyncio.create_task(
            manager.ledger.async_mark_suspended("serial", "test-plan", ROOM, "paused")
        )
        await save_started.wait()
        robot.show("cleaning", current_area=ROOM.name)
        robot.show("paused", current_area=ROOM.name, battery=21)
        robot.show("cleaning", current_area=ROOM.name)
        robot.show("returning", current_area=ROOM.name)
        await hass.async_block_till_done()
        allow_save.set()
        await persist_task

        monkeypatch.setattr(
            managed_observation_module, "_async_wait_for_robot_activity", _wait_forever
        )
        await async_wait_for_owned_resume(
            robot.port(session_identity=AsyncMock(return_value=ORIGINAL)),
            1,
            None,
            ROOM,
            ORIGINAL,
            resume_event=observer.resume_event,
        )
        observer.resume_after_initial_pause()
        assert (await observer.next())[0] is RoomRunOutcome.PAUSED
        await manager.ledger.async_mark_suspended("serial", "test-plan", ROOM, "paused")
        await async_wait_for_owned_resume(
            robot.port(session_identity=AsyncMock(return_value=ORIGINAL)),
            1,
            None,
            ROOM,
            ORIGINAL,
            resume_event=observer.resume_event,
        )
        observer.resume_after_initial_pause()
        outcome, changed = await observer.next()
        assert outcome is RoomRunOutcome.HANDOFF_CANDIDATE
        assert changed is None
    finally:
        allow_save.set()
        observer.close()


@pytest.mark.parametrize("scenario", ["normal", "initial_paused", "low_charge"])
async def test_leg_preserves_two_pause_resume_episodes_during_first_store_wait(
    hass, monkeypatch, scenario
):
    """The executor must consume each observed pause with its own resume proof."""

    robot = FakeRobot()
    rooms = [ROOM, CleaningRoom("room-office", "Office", "vacuum", "standard")]
    robot.show(
        "paused"
        if scenario == "initial_paused"
        else "returning"
        if scenario == "low_charge"
        else "cleaning",
        current_area=ROOM.name,
        low_charge=scenario == "low_charge",
    )
    save_started, allow_save = asyncio.Event(), asyncio.Event()
    store_saves = []

    async def persist(data):
        active = data["robots"]["serial"].get("active_plan")
        status = active.get("status") if isinstance(active, dict) else None
        store_saves.append(status)
        if status == "suspended" and not allow_save.is_set():
            save_started.set()
            await allow_save.wait()

    manager = CleaningPlanManager(hass)
    manager.repository.store = SimpleNamespace(
        async_save=AsyncMock(side_effect=persist)
    )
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

    async def owned_start(*args, **_kwargs):
        args[4](ORIGINAL)
        return (
            RobotActivity.PAUSED
            if scenario == "initial_paused"
            else RobotActivity.CLEANING
        )

    async def state_burst():
        if scenario == "normal":
            robot.show("paused", current_area=ROOM.name)
            await hass.async_block_till_done()
            await save_started.wait()
            robot.show("paused", current_area=ROOM.name, battery=21)
            robot.show("cleaning", current_area=ROOM.name)
            robot.show("paused", current_area=ROOM.name, battery=20)
            robot.show("cleaning", current_area=ROOM.name)
        elif scenario == "initial_paused":
            await save_started.wait()
            robot.show("cleaning", current_area=ROOM.name)
            robot.show("paused", current_area=ROOM.name, battery=21)
            robot.show("cleaning", current_area=ROOM.name)
        else:
            await save_started.wait()
            robot.show("cleaning", current_area=ROOM.name)
            robot.show("returning", current_area=ROOM.name, low_charge=True)
            robot.show("cleaning", current_area=ROOM.name)
        robot.show("returning", current_area=ROOM.name)
        await hass.async_block_till_done()
        allow_save.set()

    monkeypatch.setattr(
        managed_observation_module, "async_wait_for_owned_start", owned_start
    )
    monkeypatch.setattr(
        managed_observation_module,
        "async_wait_for_active_session_resolution",
        AsyncMock(return_value=False),
    )
    hass.async_create_task(state_burst())
    completed = await asyncio.wait_for(
        async_run_room_leg(
            hass,
            call,
            manager,
            "vacuum.matic",
            "serial",
            rooms,
            robot.port(session_identity=AsyncMock(return_value=ORIGINAL)),
            7,
            prepared_dispatch=PreparedRoomDispatch(
                tuple(rooms),
                None,
                dt_util.utcnow(),
                native_identity_baseline=b"previous",
                native_identity=ORIGINAL,
            ),
            recovered_suspend_reason="low_charge" if scenario == "low_charge" else None,
            floor_token="floor",
            checkpoint_dispatch=AsyncMock(),
            advance=run_step,
        ),
        2,
    )
    assert not completed
    assert store_saves.count("suspended") == 2
    assert manager.history.snapshot("serial")["active_plan"] is None


async def test_return_does_not_accept_an_ended_read_from_before_new_cleaning(hass):
    robot = FakeRobot()
    from custom_components.matic_robot.managed_observation import (
        async_wait_for_active_session_resolution,
    )

    read_started, release_read = asyncio.Event(), asyncio.Event()
    reads = 0

    async def reader():
        nonlocal reads
        reads += 1
        if reads == 1:
            read_started.set()
            await release_read.wait()
            return b""
        return REPLACEMENT

    robot.show("returning")
    task = asyncio.create_task(
        async_wait_for_active_session_resolution(
            robot.port(session_identity=reader), expected_identity=ORIGINAL
        )
    )
    await asyncio.wait_for(read_started.wait(), 1)
    robot.show("cleaning", current_area=ROOM.name)
    release_read.set()
    with pytest.raises(RoomTakenOverError):
        await asyncio.wait_for(task, 1)
    assert reads == 2
