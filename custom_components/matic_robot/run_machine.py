"""A plan run's position in its queue and the checkpoint writes each step makes.

The executor feeds an event to ``transition`` and applies the writes it
returns to the run's recovery checkpoint; nothing else sets a run's phase or
queue position. The checkpoint stays the one durable record, in the format
restart recovery reads. After a restart, ``Restarted`` decides from that
record whether the run resumes and in which phase. The rooms a run completed
are its stored tally, which only ``count_room`` writes.
"""

from __future__ import annotations

import asyncio
import hashlib
from collections.abc import Awaitable, Callable, Collection, Mapping
from dataclasses import dataclass, field, replace
from datetime import datetime
from enum import StrEnum
from typing import Any

from .client import is_sha256_hex
from .plan_model import AreaLeg, stored_count
from .plan_queue import RunQueue
from .plan_records import LastRun, RecoveryCheckpoint

# Reason codes of a run whose every room and area has a result.
RUN_SETTLED_REASONS = frozenset({"all_rooms_verified", "all_rooms_settled"})


class RunPhase(StrEnum):
    """Where a durable run stands in its current leg, as checkpointed."""

    READY = "ready"
    DISPATCHING = "dispatching"
    STARTING = "starting"
    ACCEPTED = "accepted"
    VERIFYING = "verifying"
    HANDOFF = "handoff"


@dataclass(frozen=True, slots=True)
class Run:
    """The queue state a run checkpoints: its leg, phase and settled entries."""

    phase: RunPhase = RunPhase.READY
    leg_index: int = 0
    completed_room_ids: frozenset[str] = frozenset()
    finished_area_legs: frozenset[int] = frozenset()
    # Rooms settled without credit: owner skips and rooms the robot couldn't reach.
    settled_room_ids: frozenset[str] = frozenset()
    # Why a restarted run ends instead of resuming; None while it can go on.
    ended: str | None = None
    # Area legs the owner skipped while the robot cleaned them.
    skipped_area_legs: frozenset[int] = frozenset()
    # Finished area legs the robot gave up without cleaning.
    uncleaned_area_legs: frozenset[int] = frozenset()

    @classmethod
    def from_checkpoint(cls, checkpoint: RecoveryCheckpoint) -> Run:
        """Resume from the checkpoint restart recovery validated."""
        assert checkpoint.phase is not None and checkpoint.leg_index is not None
        return cls(
            RunPhase(checkpoint.phase),
            checkpoint.leg_index,
            checkpoint.completed_room_ids,
            checkpoint.finished_area_legs,
            checkpoint.settled_room_ids,
            skipped_area_legs=checkpoint.skipped_area_legs,
            uncleaned_area_legs=checkpoint.uncleaned_area_legs,
        )

    def all_settled(
        self, room_ids: Collection[str], area_legs: Collection[int]
    ) -> bool:
        """Return whether every room has a result and every area leg finished."""
        return set(room_ids) == self.completed_room_ids | self.settled_room_ids and (
            set(area_legs) <= self.finished_area_legs
        )

    @property
    def end_reason(self) -> str:
        """Name how a run whose every entry settled ended."""
        if self.settled_room_ids or self.uncleaned_area_legs:
            return "all_rooms_settled"
        return "all_rooms_verified"

    def position(self) -> dict[str, Any]:
        """Return the queue position as the checkpoint stores it."""
        return {
            "leg_index": self.leg_index,
            "phase": self.phase.value,
            "completed_room_ids": sorted(self.completed_room_ids),
            # Written once a room settles, so other checkpoints keep 0.6.0b1's keys.
            **(
                {"settled_room_ids": sorted(self.settled_room_ids)}
                if self.settled_room_ids
                else {}
            ),
        }


@dataclass(frozen=True, slots=True)
class HandoffEntered:
    """The run waits for the previous leg's mission to settle before a leg."""

    leg_index: int


@dataclass(frozen=True, slots=True)
class LegDispatching:
    """The run is about to send a leg's command."""

    leg_index: int


@dataclass(frozen=True, slots=True)
class DispatchRecorded:
    """The robot took a leg's command; a deadline means its start was seen."""

    dispatched_at: datetime
    completion_deadline: datetime | None
    native_identity: bytes | None
    history_baseline: frozenset[bytes] | None
    session_hash: str | None
    room_leg_breaks: frozenset[str] = frozenset()
    verification_deadline: datetime | None = None


@dataclass(frozen=True, slots=True)
class RoomVerified:
    """The robot's own history credited a room; ``counted`` is the stored tally."""

    counted: frozenset[str]


