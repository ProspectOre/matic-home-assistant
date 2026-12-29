"""Queue changes a plan run makes to its waiting legs, and how they are routed."""

from __future__ import annotations

import asyncio
from dataclasses import asdict, replace
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError

from custom_components.matic_robot import vacuum
from custom_components.matic_robot.client import QueueAction, QueueChangeError
from custom_components.matic_robot.client.commands import CleaningMode, CoverageSetting
from custom_components.matic_robot.plan_model import AreaLeg, CleaningRoom
from custom_components.matic_robot.plan_records import RecoveryCheckpoint
from custom_components.matic_robot.queue_edit import (
    QueueTarget,
    RunQueueEditor,
    queue_editing,
    resolve_queue_target,
    saved_area_names,
)
from custom_components.matic_robot.run_history import run_areas, run_rooms
from custom_components.matic_robot.run_machine import (
    AreaFinished,
    HandoffEntered,
    Restarted,
    RoomSettled,
    Run,
    RunPhase,
    RunProgress,
    transition,
)
from tests.event_capture import record_events
from tests.plans.fakes import memory_manager, run_plan_call
from tests.test_entities import _entry

SERIAL = "synthetic-serial"
KITCHEN = CleaningRoom("room-1", "Kitchen", "vacuum", "standard")
STUDY = CleaningRoom("room-2", "Study", "vacuum", "quick")


def _area(area_id: str, name: str) -> dict[str, str]:
    return {
        "kind": "area",
        "area_id": area_id,
        "name": name,
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
        "fingerprint": "f" * 64,
    }


# Kitchen, Rug, Study, Mat.
ENTRIES = [
    {"kind": "room", "room_id": KITCHEN.room_id},
    _area("area-rug", "Rug"),
    {"kind": "room", "room_id": STUDY.room_id},
    _area("area-mat", "Mat"),
]


def _names(legs: list[Any]) -> list[object]:
    return [
        leg.name if isinstance(leg, AreaLeg) else [room.name for room in leg]
        for leg in legs
    ]


async def _running_plan(hass, *, run: Run | None = None, **fields: Any):
    """A plan run with a saved checkpoint, as the executor holds it."""
    manager = memory_manager(hass)
    await manager.ledger.async_begin_run(
        SERIAL, "away", "run-1", 2, trigger="user", service="run_selected_plan"
    )
    run = run or Run()
    checkpoint = {
        "version": 1,
        "mixed_settings": True,
        "rooms": [asdict(KITCHEN), asdict(STUDY)],
        "entries": ENTRIES,
        **run.position(),
        **fields,
    }
    await manager.recovery.async_set_recovery_checkpoint(SERIAL, "run-1", checkpoint)
    progress = RunProgress(
        run,
        RecoveryCheckpoint.parse(checkpoint),
        lambda stored: manager.recovery.async_set_recovery_checkpoint(
            SERIAL, "run-1", stored
        ),
    )
    plan_run = SimpleNamespace(
        hass=hass,
        call=run_plan_call(hass),
        manager=manager,
        entity_id="vacuum.matic",
        serial_number=SERIAL,
        run_id="run-1",
        provenance="user",
        motion_token=manager.control.begin_managed_motion(SERIAL),
        rooms=[KITCHEN, STUDY],
        legs=progress.checkpoint.legs(),
        progress=progress,
        cancel_event=asyncio.Event(),
        finish_room_event=asyncio.Event(),
        legs_closed=False,
        area_skip=None,
    )
    return manager, plan_run, RunQueueEditor(plan_run)


def _events(hass, *names: str) -> list[Any]:
    return record_events(hass, *(f"matic_robot_{name}" for name in names))


async def test_a_room_skipped_from_a_later_leg_stays_skipped_when_added_back(
    hass,
) -> None:
    manager, _run, editor = await _running_plan(hass)
    await editor.async_edit(QueueAction.SKIP, QueueTarget("room", "room-2", "Study"))

    assert not await manager.ledger.async_note_queue_change(
        SERIAL, "run-1", STUDY.room_id, skipped=False
    )

    assert manager.ledger.skipped_room_ids(SERIAL, "run-1") == {"room-2"}


