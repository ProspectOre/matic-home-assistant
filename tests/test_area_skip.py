"""Skipping the custom area a plan run is cleaning: routing, records and STOP."""

from __future__ import annotations

import asyncio
import hashlib
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest

from custom_components.matic_robot.area_skip import (
    RunningAreaSkip,
    async_skipped_area_ended,
    running_area_skip,
)
from custom_components.matic_robot.client import (
    MaticError,
    QueueAction,
    QueueChangeError,
    UserCommand,
    native_session_hash,
)
from custom_components.matic_robot.plan_model import AreaLeg
from custom_components.matic_robot.plan_records import RecoveryCheckpoint
from custom_components.matic_robot.queue_edit import QueueTarget
from custom_components.matic_robot.robot_commands import RobotCommands
from custom_components.matic_robot.run_history import run_areas
from custom_components.matic_robot.run_machine import Run, RunPhase
from tests.client.test_coverage_receipts import history_key
from tests.test_entities import _entry
from tests.test_queue_edit import SERIAL, _events, _running_plan

RUG = QueueTarget("area", "area-rug", "Rug")
# Kitchen, then Rug, the area being cleaned, then Study and Mat.
ON_RUG = Run(
    phase=RunPhase.ACCEPTED, leg_index=1, completed_room_ids=frozenset({"room-1"})
)


async def _on_rug(hass, run: Run = ON_RUG):
    manager, plan_run, editor = await _running_plan(hass, run=run)
    plan_run.area_skip = RunningAreaSkip.for_leg(plan_run.progress, 1)
    return manager, plan_run, editor


async def test_skipping_the_running_area_saves_the_skip_before_its_stop(hass) -> None:
    manager, run, editor = await _on_rug(hass)
    events = _events(hass, "area_skipped")
    skip = run.area_skip
    saved_at_stop: list[Any] = []

    async def stop() -> bool:
        saved_at_stop.append(manager.repository.run_record(SERIAL, "run-1"))
        return True

    stopping = asyncio.create_task(skip.async_stop_when_skipped(stop))
    await asyncio.sleep(0)
    assert not saved_at_stop

    await editor.async_edit(QueueAction.SKIP, RUG)
    await stopping
    await hass.async_block_till_done()

    (stored,) = saved_at_stop
    assert stored.skipped_area_ids == {"area-rug"}
    assert stored.checkpoint.skipped_area_legs == {1}
    # The legs are unchanged: the area's own leg ends it.
    assert [type(leg).__name__ for leg in run.legs] == [
        "list",
        "AreaLeg",
        "list",
        "AreaLeg",
    ]
    assert run.progress.run.skipped_area_legs == {1}
    assert await skip.async_settle()
    (event,) = events
    assert (event.data["area_id"], event.data["reason_code"]) == (
        "area-rug",
        "owner_skipped",
    )
    # A second skip of the same area finds nothing left to skip.
    with pytest.raises(QueueChangeError) as refused:
        await editor.async_edit(QueueAction.SKIP, RUG)
    assert refused.value.reason == "area_not_queued"


async def test_a_skip_that_could_not_be_saved_stops_nothing(hass) -> None:
    manager, run, editor = await _on_rug(hass)
    with (
        patch.object(
            manager.repository, "async_mutate_and_save", AsyncMock(return_value=None)
        ),
        pytest.raises(QueueChangeError),
    ):
        await editor.async_edit(QueueAction.SKIP, RUG)
    assert not run.area_skip.requested.is_set()
    assert run.progress.run.skipped_area_legs == frozenset()
    assert run.progress.checkpoint.skipped_area_legs == frozenset()


@pytest.mark.parametrize(
    ("setup", "reason"),
    [
        (lambda run: run.finish_room_event.set(), "area_not_queued"),
        (lambda run: run.cancel_event.set(), "no_clean_running"),
    ],
    ids=["smart_stop", "cancelling"],
)
async def test_the_running_area_is_kept_while_the_run_ends(
    hass, setup: Any, reason: str
) -> None:
    _, run, editor = await _on_rug(hass)
    setup(run)
    with pytest.raises(QueueChangeError) as refused:
        await editor.async_edit(QueueAction.SKIP, RUG)
    assert refused.value.reason == reason
    assert not run.area_skip.requested.is_set()


async def test_an_area_that_ended_takes_no_skip(hass) -> None:
    _, run, editor = await _on_rug(hass)
    assert not await run.area_skip.async_settle()
    with pytest.raises(QueueChangeError) as refused:
        await editor.async_edit(QueueAction.SKIP, RUG)
    assert refused.value.reason == "area_not_queued"


def _legs(*kinds: str) -> list[Any]:
    return [
        AreaLeg("area-rug", "Rug", "vacuum", "standard", "f" * 64)
        if kind == "rug"
        else []
        for kind in kinds
    ]