@dataclass(frozen=True, slots=True)
class RoomSettled:
    """A room ended without credit: the owner skipped it or it was unreachable."""

    room_id: str


@dataclass(frozen=True, slots=True)
class QueueEdited:
    """The owner changed legs the run has not started.

    ``skipped_room_id`` names a room the change took out of the run; it
    settles without credit. The editor saves the change itself.
    """

    queue: RunQueue
    skipped_room_id: str | None = None


@dataclass(frozen=True, slots=True)
class AreaSkipped:
    """The owner skipped the area leg the robot is cleaning.

    The leg ends the area's mission with STOP once this is saved, and the area
    settles without credit. The editor saves it itself.
    """

    leg_index: int


@dataclass(frozen=True, slots=True)
class QueueEditFailed:
    """The save of a queue change failed, so the change is taken back.

    The queue returns to ``queue`` and ``skipped_room_id`` is no longer
    settled. Anything else the run did while the save ran stays.
    """

    queue: RunQueue
    skipped_room_id: str | None = None


@dataclass(frozen=True, slots=True)
class AreaFinished:
    """A custom area's own mission ended; the last leg saves at once."""

    leg_index: int
    last_leg: bool
    # False when the robot gave the area up.
    cleaned: bool = True


@dataclass(frozen=True, slots=True)
class LegVerifying:
    """A leg's mission ended; its history is read until ``deadline``."""

    deadline: datetime


@dataclass(frozen=True, slots=True)
class LegVerified:
    """A leg's rooms are settled and the next leg waits for its handoff.

    ``history`` is the robot's session history at this boundary, or None when
    it could not be read, which leaves the next leg unable to start.
    ``revision`` fingerprints the robot's inactive session marker, which the
    next start must still match; None when it could not be read.
    """

    next_leg_index: int
    history: frozenset[bytes] | None
    revision: str | None


@dataclass(frozen=True, slots=True)
class Restarted:
    """Home Assistant started again and found ``record``, the stored running run.

    Fed to a fresh ``Run()``, it resumes the run at its checkpointed position,
    or ends it with a reason code when the checkpoint cannot authorize more.
    """

    record: LastRun


type RunEvent = (
    HandoffEntered
    | LegDispatching
    | DispatchRecorded
    | RoomVerified
    | RoomSettled
    | QueueEdited
    | AreaSkipped
    | QueueEditFailed
    | AreaFinished
    | LegVerifying
    | LegVerified
    | Restarted
)


@dataclass(frozen=True, slots=True)
class CheckpointWrite:
    """Fields to set and drop on the checkpoint.

    The executor saves the checkpoint when ``save`` is true; a write with
    ``save`` false waits for a later save, or the ledger saves it with a room
    record.
    """

    fields: Mapping[str, Any]
    drop: tuple[str, ...] = ()
    save: bool = True

    def apply(self, checkpoint: dict[str, Any]) -> None:
        """Set and drop this write's fields on ``checkpoint``."""
        checkpoint.update(self.fields)
        for key in self.drop:
            checkpoint.pop(key, None)

    def applied(self, checkpoint: RecoveryCheckpoint) -> RecoveryCheckpoint:
        """Return ``checkpoint`` with this write's fields set and dropped."""
        stored = checkpoint.stored()
        self.apply(stored)
        return RecoveryCheckpoint.parse(stored)