async def test_skipping_a_room_in_a_later_leg_settles_it(hass) -> None:
    manager, run, editor = await _running_plan(hass)
    events = _events(hass, "room_skipped")
    assert editor.waits_for_room(STUDY.room_id)
    assert not editor.waits_for_room(KITCHEN.room_id)

    await editor.async_edit(QueueAction.SKIP, QueueTarget("room", "room-2", "Study"))
    await hass.async_block_till_done()

    assert _names(run.legs) == [["Kitchen"], "Rug", "Mat"]
    assert run.progress.run.settled_room_ids == {"room-2"}
    stored = manager.repository.run_record(SERIAL, "run-1")
    assert stored is not None and stored.checkpoint is not None
    assert stored.skipped_room_ids == {"room-2"}
    assert stored.checkpoint.dropped_room_ids == {"room-2"}
    assert stored.checkpoint.settled_room_ids == {"room-2"}
    assert _names(stored.checkpoint.legs()) == _names(run.legs)
    record = manager.ledger.room(SERIAL, "away", STUDY)
    assert (record["last_result"], record["settled_run_id"]) == ("skipped", "run-1")
    (event,) = events
    assert (event.data["room_id"], event.data["reason_code"]) == (
        "room-2",
        "owner_skipped",
    )
    robot = manager.repository.robot(SERIAL)
    assert run_rooms(robot, stored) == [
        {"name": "Kitchen", "result": "not_started"},
        {"name": "Study", "result": "skipped"},
    ]


async def test_skipping_an_area_records_it_on_the_run(hass) -> None:
    manager, run, editor = await _running_plan(hass)
    manager.repository.robot(SERIAL)["areas"] = {"area-mat": {"name": "Door mat"}}
    events = _events(hass, "area_skipped")

    await editor.async_edit(QueueAction.SKIP, QueueTarget("area", "area-mat", "Mat"))
    await editor.async_edit(QueueAction.SKIP, QueueTarget("area", "area-rug", "Rug"))
    await hass.async_block_till_done()

    # Kitchen's leg has started, so Study stays a leg of its own.
    assert _names(run.legs) == [["Kitchen"], ["Study"]]
    stored = manager.repository.run_record(SERIAL, "run-1")
    assert stored is not None
    assert stored.skipped_area_ids == {"area-mat", "area-rug"}
    assert [event.data["area"] for event in events] == ["Mat", "Rug"]
    assert events[0].data["plan_id"] == "away"
    assert run_areas(manager.repository.robot(SERIAL), stored) == [
        {"name": "Door mat", "result": "skipped"},
        {"name": "Area", "result": "skipped"},
    ]
    assert editor.area_names() == {}


@pytest.mark.parametrize(
    "target",
    [QueueTarget("room", "room-2", "Study"), QueueTarget("area", "area-mat", "Mat")],
)
async def test_a_skip_whose_save_fails_changes_nothing(hass, target) -> None:
    manager, run, editor = await _running_plan(hass)
    events = _events(hass, "room_skipped", "area_skipped")
    legs, progress = list(run.legs), run.progress
    before = progress.run, progress.checkpoint
    failure = HomeAssistantError("synthetic storage failure")

    with (
        patch.object(manager.repository, "async_mutate_and_save", side_effect=failure),
        pytest.raises(HomeAssistantError),
    ):
        await editor.async_edit(QueueAction.SKIP, target)
    await hass.async_block_till_done()

    assert run.legs == legs
    assert (progress.run, progress.checkpoint) == before
    assert events == []
    # A later checkpoint save stores the queue as it was.
    await progress.save(progress.checkpoint.stored())
    stored = manager.repository.run_record(SERIAL, "run-1")
    assert stored is not None and stored.checkpoint is not None
    assert _names(stored.checkpoint.legs()) == _names(legs)


async def test_a_failed_skip_keeps_what_the_run_did_while_it_saved(hass) -> None:
    """Only the change goes back; the run's own events during the save stay."""
    manager, run, editor = await _running_plan(hass)
    legs, progress = list(run.legs), run.progress

    async def failing_save(*args: Any, **kwargs: Any) -> Any:
        progress.apply(RoomSettled("room-1"))
        progress.apply(AreaFinished(0, last_leg=False))
        raise HomeAssistantError("synthetic storage failure")

    with (
        patch.object(
            manager.repository, "async_mutate_and_save", side_effect=failing_save
        ),
        pytest.raises(HomeAssistantError),
    ):
        await editor.async_edit(
            QueueAction.SKIP, QueueTarget("room", "room-2", "Study")
        )

    assert run.legs == legs
    assert progress.run.settled_room_ids == {"room-1"}
    assert progress.run.finished_area_legs == {0}
    assert progress.checkpoint.settled_room_ids == {"room-1"}
    assert progress.checkpoint.finished_area_legs == {0}


