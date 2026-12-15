"""Queue changes a running plan makes to its own legs that have not started.

A custom area, and a room in a later leg, is not in the robot's queue yet: the
plan run sends each leg as its own native mission. Skip, clean next and clean
again for those targets change the run's remaining legs instead, under the
run's checkpoint lock, and send no robot command. Skipping the area being
cleaned is saved the same way; that area's leg then ends its mission
(``area_skip``).
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any, Protocol

from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.core import HomeAssistant, ServiceCall
from homeassistant.util import dt as dt_util

from .area_skip import RunningAreaSkip, running_area_skip
from .client import CleaningMode, CoverageSetting, QueueAction, QueueChangeError
from .const import DOMAIN
from .leg_settlement import fire_room_event
from .managed_run import validation_error
from .plan_model import AreaLeg, CleaningRoom, PlanLeg
from .plan_queue import (
    QueueTargetKind,
    RunQueue,
    area_names,
    edit_run_queue,
    run_queue,
    waiting_room_ids,
)
from .plans import CleaningPlanManager
from .room_settlement import settle_room_record
from .run_machine import (
    AreaSkipped,
    QueueEdited,
    QueueEditFailed,
    RunProgress,
    transition,
)
from .verified_completion import global_room


@dataclass(frozen=True, slots=True)
class QueueTarget:
    """The room or custom area one queue change names."""

    kind: QueueTargetKind
    id: str
    name: str


class EditableRun(Protocol):
    """The parts of a running plan run its queue editor reads and changes."""

    hass: HomeAssistant
    call: ServiceCall
    manager: CleaningPlanManager
    entity_id: str
    serial_number: str
    run_id: str
    provenance: str
    motion_token: int
    rooms: list[CleaningRoom]
    legs: list[PlanLeg]
    progress: RunProgress
    cancel_event: asyncio.Event
    finish_room_event: asyncio.Event
    # Set once the last leg's mission ended, so no leg can follow it.
    legs_closed: bool
    # The skip of the area leg the run is on, or last ran.
    area_skip: RunningAreaSkip | None


@dataclass(eq=False, slots=True)
class RunQueueEditor:
    """Changes the legs after the one the run is on, while the run runs legs."""

    run: EditableRun
    closed: bool = False

    def _queue(self) -> RunQueue:
        return run_queue(self.run.progress.checkpoint)

    def _protected(self) -> int:
        # The leg running, or the next one once the last was verified.
        return self.run.progress.run.leg_index

    def area_names(self) -> dict[str, str]:
        """Return each custom area in the run by ID, with its name."""
        return area_names(self._queue())

    def waits_for_room(self, room_id: str) -> bool:
        """Return whether the room waits in a leg after the current one."""
        return room_id in waiting_room_ids(self._queue(), self._protected())

    def _require_open(self, target: QueueTarget) -> None:
        run = self.run
        if (
            self.closed
            or run.legs_closed
            or run.cancel_event.is_set()
            or not run.manager.control.managed_motion_is_current(
                run.serial_number, run.motion_token
            )
        ):
            raise QueueChangeError("no_clean_running")
        if run.finish_room_event.is_set():
            # Smart Stop ends the run after the current target.
            raise QueueChangeError(f"{target.kind}_not_queued")

    async def async_edit(
        self,
        action: QueueAction,
        target: QueueTarget,
        *,
        cleaning_mode: CleaningMode | None = None,
        coverage_setting: CoverageSetting | None = None,
        revision_current: Callable[[], bool] | None = None,
    ) -> None:
        """Change the run's waiting legs, save the change and announce a skip.

        Skipping the area being cleaned saves the skip, and that area's leg
        then stops its mission. Another change takes effect under the
        checkpoint lock while it is saved, so a checkpoint save that waited
        for the lock stores it too, and the run sends no leg without first
        saving the checkpoint that holds it. A failed save takes the
        change back and keeps the run's own moves.
        Raises QueueChangeError with the reason the change can't be made.
        """
        run = self.run
        async with run.progress.lock:
            self._require_open(target)
            if revision_current is not None and not revision_current():
                raise QueueChangeError("no_clean_running")
            skip = (
                running_area_skip(
                    run.area_skip, self._queue().legs(), run.progress.run, target.id
                )
                if action is QueueAction.SKIP and target.kind == "area"
                else None
            )
            if skip is not None:
                await self._async_skip_running(skip)
            else:
                await self._async_edit_waiting(
                    action,
                    target,
                    cleaning_mode.value if cleaning_mode else None,
                    coverage_setting.value if coverage_setting else None,
                )

    def _announce(
        self, skipped_room: CleaningRoom | None, skipped_area: AreaLeg | None
    ) -> None:
        """Fire the skip events of a saved change."""
        run = self.run
        if skipped_room is not None:
            fire_room_event(
                run.hass,
                run.call,
                run.entity_id,
                skipped_room,
                "skipped",
                run_id=run.run_id,
                provenance=run.provenance,
                reason_code="owner_skipped",
            )
        if skipped_area is not None:
            run.hass.bus.async_fire(
                f"{DOMAIN}_area_skipped",
                {
                    ATTR_ENTITY_ID: run.entity_id,
                    "plan_id": run.call.data["plan_id"],
                    "run_id": run.run_id,
                    "area_id": skipped_area.area_id,
                    "area": skipped_area.name,
                    "cleaning_mode": skipped_area.cleaning_mode,
                    "coverage_setting": skipped_area.coverage_setting,
                    "provenance": run.provenance,
                    "reason_code": "owner_skipped",
                },
                context=run.call.context,
            )

    async def _async_skip_running(self, skip: RunningAreaSkip) -> None:
        """Save the skip of the area being cleaned, then let its leg stop it.

        Nothing changes in memory unless the save succeeds, so the area is
        never stopped without its skip on record.
        """
        progress = self.run.progress
        queue = self._queue()
        area = queue.legs()[skip.leg_index]
        assert isinstance(area, AreaLeg)
        event = AreaSkipped(skip.leg_index)
        _, write = transition(progress.run, event)
        save = asyncio.ensure_future(self._async_save(queue, None, area, write.fields))

        def committed(done: asyncio.Future[None]) -> None:
            # Runs once the save ends, even if the caller was cancelled.
            if saved(done):
                progress.apply(event)
                skip.requested.set()
                self._announce(None, area)

        save.add_done_callback(committed)
        await async_settled(save)

    async def _async_edit_waiting(
        self,
        action: QueueAction,
        target: QueueTarget,
        cleaning_mode: str | None,
        coverage_setting: str | None,
    ) -> None:
        """Change the legs after the current one and announce a skip."""
        run = self.run
        progress = run.progress
        queue = self._queue()
        protected = self._protected()
        edited = edit_run_queue(
            queue,
            protected,
            action,
            target.kind,
            target.id,
            cleaning_mode=cleaning_mode,
            coverage_setting=coverage_setting,
        )
        skipped = target if action is QueueAction.SKIP else None
        skipped_area = (
            next(
                leg
                for leg in queue.legs()[protected + 1 :]
                if isinstance(leg, AreaLeg) and leg.area_id == target.id
            )
            if skipped is not None and skipped.kind == "area"
            else None
        )
        skipped_room = (
            next(room for room in run.rooms if room.room_id == target.id)
            if skipped is not None and skipped.kind == "room"
            else None
        )
        progress.apply(
            QueueEdited(
                edited, skipped_room.room_id if skipped_room is not None else None
            )
        )
        run.legs[:] = progress.checkpoint.legs()
        save = asyncio.ensure_future(
            self._async_save(edited, skipped_room, skipped_area)
        )
        try:
            await async_settled(save)
        finally:
            if saved(save):
                self._announce(skipped_room, skipped_area)
            else:
                # The skip's records roll back with a failed save, so the
                # change does too: a later checkpoint save must not store a
                # queue whose skip was never recorded. Only the change goes
                # back: what the run did meanwhile stays.
                progress.apply(
                    QueueEditFailed(
                        queue,
                        skipped_room.room_id if skipped_room is not None else None,
                    )
                )
                run.legs[:] = progress.checkpoint.legs()

    async def _async_save(
        self,
        edited: RunQueue,
        skipped_room: CleaningRoom | None,
        skipped_area: AreaLeg | None,
        fields: Mapping[str, Any] | None = None,
    ) -> None:
        """Store the queue and a skip's records with the running run's record."""
        run = self.run
        repository = run.manager.repository
        plan_id = str(run.call.data["plan_id"])

        def mutate() -> bool | None:
            stored = repository.run_record(run.serial_number, run.run_id)
            if stored is None or stored.live_checkpoint is None:
                return None
            draft = repository.draft_run(run.serial_number)
            checkpoint = draft["recovery_checkpoint"]
            checkpoint.update(edited.stored())
            checkpoint.update(fields or {})
            if skipped_room is not None:
                checkpoint["settled_room_ids"] = sorted(
                    stored.live_checkpoint.settled_room_ids | {skipped_room.room_id}
                )
                # A room leaves the legs once, so it is never listed twice.
                draft.setdefault("skipped_room_ids", []).append(skipped_room.room_id)
                settle_room_record(
                    run.manager.ledger.room(run.serial_number, plan_id, skipped_room),
                    global_room(
                        repository.robot(run.serial_number),
                        skipped_room.room_id,
                        skipped_room.name,
                    ),
                    "skipped",
                    run_id=run.run_id,
                    settled_at=dt_util.utcnow().isoformat(),
                )
            if skipped_area is not None:
                draft.setdefault("skipped_area_ids", []).append(skipped_area.area_id)
            return True

        if not await repository.async_mutate_and_save(run.serial_number, mutate):
            raise QueueChangeError("no_clean_running")


async def async_settled(save: asyncio.Future[None]) -> None:
    """Await ``save``; if the caller is cancelled, wait for it to end first.

    The repository finishes a save it began after its caller is cancelled,
    so the caller holds the checkpoint lock until the save has settled and
    only then knows whether to keep its change. Every cancellation waits.
    """
    cancelled = False
    while True:
        try:
            # Waiting never cancels the save.
            await asyncio.wait({save})
            break
        except asyncio.CancelledError:
            cancelled = True
    if cancelled:
        raise asyncio.CancelledError
    save.result()


def saved(save: asyncio.Future[None]) -> bool:
    """Return whether ``save`` ended and committed."""
    return save.done() and not save.cancelled() and save.exception() is None


@contextmanager
def queue_editing(run: EditableRun) -> Iterator[None]:
    """Let queue changes reach the run's waiting legs while it runs them."""
    editor = RunQueueEditor(run)
    control = run.manager.control
    control.set_queue_editor(run.serial_number, editor)
    try:
        yield
    finally:
        editor.closed = True
        control.set_queue_editor(run.serial_number, None)


