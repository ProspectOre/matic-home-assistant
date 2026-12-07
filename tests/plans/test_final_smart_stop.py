"""A completed final Smart Stop target stays credited through run closure."""

import pytest
from homeassistant.core import callback

from custom_components.matic_robot.const import (
    EVENT_PLAN_DOCKED,
    EVENT_PLAN_FINISHED,
)
from custom_components.matic_robot.managed_executor import async_finish_plan_run
from custom_components.matic_robot.run_stop_policy import ManagedStopPolicy
from tests.plans.fakes import memory_manager, plan_room

SERIAL = "synthetic-serial"
RUN_ID = "synthetic-run"
PLAN_ID = "synthetic-plan"
ROOM = plan_room("Kitchen", "room-kitchen")


def _checkpoint() -> dict[str, object]:
    return {
        "version": 1,
        "phase": "accepted",
        "leg_index": 0,
        "rooms": [{"room_id": ROOM.room_id, "name": ROOM.name}],
        "entries": None,
        "completed_room_ids": [],
        "started_room_ids": [ROOM.room_id],
    }


async def _admit_target(manager) -> dict[str, object]:
    """Start a run through the manager and persist its admitted target."""
    target = {"kind": "room", "id": ROOM.room_id, "name": ROOM.name}
    await manager.ledger.async_begin_run(
        SERIAL,
        PLAN_ID,
        RUN_ID,
        1,
        trigger="user",
        service="run_selected_plan",
        stop_policy=ManagedStopPolicy(
            rooms=((ROOM.room_id, 0),),
        ),
    )
    await manager.ledger.async_mark_started(SERIAL, PLAN_ID, ROOM, run_id=RUN_ID)
    await manager.recovery.async_set_recovery_checkpoint(SERIAL, RUN_ID, _checkpoint())
    await manager.recovery.async_checkpoint_stop_intent(
        SERIAL, "after_room", run_id=RUN_ID, target=target
    )
    return target


async def _complete_target(manager) -> None:
    assert await manager.ledger.async_mark_completed(
        SERIAL, PLAN_ID, ROOM, run_id=RUN_ID, duration_seconds=60
    )


async def _finish(
    hass,
    manager,
    *,
    outcome: str = "completed",
    activity: str = "docked",
    cause: str = "verified_completion",
) -> list[dict[str, object]]:
    hass.states.async_set("vacuum.synthetic_matic", activity)
    events: list[dict[str, object]] = []
    hass.bus.async_listen(
        EVENT_PLAN_FINISHED,
        callback(lambda event: events.append(dict(event.data))),
    )
    last_run = manager.repository.last_run(SERIAL)
    assert last_run is not None
    await async_finish_plan_run(
        hass,
        manager,
        SERIAL,
        "vacuum.synthetic_matic",
        last_run.started(),
        outcome,
        "all_rooms_verified" if outcome == "completed" else "managed_stop",
        cause,
        last_run.completed_room_count,
    )
    await hass.async_block_till_done()
    return events


async def test_completed_target_is_attributed_once_when_dock_arrives_later(hass):
    manager = memory_manager(hass)
    target = await _admit_target(manager)
    await _complete_target(manager)
    finished_events = await _finish(hass, manager, activity="returning")
    (finished,) = finished_events

    assert finished["outcome"] == "completed"
    assert finished["cause"] == "verified_completion"
    assert "ending" not in finished
    docked_events: list[dict[str, object]] = []
    hass.bus.async_listen(
        EVENT_PLAN_DOCKED,
        callback(lambda event: docked_events.append(dict(event.data))),
    )
    assert await manager.ledger.async_mark_run_docked(SERIAL, RUN_ID)
    await hass.async_block_till_done()

    (docked,) = docked_events
    assert docked["run_id"] == RUN_ID
    assert docked["outcome"] == "completed"
    assert docked["ending"] == "smart_stop"
    assert docked["smart_stop_target"] == target
    (entry,) = manager.history.run_history(SERIAL)
    assert entry["outcome"] == "finished"
    assert entry["ending"] == "smart_stop"
    assert entry["smart_stop_target"] == target
    assert not await manager.ledger.async_mark_run_docked(SERIAL, RUN_ID)
    assert len(docked_events) == 1


async def test_immediate_stop_replaces_an_admitted_smart_stop(hass):
    manager = memory_manager(hass)
    await _admit_target(manager)
    await manager.recovery.async_checkpoint_stop_intent(
        SERIAL, "immediate", run_id=RUN_ID
    )
    (finished,) = await _finish(
        hass, manager, outcome="cancelled", activity="docked", cause="managed_stop"
    )

    assert finished["outcome"] == "cancelled"
    assert finished.get("ending") != "smart_stop"
    assert "smart_stop_target" not in finished
    assert await manager.ledger.async_mark_run_docked(SERIAL, RUN_ID)
    (entry,) = manager.history.run_history(SERIAL)
    assert entry["ending"] != "smart_stop"
    assert "smart_stop_target" not in entry


@pytest.mark.parametrize("outcome", ["failed", "unverified"])
async def test_unfinished_run_never_gets_smart_stop_ending(hass, outcome):
    manager = memory_manager(hass)
    target = await _admit_target(manager)
    (finished,) = await _finish(
        hass,
        manager,
        outcome=outcome,
        activity="returning",
        cause="robot_error" if outcome == "failed" else "connection_lost",
    )
    if outcome == "failed":
        assert not await manager.ledger.async_mark_run_docked(SERIAL, RUN_ID)
    else:
        assert await manager.ledger.async_mark_run_docked(SERIAL, RUN_ID)

    run = manager.repository.run_record(SERIAL, RUN_ID)
    assert run is not None
    assert run.outcome != "completed"
    assert run.published().get("cause") != "smart_stop"
    assert finished.get("ending") != "smart_stop"
    assert finished.get("smart_stop_target") == target


async def test_completion_from_another_run_cannot_name_this_smart_stop(hass):
    manager = memory_manager(hass)
    await _admit_target(manager)
    await _complete_target(manager)
    record = manager.repository.robot(SERIAL)["rotations"][PLAN_ID]["rooms"][
        ROOM.room_id
    ]
    record["run_id"] = "older-run"
    (finished,) = await _finish(hass, manager)

    assert finished["outcome"] == "completed"
    assert finished["cause"] != "smart_stop"
    assert "ending" not in finished


async def test_legacy_completed_run_keeps_finished_ending(hass):
    manager = memory_manager(hass)
    await _admit_target(manager)
    stored = manager.repository.robot(SERIAL)["last_run"]
    stored.pop("smart_stop_entries", None)
    stored.pop("smart_stop_target", None)
    stored["finish_current_room"] = True
    stored["finish_current_room_threshold"] = 50
    stored["recovery_checkpoint"].pop("stop_intent", None)
    stored.pop("stop_intent", None)
    await _complete_target(manager)

    (finished,) = await _finish(hass, manager)

    assert finished["outcome"] == "completed"
    assert finished.get("ending") != "smart_stop"
    assert "smart_stop_target" not in finished
    assert manager.history.run_history(SERIAL)[0]["ending"] == "finished"
