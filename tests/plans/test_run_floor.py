"""Native missions keep running while HA verifies the selected map again."""

import asyncio
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from homeassistant.exceptions import ServiceValidationError

from custom_components.matic_robot.client.models import FloorPlan, Room
from custom_components.matic_robot.managed_executor import PlanRun, async_execute_rooms
from custom_components.matic_robot.managed_run import PlanCancelledError
from custom_components.matic_robot.plan_model import plan_floor_token
from custom_components.matic_robot.plans import CleaningPlanManager
from custom_components.matic_robot.run_floor import RunFloor, async_wait_for_run_floor
from custom_components.matic_robot.slam_map_store import SlamMapStore
from custom_components.matic_robot.stores import Store
from tests.plans.fakes import leg_record, plan_room, run_plan_call
from tests.session_fakes import FakeRobot
from tests.test_slam_map import synthetic_slam_entry, synthetic_structure_entry


async def floor_guard(hass):
    store = SlamMapStore(hass, "run-floor")
    store.set_expected_mission_id(1)
    await store.async_add(synthetic_slam_entry(mission_id=1))
    await store.async_add_structure(synthetic_structure_entry(mission_id=1))
    rooms = [plan_room("Office", "office"), plan_room("Kitchen", "kitchen")]
    floor = FloorPlan(
        1,
        "test",
        b"test",
        tuple(
            Room(r.room_id, r.name, r.room_id, r.room_id.encode(), ()) for r in rooms
        ),
    )
    runtime = SimpleNamespace(
        slam_map=store, session=SimpleNamespace(floor=Store(floor))
    )
    return RunFloor(
        SimpleNamespace(runtime_data=runtime), plan_floor_token(floor), rooms
    ), store


@pytest.mark.parametrize("stop", [False, True])
async def test_native_run_crosses_map_gap_without_redispatch(hass, stop):
    guard, store = await floor_guard(hass)
    waiting = observe_wait(store)
    manager = CleaningPlanManager(hass)
    await manager.async_load()
    robot = FakeRobot()
    sender = AsyncMock()
    port_stop = AsyncMock()

    async def start(command):
        robot.show("cleaning", current_area="Office")

        async def clean():
            await asyncio.sleep(0)
            await store.async_add(synthetic_slam_entry(mission_id=2))
            robot.show("cleaning", current_area="Kitchen")
            await asyncio.sleep(0)
            robot.show("returning", current_area="Kitchen", low_charge=False)

        hass.async_create_task(clean())

    robot.on_start = start

    async def history(**kwargs):
        if not robot.started:
            return ()
        names = ("Office", "Kitchen")
        return (leg_record(names, names, key=robot.history_key()),)

    run = asyncio.create_task(
        async_execute_rooms(
            hass,
            run_plan_call(hass),
            manager,
            "vacuum.test",
            "serial",
            guard.rooms,
            robot=robot.port(
                session_history=history,
                session_identity=robot.accepting,
                stop_mission=port_stop,
            ),
            managed_user_command=sender,
            floor_token=guard.token,
            floor_is_current=guard,
        )
    )
    async with asyncio.timeout(3):
        await waiting.wait()
        assert not run.done() and not guard()
        assert len(robot.started) == 1
        if stop:
            manager.control.mark_managed_stop("serial")
            manager.control.cancellation_event("serial").set()
        else:
            store._missions.relax_before(float("inf"))
            await store.async_add(synthetic_slam_entry(mission_id=1))
            assert not guard()
            await store.async_add_structure(synthetic_structure_entry(mission_id=1))
        await run
    last = manager.history.snapshot("serial")["last_run"]
    assert last["outcome"] == ("cancelled" if stop else "completed")
    assert last["completed_room_count"] == (0 if stop else 2)
    assert not last.get("recovery_checkpoint")
    assert len(robot.started) == 1
    sender.assert_not_awaited()
    port_stop.assert_not_awaited()
    assert not store._listeners
    await store.async_shutdown()


@pytest.mark.parametrize("event", ["timeout", "stop", "changed", "missing", "rename"])
async def test_run_floor_never_assumes_success(hass, monkeypatch, event):
    guard, store = await floor_guard(hass)
    await store.async_add(synthetic_slam_entry(mission_id=2))
    cancel = asyncio.Event()
    floor = guard.entry.runtime_data.session.floor
    if event == "timeout":
        monkeypatch.setattr(
            "custom_components.matic_robot.run_floor.FLOOR_RECOVERY_SECONDS", 0
        )
    elif event == "stop":
        hass.loop.call_soon(cancel.set)
    elif event == "changed":
        floor.value = replace(floor.value, mission_id=2)
    elif event == "missing":
        floor.value = None
    else:
        floor.value = replace(
            floor.value,
            rooms=tuple(replace(r, name="Other") for r in floor.value.rooms),
        )
    async with asyncio.timeout(1):
        if event == "stop":
            with pytest.raises(PlanCancelledError):
                await async_wait_for_run_floor(guard, cancel)
        else:
            await async_wait_for_run_floor(guard, cancel)
    assert not guard() and not store._listeners
    await store.async_shutdown()