def resolve_queue_target(
    identifier: str,
    rooms: Mapping[str, str],
    areas: Mapping[str, str],
    saved_areas: Mapping[str, str],
) -> QueueTarget:
    """Resolve a room or the run's custom area by ID, then by name.

    A name shared by two of them is refused. Only an identifier that names
    none of them is looked up among the other saved areas.
    """
    key = identifier.strip().casefold()
    groups: tuple[tuple[tuple[QueueTargetKind, Mapping[str, str]], ...], ...] = (
        (("room", rooms), ("area", areas)),
        (("area", saved_areas),),
    )
    for kinds in groups:
        for by_id in (True, False):
            matches = [
                QueueTarget(kind, item_id, name)
                for kind, names in kinds
                for item_id, name in names.items()
                if (item_id if by_id else name).strip().casefold() == key
            ]
            if len(matches) == 1:
                return matches[0]
            if matches:
                raise validation_error(
                    f"More than one room or area matches {identifier}",
                    "ambiguous_room",
                    {"room": identifier},
                )
    raise validation_error(
        f"Unknown Matic room(s): {identifier}",
        "unknown_rooms",
        {"rooms": identifier},
    )


def saved_area_names(robot: Mapping[str, Any]) -> dict[str, str]:
    """Return each saved custom area's name by ID."""
    areas = robot.get("areas")
    return {
        area_id: area["name"]
        for area_id, area in (areas.items() if isinstance(areas, Mapping) else ())
        if isinstance(area, Mapping) and isinstance(area.get("name"), str)
    }
