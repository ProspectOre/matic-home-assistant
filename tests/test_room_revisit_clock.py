"""A room the robot re-enters during one managed run keeps its cleaning time."""

from datetime import timedelta

from freezegun.api import FrozenDateTimeFactory

from custom_components.matic_robot.plan_model import CleaningRoom
from custom_components.matic_robot.plan_records import stored_active_plan
from tests.plans.fakes import memory_manager

SERIAL = "synthetic-serial"
PLAN = "synthetic-plan"
FIRST = CleaningRoom("room-a", "Room A", "vacuum", "standard")
SECOND = CleaningRoom("room-b", "Room B", "vacuum", "standard")


async def _enter(manager, room: CleaningRoom, run_id: str) -> None:
    await manager.ledger.async_mark_started(SERIAL, PLAN, room, run_id=run_id)
    await manager.ledger.async_mark_resumed(SERIAL, PLAN, room)


async def _begin(manager, run_id: str) -> None:
    await manager.ledger.async_begin_run(
        SERIAL, PLAN, run_id, 2, trigger="user", service="clean_room_sequence"
    )


def _active(manager):
    active = stored_active_plan(manager.repository.robot(SERIAL))
    assert active is not None
    return active


async def test_reentered_room_keeps_its_time(
    hass, freezer: FrozenDateTimeFactory
) -> None:
    manager = memory_manager(hass)
    await _begin(manager, "run")
    await _enter(manager, FIRST, "run")
    started = _active(manager).cleaning_started
    freezer.tick(timedelta(seconds=150))
    # The robot crosses into the next room's doorway and comes back.
    await _enter(manager, SECOND, "run")
    freezer.tick(timedelta(seconds=5))
    await _enter(manager, FIRST, "run")
    freezer.tick(timedelta(seconds=10))

    active = _active(manager)
    assert active.room_id == FIRST.room_id
    assert active.cleaning_started == started
    assert active.elapsed_seconds == 150
    assert active.segment_started is not None


async def test_new_run_starts_the_room_clock_at_zero(
    hass, freezer: FrozenDateTimeFactory
) -> None:
    manager = memory_manager(hass)
    await _begin(manager, "first")
    await _enter(manager, FIRST, "first")
    freezer.tick(timedelta(seconds=150))
    await _enter(manager, SECOND, "first")

    await _begin(manager, "second")
    await _enter(manager, FIRST, "second")

    assert _active(manager).elapsed_seconds == 0