def transition(run: Run, event: RunEvent) -> tuple[Run, CheckpointWrite]:
    """Return the run after ``event`` and the checkpoint write it needs."""
    match event:
        case HandoffEntered(leg_index):
            return _moved(run, RunPhase.HANDOFF, leg_index)
        case LegDispatching(leg_index):
            return _moved(run, RunPhase.DISPATCHING, leg_index)
        case DispatchRecorded():
            phase = (
                RunPhase.STARTING
                if event.completion_deadline is None
                else RunPhase.ACCEPTED
            )
            verification_deadline = event.verification_deadline
            if verification_deadline is not None:
                phase = RunPhase.VERIFYING
            return replace(run, phase=phase), CheckpointWrite(
                {
                    "phase": phase.value,
                    "dispatched_at": event.dispatched_at.isoformat(),
                    "completion_deadline": event.completion_deadline.isoformat()
                    if event.completion_deadline is not None
                    else None,
                    "native_identity_hash": _digest(event.native_identity)
                    if event.native_identity
                    else None,
                    "session_hash": event.session_hash,
                    "history_baseline": _digests(event.history_baseline),
                    **(
                        {
                            "room_leg_breaks": sorted(event.room_leg_breaks),
                            "verification_deadline": verification_deadline.isoformat(),
                        }
                        if verification_deadline is not None
                        else {}
                    ),
                }
            )
        case RoomVerified(counted):
            # The ledger saved the room with its record.
            return replace(run, completed_room_ids=counted), CheckpointWrite(
                {}, save=False
            )
        case RoomSettled(room_id):
            # Saved at once: the last leg has no next position to carry it.
            settled = replace(run, settled_room_ids=run.settled_room_ids | {room_id})
            return settled, CheckpointWrite(
                {
                    "completed_room_ids": sorted(settled.completed_room_ids),
                    "settled_room_ids": sorted(settled.settled_room_ids),
                }
            )
        case QueueEdited(queue, skipped_room_id):
            edited = run
            if skipped_room_id is not None:
                edited = replace(
                    run, settled_room_ids=run.settled_room_ids | {skipped_room_id}
                )
            return edited, CheckpointWrite(
                {
                    **queue.stored(),
                    **(
                        {"settled_room_ids": sorted(edited.settled_room_ids)}
                        if edited.settled_room_ids
                        else {}
                    ),
                },
                save=False,
            )
        case AreaSkipped(leg_index):
            skipped = run.skipped_area_legs | {leg_index}
            return replace(run, skipped_area_legs=skipped), CheckpointWrite(
                {"skipped_area_legs": sorted(skipped)}, save=False
            )
        case QueueEditFailed(queue, skipped_room_id):
            restored = replace(
                run, settled_room_ids=run.settled_room_ids - {skipped_room_id}
            )
            still_settled = sorted(restored.settled_room_ids)
            return restored, CheckpointWrite(
                {
                    **queue.stored(),
                    **({"settled_room_ids": still_settled} if still_settled else {}),
                },
                drop=() if still_settled else ("settled_room_ids",),
                save=False,
            )
        case AreaFinished(leg_index, last_leg, cleaned):
            finished = run.finished_area_legs | {leg_index}
            uncleaned = run.uncleaned_area_legs | (
                frozenset() if cleaned else {leg_index}
            )
            # No handoff save follows the last leg, so it saves now; a
            # restart before finalization then still completes the run.
            return replace(
                run, finished_area_legs=finished, uncleaned_area_legs=uncleaned
            ), CheckpointWrite(
                {
                    "finished_area_legs": sorted(finished),
                    **({"uncleaned_area_legs": sorted(uncleaned)} if uncleaned else {}),
                },
                save=last_leg,
            )
        case LegVerifying(deadline):
            # The ledger saves it with the room's verifying record.
            return replace(run, phase=RunPhase.VERIFYING), CheckpointWrite(
                {
                    "phase": RunPhase.VERIFYING.value,
                    "verification_deadline": deadline.isoformat(),
                },
                save=False,
            )
        case Restarted(record):
            return _restarted(record), CheckpointWrite({}, save=False)
    moved, write = _moved(run, RunPhase.HANDOFF, event.next_leg_index)
    return moved, CheckpointWrite(
        {
            **write.fields,
            "handoff_revision": event.revision,
            "handoff_history": _digests(event.history),
        },
        drop=("verification_deadline",),
    )


@dataclass(slots=True)
class RunProgress:
    """A run and its checkpoint, which each event moves together.

    ``save`` stores the checkpoint whenever a write asks for it. Saves take
    ``lock`` and store the checkpoint as it is once they hold it, so a save
    that waited never stores an older checkpoint over a newer one.
    """

    run: Run
    checkpoint: RecoveryCheckpoint
    save: Callable[[Mapping[str, Any]], Awaitable[None]]
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)

    def apply(self, event: RunEvent) -> CheckpointWrite:
        """Move the run and apply the write to the checkpoint, without saving."""
        self.run, write = transition(self.run, event)
        self.checkpoint = write.applied(self.checkpoint)
        return write

    async def advance(self, event: RunEvent) -> CheckpointWrite:
        """Move the run and save the checkpoint when its write asks."""
        write = self.apply(event)
        if write.save:
            async with self.lock:
                await self.save(self.checkpoint.stored())
        return write


def count_room(run: dict[str, Any], room_id: str) -> bool:
    """Count a completed room in a stored run once; False when already counted.

    The only writer of ``completed_room_count`` and the checkpoint's
    ``completed_room_ids``. A finished run has no checkpoint, so only its
    count moves. The count never exceeds the run's room count.
    """
    checkpoint = run.get("recovery_checkpoint")
    if isinstance(checkpoint, dict):
        counted = checkpoint.setdefault("completed_room_ids", [])
        if room_id in counted:
            return False
        counted.append(room_id)
    run["completed_room_count"] = min(
        stored_count(run, "completed_room_count") + 1,
        stored_count(run, "room_count"),
    )
    return True