@pytest.mark.parametrize("cancels", [1, 2])
@pytest.mark.parametrize("fails", [False, True])
async def test_a_cancelled_skip_keeps_what_its_save_did(hass, fails, cancels) -> None:
    """The repository finishes a save its caller stopped waiting for."""
    manager, run, editor = await _running_plan(hass)
    events = _events(hass, "room_skipped")
    legs, progress = list(run.legs), run.progress
    original = manager.repository.async_mutate_and_save
    release = asyncio.Event()

    async def finishing_save(*args: Any, **kwargs: Any) -> Any:
        await release.wait()
        if fails:
            raise HomeAssistantError("synthetic storage failure")
        return await original(*args, **kwargs)

    with patch.object(
        manager.repository, "async_mutate_and_save", side_effect=finishing_save
    ):
        edit = asyncio.ensure_future(
            editor.async_edit(QueueAction.SKIP, QueueTarget("room", "room-2", "Study"))
        )
        await asyncio.sleep(0)
        for _ in range(cancels):
            edit.cancel()
            await asyncio.sleep(0)
        # The edit waits for its save, holding the checkpoint lock.
        assert not edit.done() and progress.lock.locked()
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await edit
    await hass.async_block_till_done()

    stored = manager.repository.run_record(SERIAL, "run-1")
    assert stored is not None and stored.checkpoint is not None
    if fails:
        assert run.legs == legs
        assert events == []
    else:
        assert _names(run.legs) == [["Kitchen"], "Rug", "Mat"]
        assert stored.skipped_room_ids == {"room-2"}
        assert len(events) == 1
    assert _names(stored.checkpoint.legs()) == _names(run.legs)


async def test_an_edit_survives_a_restart_with_its_finished_areas(hass) -> None:
    # Kitchen and Rug are done; the run waits to hand off to Study.
    position = Run(
        RunPhase.HANDOFF,
        2,
        completed_room_ids=frozenset({"room-1"}),
        finished_area_legs=frozenset({1}),
    )
    manager, run, editor = await _running_plan(
        hass, run=position, native_identity_hash="a" * 64, finished_area_legs=[1]
    )
    # Only the ledger counts a room into the stored checkpoint.
    manager.repository.robot(SERIAL)["last_run"]["recovery_checkpoint"][
        "completed_room_ids"
    ] = ["room-1"]

    await editor.async_edit(
        QueueAction.CLEAN_AGAIN,
        QueueTarget("area", "area-rug", "Rug"),
        cleaning_mode=CleaningMode.MOP,
        coverage_setting=CoverageSetting.QUICK,
    )

    assert _names(run.legs) == [["Kitchen"], "Rug", ["Study"], "Mat", "Rug"]
    assert run.legs[-1].cleaning_mode == "mop"
    stored = manager.repository.run_record(SERIAL, "run-1")
    assert stored is not None and stored.checkpoint is not None
    restarted, _ = transition(Run(), Restarted(stored))
    assert (restarted.ended, restarted.leg_index) == (None, 2)
    assert restarted.finished_area_legs == {1}
    assert stored.checkpoint.legs() == run.legs


async def test_a_save_that_waits_for_an_edit_stores_it(hass) -> None:
    manager, run, editor = await _running_plan(hass)
    saved: list[list[str]] = []
    gate = asyncio.Event()
    commit = manager.repository.async_mutate_and_save

    async def held(*args: Any, **kwargs: Any) -> Any:
        await gate.wait()
        return await commit(*args, **kwargs)

    async def save(stored: dict[str, Any]) -> None:
        saved.append([entry.get("area_id", "") for entry in stored["entries"]])

    run.progress.save = save
    with patch.object(manager.repository, "async_mutate_and_save", held):
        edit = asyncio.create_task(
            editor.async_edit(
                QueueAction.CLEAN_NEXT, QueueTarget("area", "area-mat", "Mat")
            )
        )
        await asyncio.sleep(0)
        # The edit already holds the lock: the legs changed, the save waits.
        assert _names(run.legs) == [["Kitchen"], "Mat", "Rug", ["Study"]]
        handoff = asyncio.create_task(run.progress.advance(HandoffEntered(1)))
        await asyncio.sleep(0)
        assert saved == []
        gate.set()
        await asyncio.gather(edit, handoff)

    assert saved == [["", "area-mat", "area-rug", ""]]