def observe_wait(store):
    waiting = asyncio.Event()
    subscribe = store.async_add_listener

    def listen(callback):
        waiting.set()
        return subscribe(callback)

    store.async_add_listener = listen
    return waiting


async def test_new_leg_waits_for_both_layers_then_rechecks_ownership(hass):
    guard, store = await floor_guard(hass)
    await store.async_add(synthetic_slam_entry(mission_id=2))
    waiting = observe_wait(store)
    run = SimpleNamespace(
        robot=FakeRobot().port(),
        recovered_dispatch=None,
        floor_is_current=guard,
        cancel_event=asyncio.Event(),
        raise_if_cancelled=Mock(),
        async_hand_off=AsyncMock(return_value=None),
    )
    leg = [guard.rooms[1]]
    async with asyncio.timeout(1):
        task = asyncio.create_task(PlanRun._async_one_leg(run, 1, leg))
        await waiting.wait()
        store._missions.relax_before(float("inf"))
        await store.async_add_structure(synthetic_structure_entry(mission_id=1))
        await asyncio.sleep(0)
        run.async_hand_off.assert_not_awaited()
        await store.async_add(synthetic_slam_entry(mission_id=1))
        assert not await task
    run.raise_if_cancelled.assert_called_once()
    run.async_hand_off.assert_awaited_once_with(1, leg)
    await store.async_shutdown()


async def test_area_credit_waits_without_repeating_area(hass):
    from custom_components.matic_robot.managed_area import _AreaLegRun

    guard, store = await floor_guard(hass)
    await store.async_add(synthetic_slam_entry(mission_id=2))
    waiting = observe_wait(store)
    mark = AsyncMock(return_value=True)
    area = SimpleNamespace(
        floor_is_current=guard,
        cancel_event=asyncio.Event(),
        manager=SimpleNamespace(ledger=SimpleNamespace(async_mark_area_finished=mark)),
        serial_number="serial",
        area=object(),
        run_id="run",
        evidence_is_current=guard,
        fire=Mock(),
    )
    async with asyncio.timeout(1):
        task = asyncio.create_task(_AreaLegRun.async_credit(area))
        await waiting.wait()
        mark.assert_not_awaited()
        store._missions.relax_before(float("inf"))
        await store.async_add(synthetic_slam_entry(mission_id=1))
        await store.async_add_structure(synthetic_structure_entry(mission_id=1))
        await task
    mark.assert_awaited_once()
    assert mark.await_args.kwargs["completion_is_current"]()
    await store.async_shutdown()


@pytest.mark.parametrize("event", ["changed", "fault", "timeout", "stop", "cancel"])
async def test_no_handoff_during_unresolved_map_gap(hass, monkeypatch, event):
    guard, store = await floor_guard(hass)
    await store.async_add(synthetic_slam_entry(mission_id=2))
    waiting = observe_wait(store)
    robot = FakeRobot()
    robot.show("returning")
    run = SimpleNamespace(
        robot=robot.port(),
        recovered_dispatch=None,
        floor_is_current=guard,
        cancel_event=asyncio.Event(),
        raise_if_cancelled=Mock(),
        async_hand_off=AsyncMock(),
    )
    if event == "timeout":
        monkeypatch.setattr(
            "custom_components.matic_robot.run_floor.FLOOR_RECOVERY_SECONDS", 0.02
        )
    async with asyncio.timeout(1):
        task = asyncio.create_task(PlanRun._async_one_leg(run, 1, [guard.rooms[1]]))
        await waiting.wait()
        floor = guard.entry.runtime_data.session.floor
        if event == "changed":
            floor.set(replace(floor.value, mission_id=2))
        elif event == "fault":
            robot.show("error")
        elif event == "stop":
            run.cancel_event.set()
        elif event == "cancel":
            task.cancel()
        if event in ("stop", "cancel"):
            with pytest.raises(
                PlanCancelledError if event == "stop" else asyncio.CancelledError
            ):
                await task
        else:
            with pytest.raises(ServiceValidationError) as error:
                await task
            assert error.value.translation_key == (
                "robot_error" if event == "fault" else "room_plan_unavailable"
            )
    run.async_hand_off.assert_not_awaited()
    assert not robot.started and not store._listeners and not floor._listeners
    assert not robot.state._listeners and not robot.error._listeners
    await store.async_shutdown()