@pytest.mark.parametrize(
    ("legs", "run", "skip", "result"),
    [
        (("room", "rug"), Run(phase=RunPhase.ACCEPTED, leg_index=0), True, None),
        (("rug",), Run(phase=RunPhase.ACCEPTED, leg_index=3), True, None),
        (("rug", "room"), Run(phase=RunPhase.ACCEPTED), False, "area_starting"),
        (("rug", "room"), Run(phase=RunPhase.DISPATCHING), True, "area_starting"),
        (("rug",), Run(phase=RunPhase.STARTING), True, "last_area"),
        (("rug", "room"), Run(phase=RunPhase.STARTING), True, "skip"),
    ],
    ids=["other_leg", "no_leg", "not_running", "dispatching", "last", "running"],
)
def test_which_area_skips_reach_the_running_leg(
    legs: tuple[str, ...], run: Run, skip: bool, result: str | None
) -> None:
    running = RunningAreaSkip(0, asyncio.Lock()) if skip else None
    if result in {None, "skip"}:
        found = running_area_skip(running, _legs(*legs), run, "area-rug")
        assert found is (running if result == "skip" else None)
        return
    with pytest.raises(QueueChangeError) as refused:
        running_area_skip(running, _legs(*legs), run, "area-rug")
    assert refused.value.reason == result


@pytest.mark.parametrize(
    "stop",
    [AsyncMock(return_value=False), AsyncMock(side_effect=MaticError("refused"))],
    ids=["already_ended", "refused"],
)
async def test_a_stop_that_did_not_land_leaves_the_area_skipped(stop) -> None:
    skip = RunningAreaSkip(0, asyncio.Lock())
    skip.requested.set()
    await skip.async_stop_when_skipped(stop)
    stop.assert_awaited_once()
    assert await skip.async_settle()


SESSION = "5" * 64
OURS = history_key("11111111-1111-1111-1111-111111111111")
OLD = history_key("22222222-2222-2222-2222-222222222222")
FOREIGN = history_key("33333333-3333-3333-3333-333333333333")


def _restarted(**changes: Any) -> SimpleNamespace:
    fields = {
        "phase": "accepted",
        "leg_index": 1,
        "history_baseline": [hashlib.sha256(OLD).hexdigest()],
        "session_hash": native_session_hash(OURS),
        "skipped_area_legs": [1],
        **changes,
    }
    checkpoint = RecoveryCheckpoint.parse(fields)
    return SimpleNamespace(
        checkpoint=checkpoint, restarted=Run.from_checkpoint(checkpoint)
    )


@pytest.mark.parametrize(
    ("identity", "changes", "keys", "ended"),
    [
        (b"", {}, {OLD, OURS}, True),
        (b"", {}, {OLD}, True),
        (b"", {}, {OLD, OURS, FOREIGN}, False),
        (b"live", {}, {OLD}, False),
        (b"", {"phase": "handoff"}, {OLD}, False),
        (b"", {"skipped_area_legs": []}, {OLD}, False),
        (b"", {"history_baseline": None}, {OLD}, False),
        (b"", {"session_hash": None}, {OLD}, False),
    ],
    ids=[
        "own_record",
        "no_record_yet",
        "another_clean",
        "still_running",
        "handoff",
        "not_skipped",
        "first_leg",
        "no_session",
    ],
)
async def test_a_restart_goes_on_only_after_the_skipped_area_alone_ended(
    identity: bytes, changes: dict[str, Any], keys: set[bytes], ended: bool
) -> None:
    client = SimpleNamespace(
        async_get_cleaning_session_keys=AsyncMock(return_value=frozenset(keys))
    )
    assert (
        await async_skipped_area_ended(identity, client, _restarted(**changes)) is ended
    )


@pytest.mark.parametrize(
    ("identity", "live", "sent"),
    [(b"ours", b"ours", True), (b"ours", b"", False), (b"", b"", False)],
    ids=["running", "ended", "unknown"],
)
async def test_the_skip_stops_only_the_run_mission(
    hass, identity: bytes, live: bytes, sent: bool
) -> None:
    entry = _entry()
    client = entry.runtime_data.session.client
    client.async_get_cleaning_session_identity = AsyncMock(return_value=live)
    client.async_send_user_command = AsyncMock()
    entry.runtime_data.session.heartbeat.async_request_refresh = AsyncMock()
    commands = RobotCommands(hass, entry, "vacuum.test")
    control = entry.runtime_data.cleaning_plans.control
    leases: list[Any] = []

    @asynccontextmanager
    async def managed_command(serial_number, token):
        leases.append(token)
        yield

    control.managed_command = managed_command
    control.mark_stop_pending = AsyncMock()

    assert await commands.async_stop_plan_mission(7, identity) is sent

    assert leases == [7]
    if sent:
        client.async_send_user_command.assert_awaited_once_with(UserCommand.STOP)
    else:
        client.async_send_user_command.assert_not_awaited()
    # Not the owner's Stop: no stop fence.
    control.mark_stop_pending.assert_not_called()


def test_history_shows_an_area_skipped_while_it_ran_unless_it_ran_again() -> None:
    run = SimpleNamespace(
        run_id="run-1",
        plan_id="away",
        checkpoint=None,
        skipped_area_ids=frozenset({"a", "b"}),
    )
    robot = {
        "areas": {"a": {"name": "Rug"}, "b": {"name": "Mat"}},
        "area_history": {
            "a": {"run_id": "run-1", "last_result": "interrupted"},
            # Skipped while it ran, then cleaned again in the same run.
            "b": {"run_id": "run-1", "last_result": "completed"},
        },
    }
    assert run_areas(robot, run) == [
        {"name": "Rug", "result": "skipped"},
        {"name": "Mat", "result": "completed"},
    ]