@pytest.mark.parametrize(
    ("state", "reason"),
    [
        ("closed", "no_clean_running"),
        ("legs_closed", "no_clean_running"),
        ("cancelled", "no_clean_running"),
        ("replaced", "no_clean_running"),
        ("finishing", "area_not_queued"),
        ("ended", "no_clean_running"),
    ],
)
async def test_an_edit_is_refused_once_the_run_cannot_take_it(
    hass, state, reason
) -> None:
    manager, run, editor = await _running_plan(hass)
    if state == "closed":
        editor.closed = True
    elif state == "legs_closed":
        run.legs_closed = True
    elif state == "cancelled":
        run.cancel_event.set()
    elif state == "replaced":
        manager.control.begin_managed_motion(SERIAL)
    elif state == "finishing":
        run.finish_room_event.set()
    else:
        await manager.ledger.async_finish_run(
            SERIAL, "run-1", "completed", "all_rooms_verified", 0
        )

    with pytest.raises(QueueChangeError) as raised:
        await editor.async_edit(
            QueueAction.SKIP, QueueTarget("area", "area-mat", "Mat")
        )

    assert raised.value.reason == reason


async def test_queue_editing_publishes_the_editor_while_legs_run(hass) -> None:
    manager, run, _editor = await _running_plan(hass)
    actor = manager.control.actor(SERIAL)

    with queue_editing(run):
        editor = actor.queue_editor
        assert editor is not None and editor.run is run
    assert actor.queue_editor is None
    assert editor.closed


def test_targets_resolve_by_id_then_name() -> None:
    rooms = {"room-1": "Kitchen", "room-2": "Study"}
    areas = {"area-rug": "Rug", "room-2b": "Study"}
    saved = {"area-old": "Old rug", "area-rug": "Rug"}

    assert resolve_queue_target("room-2", rooms, areas, saved) == QueueTarget(
        "room", "room-2", "Study"
    )
    assert resolve_queue_target(" rug ", rooms, areas, saved) == QueueTarget(
        "area", "area-rug", "Rug"
    )
    assert resolve_queue_target("Old rug", rooms, areas, saved) == QueueTarget(
        "area", "area-old", "Old rug"
    )
    with pytest.raises(ServiceValidationError) as raised:
        resolve_queue_target("Study", rooms, areas, saved)
    assert raised.value.translation_key == "ambiguous_room"
    with pytest.raises(ServiceValidationError) as raised:
        resolve_queue_target("Attic", rooms, areas, saved)
    assert raised.value.translation_key == "unknown_rooms"


def test_saved_area_names_skip_damaged_records() -> None:
    assert saved_area_names({"areas": {"a": {"name": "Rug"}, "b": {}, "c": 1}}) == {
        "a": "Rug"
    }
    assert saved_area_names({"areas": []}) == {}


def _cleaning_entity(hass, *, cleaning: bool = True):
    entry = _entry()
    session = entry.runtime_data.session
    state = session.state.value
    session.state.set(
        replace(state, operational=replace(state.operational, cleaning=cleaning))
    )
    session.client.async_change_queue = AsyncMock()
    manager = memory_manager(hass)
    manager.repository.robot(SERIAL)["areas"] = {"area-old": {"name": "Old rug"}}
    entry.runtime_data.cleaning_plans = manager
    entity = vacuum.MaticVacuum(entry)
    entity.hass = hass
    entity.entity_id = "vacuum.matic"
    return entity, session, manager


def _editor(manager, *, waiting: bool = False) -> MagicMock:
    editor = MagicMock()
    editor.area_names.return_value = {"area-rug": "Rug"}
    editor.waits_for_room.return_value = waiting
    editor.async_edit = AsyncMock()
    editor.run.run_id = "run-1"
    editor.run.progress.checkpoint = None
    manager.control.set_queue_editor(SERIAL, editor)
    return editor