def stored_instant(value: Any) -> datetime | None:
    """Return a checkpointed time, or None when it is unreadable or naive."""
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    return parsed if parsed.tzinfo is not None else None


def _restarted(record: LastRun) -> Run:
    """Resume a stored run, or end it, checking in the order recovery always has.

    Only an accepted, verifying or handoff checkpoint, or a dispatch with its
    saved session fingerprint, can resume. A checkpoint without
    ``mixed_settings`` predates 0.5 and is unverified. A malformed record
    raises, as it always has.
    """
    checkpoint = record.checkpoint
    assert checkpoint is not None
    unverified = Run(ended="restart_checkpoint_unverified")
    stop_requested = Run(ended="restart_stop_requested")
    if checkpoint.stop_intent in {"immediate", "not_running"}:
        return stop_requested
    phase = checkpoint.phase
    mixed_dispatch = phase == RunPhase.DISPATCHING and is_sha256_hex(
        checkpoint.mixed_initial_session_hash
    )
    if (
        checkpoint.version != 1
        or not checkpoint.mixed_settings
        or (
            phase not in {RunPhase.ACCEPTED, RunPhase.VERIFYING, RunPhase.HANDOFF}
            and not mixed_dispatch
        )
    ):
        return unverified
    verifying = phase == RunPhase.VERIFYING
    handoff = phase == RunPhase.HANDOFF
    if handoff and checkpoint.stop_intent == "after_room":
        # The preceding leg is already credited. A persisted graceful stop
        # must not wait for native settlement or resume the queue.
        return stop_requested
    if verifying and stored_instant(checkpoint.verification_deadline or "") is None:
        return unverified
    rooms = checkpoint.cleaning_rooms()
    room_ids = {room.room_id for room in rooms}
    legs = checkpoint.legs()
    area_legs = {index for index, leg in enumerate(legs) if isinstance(leg, AreaLeg)}
    saved = Run(
        completed_room_ids=checkpoint.completed_room_ids,
        settled_room_ids=checkpoint.settled_room_ids,
        finished_area_legs=checkpoint.finished_area_legs,
        uncleaned_area_legs=checkpoint.uncleaned_area_legs,
    )
    if (
        (rooms or area_legs)
        and saved.all_settled(room_ids, area_legs)
        and len(room_ids) == len(rooms) == record.room_count
        and record.completed_room_count == len(saved.completed_room_ids)
    ):
        # Room results and area finishes are saved before the checkpoint
        # records them, so a crash before finalization keeps the completion.
        return Run(ended=saved.end_reason)
    leg_index = checkpoint.leg_index
    if (
        leg_index is None
        or leg_index < 0
        or leg_index >= len(legs)
        or (
            handoff
            and (
                leg_index == 0
                or not {
                    room.room_id
                    for leg in legs[:leg_index]
                    if isinstance(leg, list)
                    for room in leg
                }.issubset(saved.completed_room_ids | saved.settled_room_ids)
                or not {index for index in area_legs if index < leg_index}.issubset(
                    saved.finished_area_legs
                )
            )
        )
    ):
        return unverified
    if isinstance(legs[leg_index], AreaLeg) and (verifying or mixed_dispatch):
        # An area is its own mission: it is never verified from history and
        # never part of a mixed room dispatch.
        return unverified
    fingerprint = (
        checkpoint.mixed_initial_session_hash
        if mixed_dispatch
        else checkpoint.native_identity_hash
    )
    if not is_sha256_hex(fingerprint) and (
        not (verifying or handoff)
        or not isinstance(ended_leg := legs[leg_index - int(handoff)], list)
        or len(ended_leg) != 1
        or ended_leg[0].room_id not in checkpoint.room_leg_breaks
        or not is_sha256_hex(checkpoint.session_hash)
    ):
        return unverified
    if not mixed_dispatch and not handoff:
        # A handoff has no accepted dispatch for its next leg yet.
        if stored_instant(checkpoint.dispatched_at) is None:
            return unverified
        deadline = checkpoint.completion_deadline
        if not verifying and (deadline is None or stored_instant(deadline) is None):
            return unverified
    return Run.from_checkpoint(checkpoint)


def _moved(run: Run, phase: RunPhase, leg_index: int) -> tuple[Run, CheckpointWrite]:
    moved = replace(run, phase=phase, leg_index=leg_index)
    return moved, CheckpointWrite(moved.position())


def _digest(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def _digests(values: frozenset[bytes] | None) -> list[str] | None:
    return sorted(_digest(value) for value in values) if values is not None else None
