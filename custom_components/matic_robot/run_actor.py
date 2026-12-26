"""Runtime state for one robot's command and run ownership."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Literal

if TYPE_CHECKING:
    from .client import StartConfirmation
    from .queue_edit import RunQueueEditor


@dataclass(frozen=True, slots=True)
class StopFence:
    """One live native STOP fence and the identity of its accepted command."""

    deadline: float
    token: int


_CommandAdmission = tuple[Literal["open", "managed_only", "closed"], int]


_OPEN_COMMAND_ADMISSION: _CommandAdmission = ("open", 0)


_ScopeCleanup = tuple[Callable[[str | None], None], Callable[[], str | None] | None]


@dataclass(eq=False, slots=True)
class RobotActor:
    """One robot's run state: its run, motion ownership, fences and watchers.

    ``RunControl``'s methods are its only writers. Each change is one
    synchronous step on the event loop, so one robot's changes never
    interleave, and the robot's lock admits one run at a time.
    """

    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    command_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    cancel_event: asyncio.Event = field(default_factory=asyncio.Event)
    confirmation_cancel: asyncio.Event = field(default_factory=asyncio.Event)
    start_confirmation: StartConfirmation | None = None
    # The queue edit holding the command lock, if one is being confirmed.
    queue_confirmation: StartConfirmation | None = None
    finish_room_event: asyncio.Event = field(default_factory=asyncio.Event)
    motion_generation: int = 0
    stop_request_generation: int = 0
    managed_motion: int | None = None
    stop_dispatch_reservation: tuple[int, int] | None = None
    run_task: asyncio.Task[Any] | None = None
    reconciliation_tasks: set[asyncio.Task[object]] = field(default_factory=set)
    # Dock watchers, a subset of reconciliation_tasks, with each one's run.
    dock_watchers: dict[asyncio.Task[object], str | None] = field(default_factory=dict)
    dock_scope_cleanups: dict[str, _ScopeCleanup] = field(default_factory=dict)
    # Dock closures waiting for a run's plan_finished, by run.
    run_ends: dict[str, asyncio.Future[None]] = field(default_factory=dict)
    ended_run_id: str | None = None
    command_admission: _CommandAdmission = _OPEN_COMMAND_ADMISSION
    generation: int = 0
    cancellation_reason: str | None = None
    stop_fence: StopFence | None = None
    # Unload cleanups that go on after their caller stopped waiting.
    teardowns: set[asyncio.Future[None]] = field(default_factory=set)
    # Edits the running plan's legs that have not started, while it runs them.
    queue_editor: RunQueueEditor | None = None