async def test_an_area_goes_to_the_running_plan(hass) -> None:
    entity, session, manager = _cleaning_entity(hass)
    editor = _editor(manager)
    events = _events(hass, "queue_changed")

    await entity.async_send_command(
        "clean_room_again", {"room": "Rug", "cleaning_mode": "mop"}
    )
    await hass.async_block_till_done()

    still_current = editor.async_edit.await_args.kwargs["revision_current"]
    assert still_current()
    manager.control.interrupt_confirmations(SERIAL)
    assert not still_current()
    editor.async_edit.assert_awaited_once_with(
        QueueAction.CLEAN_AGAIN,
        QueueTarget("area", "area-rug", "Rug"),
        cleaning_mode=CleaningMode.MOP,
        coverage_setting=None,
        revision_current=still_current,
    )
    session.client.async_change_queue.assert_not_awaited()
    assert [event.data for event in events] == [
        {
            "entity_id": "vacuum.matic",
            "action": "clean_again",
            "area_id": "area-rug",
            "area": "Rug",
            "run_id": "run-1",
        }
    ]


async def test_a_room_in_a_later_leg_goes_to_the_running_plan(hass) -> None:
    entity, session, manager = _cleaning_entity(hass)
    editor = _editor(manager, waiting=True)

    await entity._commands.async_change_queue(QueueAction.SKIP, "Study")

    still_current = editor.async_edit.await_args.kwargs["revision_current"]
    assert still_current()
    manager.control.interrupt_confirmations(SERIAL)
    assert not still_current()
    editor.async_edit.assert_awaited_once_with(
        QueueAction.SKIP,
        QueueTarget("room", "room-2", "Study"),
        cleaning_mode=None,
        coverage_setting=None,
        revision_current=still_current,
    )
    session.client.async_change_queue.assert_not_awaited()


async def test_a_room_in_the_robot_queue_changes_there(hass) -> None:
    entity, session, manager = _cleaning_entity(hass)
    editor = _editor(manager)

    await entity._commands.async_change_queue(QueueAction.CLEAN_NEXT, "Study")

    editor.async_edit.assert_not_awaited()
    session.client.async_change_queue.assert_awaited_once()


async def test_clean_next_cannot_append_to_a_tiptoe_mission(hass) -> None:
    entity, session, manager = _cleaning_entity(hass)
    editor = _editor(manager)
    editor.run.progress.checkpoint = RecoveryCheckpoint.parse(
        {
            "version": 1,
            "mixed_settings": True,
            "rooms": [asdict(KITCHEN), asdict(STUDY)],
            "entries": ENTRIES,
            **Run().position(),
            "data": {"tiptoe_rooms": [KITCHEN.room_id]},
        }
    )

    with pytest.raises(ServiceValidationError) as raised:
        await entity._commands.async_change_queue(QueueAction.CLEAN_NEXT, "Study")

    assert raised.value.translation_key == "queue_room_not_queued"

    editor.async_edit.assert_not_awaited()
    session.client.async_change_queue.assert_not_awaited()


async def test_the_plan_refusal_names_the_area(hass) -> None:
    entity, _session, manager = _cleaning_entity(hass)
    editor = _editor(manager)
    editor.async_edit.side_effect = QueueChangeError("area_running")

    with pytest.raises(ServiceValidationError) as raised:
        await entity._commands.async_change_queue(QueueAction.SKIP, "area-rug")

    assert raised.value.translation_key == "queue_area_running"
    assert raised.value.translation_placeholders == {"room": "Rug"}


@pytest.mark.parametrize(
    ("cleaning", "key"),
    [(True, "queue_area_not_queued"), (False, "queue_no_clean_running")],
)
async def test_an_area_without_a_plan_run_is_refused(hass, cleaning, key) -> None:
    entity, session, _manager = _cleaning_entity(hass, cleaning=cleaning)

    with pytest.raises(ServiceValidationError) as raised:
        await entity._commands.async_change_queue(QueueAction.SKIP, "Old rug")

    assert raised.value.translation_key == key
    assert raised.value.translation_placeholders == {"room": "Old rug"}
    session.client.async_change_queue.assert_not_awaited()


@pytest.mark.parametrize("target", ["Rug", "Study"])
async def test_managed_replace(hass, target):
    from custom_components.matic_robot.queue_revision import queue_revision

    entity, session, manager = _cleaning_entity(hass)
    editor = _editor(manager, waiting=True)
    controls = entity._commands
    floor = controls.current_floor_plan()
    revision = queue_revision(SERIAL, floor, "run-1", "")
    with patch.object(type(manager.ledger), "active_run_id", return_value="run-2"):
        # The ledger can advance before the new editor is registered. Even a
        # fresh revision must never edit the previous run during that interval.
        with pytest.raises(ServiceValidationError) as stale:
            await controls.async_change_queue(
                QueueAction.SKIP,
                target,
                revision=queue_revision(SERIAL, floor, "run-2", ""),
            )
        assert stale.value.translation_key == "queue_no_clean_running"
        editor.run.run_id = "run-2"
        with pytest.raises(ServiceValidationError):
            await controls.async_change_queue(
                QueueAction.SKIP, target, revision=revision
            )
        editor.async_edit.assert_not_awaited()
        session.client.async_change_queue.assert_not_awaited()
        await controls.async_change_queue(
            QueueAction.SKIP,
            target,
            revision=queue_revision(SERIAL, floor, "run-2", ""),
        )
        editor.async_edit.assert_awaited_once()


async def test_skip_rechecks_displayed_leg_after_waiting_for_lock(hass):
    from custom_components.matic_robot.queue_revision import queue_revision

    entity, session, manager = _cleaning_entity(hass)
    _, run, editor = await _running_plan(hass)
    manager.control.set_queue_editor(SERIAL, editor)
    controls = entity._commands
    floor = controls.current_floor_plan()
    progress = run.progress
    revision = queue_revision(SERIAL, floor, run.run_id, "", progress.checkpoint)
    with patch.object(type(manager.ledger), "active_run_id", return_value=run.run_id):
        async with progress.lock:
            task = asyncio.create_task(
                controls.async_change_queue(QueueAction.SKIP, "Rug", revision=revision)
            )
            await asyncio.sleep(0)
            assert not task.done()
            progress.run = replace(progress.run, leg_index=1)
            progress.checkpoint = replace(progress.checkpoint, leg_index=1)
        with pytest.raises(ServiceValidationError):
            await task
        with pytest.raises(ServiceValidationError):
            await controls.async_change_queue(
                QueueAction.SKIP, "Rug", revision=revision
            )
    assert run.area_skip is None
    assert _names(run.legs) == [["Kitchen"], "Rug", ["Study"], "Mat"]
    session.client.async_change_queue.assert_not_awaited()


@pytest.mark.parametrize(
    ("displayed_phase", "current_phase"),
    [
        ("dispatching", "starting"),
        ("starting", "accepted"),
        ("dispatching", "accepted"),
    ],
)
async def test_native_queue_survives_dispatch_acknowledgement(
    hass, displayed_phase, current_phase
):
    from custom_components.matic_robot.client import queue_session_tag
    from custom_components.matic_robot.queue_revision import queue_revision

    entity, session, manager = _cleaning_entity(hass)
    editor = _editor(manager)
    controls = entity._commands
    floor = controls.current_floor_plan()
    sending = RecoveryCheckpoint.parse(
        {
            "version": 1,
            "mixed_settings": True,
            "rooms": [asdict(KITCHEN), asdict(STUDY)],
            **Run().position(),
            "phase": "dispatching",
        }
    )
    accepted = replace(sending, phase="accepted")
    identity = b"active-session"
    session_tag = queue_session_tag(identity)

    def revision(checkpoint, tag=session_tag):
        return queue_revision(SERIAL, floor, editor.run.run_id, tag, checkpoint)

    displayed = revision(replace(sending, phase=displayed_phase))
    current = replace(sending, phase=current_phase)
    assert displayed == revision(current)
    assert displayed != revision(replace(accepted, leg_index=1))
    assert displayed != revision(replace(accepted, phase="handoff"))
    assert displayed != revision(replace(accepted, stop_intent="stop"))
    assert revision(sending, "") != revision(accepted, "")

    editor.run.progress.checkpoint = current
    session.client.async_get_cleaning_session_identity = AsyncMock(
        side_effect=[b"different-session", identity]
    )
    with patch.object(type(manager.ledger), "active_run_id", return_value="run-1"):
        with pytest.raises(ServiceValidationError):
            await controls.async_change_queue(
                QueueAction.SKIP, "Study", revision=displayed
            )
        session.client.async_change_queue.assert_not_awaited()
        await controls.async_change_queue(QueueAction.SKIP, "Study", revision=displayed)
    session.client.async_change_queue.assert_awaited_once()
    call = session.client.async_change_queue.await_args
    assert call.args[1] is QueueAction.SKIP
    assert call.args[2].name == "Study"
    assert call.kwargs["expected"] == identity
