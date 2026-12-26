"""Runtime command ownership, cancellation and graceful-stop fences."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import (
    AsyncIterator,
    Callable,
    Coroutine,
    Iterator,
    Mapping,
)
from contextlib import asynccontextmanager, contextmanager
from contextvars import ContextVar
from datetime import timedelta
from time import monotonic
from typing import TYPE_CHECKING, Any

from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util import dt as dt_util

from . import native_history, plan_storage, plan_timing
from .client import StartConfirmation
from .const import DOMAIN
from .plan_model import PlanStopDecision, managed_stop_policy
from .plan_records import ActivePlan
from .plan_repository import PlanRepository
from .plan_schema import SmartStopPhase
from .run_actor import RobotActor, StopFence
from .run_stop_policy import ManagedStopPolicy

if TYPE_CHECKING:
    from .queue_edit import RunQueueEditor

_LOGGER = logging.getLogger(__name__)


class ManagedMotionReplacedError(HomeAssistantError):
    """A newer command superseded a managed plan command."""


class RunControl:
    """Fence robot commands and own managed task lifetimes."""

    def __init__(self, repository: PlanRepository) -> None:
        self.repository = repository
        self.actors: dict[str, RobotActor] = {}
        self.managed_stop_dispatch_transaction: ContextVar[
            tuple[str, int | None, int | None, str | None] | None
        ] = ContextVar(f"matic_managed_stop_dispatch_{id(self)}", default=None)
        self.stop_fence_sequence = 0

    def actor(self, serial_number: str) -> RobotActor:
        """Return the one actor that holds this robot's run state."""
        actor = self.actors.get(serial_number)
        if actor is None:
            actor = self.actors[serial_number] = RobotActor()
        return actor

    def lock(self, serial_number: str) -> asyncio.Lock:
        """Return the single-flight plan lock for one robot."""
        return self.actor(serial_number).lock

    def command_lock(self, serial_number: str) -> asyncio.Lock:
        """Serialize commands that can change one robot's active task."""
        return self.actor(serial_number).command_lock

    @callback
    def interrupt_confirmations(
        self, serial_number: str, *, pausing: bool = False
    ) -> None:
        """Wake current readbacks without poisoning subsequent commands."""
        actor = self.actor(serial_number)
        actor.confirmation_cancel.set()
        actor.confirmation_cancel = asyncio.Event()
        if not pausing:
            for signal in (actor.start_confirmation, actor.queue_confirmation):
                if signal is not None:
                    signal.set()

    @contextmanager
    def confirming_start(
        self, serial_number: str, signal: StartConfirmation | None = None
    ) -> Iterator[StartConfirmation]:
        """Expose one start under the command lock to Pause, Resume and Stop."""
        actor = self.actor(serial_number)
        actor.start_confirmation = confirmation = signal or StartConfirmation()
        try:
            yield confirmation
        finally:
            if actor.start_confirmation is confirmation:
                actor.start_confirmation = None

    @asynccontextmanager
    async def confirming_queue_edit(
        self, serial: str
    ) -> AsyncIterator[StartConfirmation]:
        """Expose the queue edit that holds the command lock to Pause and Stop."""
        edit = self.actor(serial).queue_confirmation = StartConfirmation()
        try:
            yield edit
        finally:
            self.actor(serial).queue_confirmation = None
            await edit.control_idle.wait()

    def confirmation_signal(self, serial_number: str) -> asyncio.Event:
        """Capture before admission so a queued command sees a later Pause or Stop."""
        return self.actor(serial_number).confirmation_cancel

    async def async_start_run(
        self,
        hass: HomeAssistant,
        run: Callable[[Callable[[str], None]], Coroutine[Any, Any, str]],
        name: str,
        *,
        wait: bool,
    ) -> str:
        """Start a plan run in the background and return its run_id.

        ``run`` receives the callback it calls once the robot has the run's
        first command. This returns then, or when the run ends first, and
        raises any error the run ended with before that. With ``wait`` it
        returns when the run ends, as a plan action did before runs started
        in the background. Cancelling the caller, such as a stopped automation,
        cancels the run only until the robot has its first command; after
        that the run goes on and a stop or unload ends it.

        The task starts eagerly, so a run is admitted or refused before this
        first waits. An admitted run registers itself with the robot's actor
        (``register_run_task``), which makes it the task unload stops and awaits.
        """
        started: asyncio.Future[str] = asyncio.get_running_loop().create_future()

        def mark_started(run_id: str) -> None:
            if not started.done():
                started.set_result(run_id)

        task = hass.async_create_background_task(
            run(mark_started), name, eager_start=True
        )
        task.add_done_callback(_retrieve_run_end)
        try:
            if not wait:
                await asyncio.wait((started, task), return_when=asyncio.FIRST_COMPLETED)
                if started.done():
                    return started.result()
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            if not started.done():
                task.cancel()
            raise

    @callback
    def mark_stop_pending(
        self,
        serial_number: str,
        duration_seconds: float = native_history.OEM_STOP_FENCE_SECONDS,
        *,
        run_id: str | None = None,
    ) -> None:
        """Fence replacement motion while Matic's native STOP settles."""
        self.arm_stop_pending(serial_number, duration_seconds, renew=True)
        self.repository.revoke(serial_number, plan_storage.STOP_FENCE_RUN_ID)
        self.repository.fence(
            serial_number,
            {
                plan_storage.STOP_FENCE_EXPIRES_AT: (
                    dt_util.utcnow() + timedelta(seconds=duration_seconds)
                ).isoformat(),
                **(
                    {plan_storage.STOP_FENCE_RUN_ID: run_id}
                    if run_id is not None
                    else {}
                ),
            },
        )

    async def async_mark_stop_pending(
        self,
        serial_number: str,
        duration_seconds: float = native_history.OEM_STOP_FENCE_SECONDS,
        *,
        run_id: str | None = None,
    ) -> None:
        """Persist an accepted OEM STOP before releasing command ownership."""
        if serial_number in self.repository.metadata_admission_closed:
            return
        self.mark_stop_pending(serial_number, duration_seconds, run_id=run_id)
        await self.repository.async_save_fences(serial_number)

    @callback
    def stop_pending(self, serial_number: str) -> bool:
        """Return whether an OEM stop countdown is still in its settle window."""
        actor = self.actor(serial_number)
        fence = actor.stop_fence
        if fence is None:
            return False
        if monotonic() >= fence.deadline:
            actor.stop_fence = None
            self.repository.revoke(
                serial_number,
                plan_storage.STOP_FENCE_EXPIRES_AT,
                plan_storage.STOP_FENCE_RUN_ID,
            )
            return False
        return True

    @callback
    def clear_stop_pending(self, serial_number: str) -> bool:
        """Clear a completed OEM stop fence after the robot reaches a stable state."""
        actor = self.actor(serial_number)
        removed = actor.stop_fence is not None
        actor.stop_fence = None
        return (
            self.repository.revoke(
                serial_number,
                plan_storage.STOP_FENCE_RUN_ID,
                plan_storage.STOP_FENCE_EXPIRES_AT,
            )
            or removed
        )

    def stop_fence_token(self, serial_number: str) -> int | None:
        """Return the identity of the current live STOP fence, if any."""
        if not self.stop_pending(serial_number):
            return None
        fence = self.actor(serial_number).stop_fence
        return fence.token if fence is not None else None

    def pending_stop_run_id(self, serial_number: str) -> str | None:
        """Restore only a live stop fence still belonging to the last managed run."""
        owner = self.repository.robot(serial_number).get(plan_storage.STOP_FENCE_RUN_ID)
        run = self.repository.last_run(serial_number)
        if (
            self.stop_pending(serial_number)
            and isinstance(owner, str)
            and run is not None
            and run.run_id == owner
            and run.outcome in {"running", "cancelled", "unverified", "failed"}
        ):
            return owner
        return None

    async def async_clear_stop_pending(
        self, serial_number: str, *, run_id: str | None = None
    ) -> None:
        """Persist removal of a fence after the robot becomes stable.

        When ``run_id`` is supplied, only that run may roll back its fence.
        This keeps a failed STOP from clearing a newer run's accepted fence.
        """
        if serial_number in self.repository.metadata_admission_closed or (
            run_id is not None
            and self.repository.robot(serial_number).get(plan_storage.STOP_FENCE_RUN_ID)
            != run_id
        ):
            return
        if self.clear_stop_pending(serial_number):
            await self.repository.async_save_fences(serial_number)

    async def async_clear_stop_pending_if_token(
        self, serial_number: str, stop_fence_token: int, *, run_id: str | None
    ) -> bool:
        """Clear an observed stop only if its original fence still owns it."""
        if serial_number in self.repository.metadata_admission_closed or (
            self.stop_fence_token(serial_number) != stop_fence_token
            or self.repository.robot(serial_number).get(plan_storage.STOP_FENCE_RUN_ID)
            != run_id
        ):
            return False
        self.clear_stop_pending(serial_number)
        await self.repository.async_save_fences(serial_number)
        return True

    @callback
    def arm_stop_pending(
        self, serial_number: str, duration_seconds: float, *, renew: bool = False
    ) -> None:
        """Restore one monotonic fence without changing its wall-clock expiry."""
        deadline = monotonic() + duration_seconds
        actor = self.actor(serial_number)
        current = actor.stop_fence
        if current is not None:
            deadline = max(deadline, current.deadline)
            if not renew:
                if deadline != current.deadline:
                    actor.stop_fence = StopFence(deadline=deadline, token=current.token)
                return
        self.stop_fence_sequence += 1
        actor.stop_fence = StopFence(deadline=deadline, token=self.stop_fence_sequence)

    @callback
    def forget_stop_state(self, serial_number: str) -> None:
        """Drop a removed robot's stop fence and Stop reservation."""
        actor = self.actor(serial_number)
        actor.stop_fence = None
        actor.stop_dispatch_reservation = None

    @callback
    def motion_generation(self, serial_number: str) -> int:
        """Read the ordering fence for a command that has not dispatched yet."""
        return self.actor(serial_number).motion_generation

    @callback
    def stop_request_generation(self, serial_number: str) -> int:
        """Read the fence for direct motion queued before a Stop request."""
        return self.actor(serial_number).stop_request_generation

    @callback
    def begin_managed_motion(self, serial_number: str) -> int:
        """Claim a generation token for one managed plan run."""
        self.require_command_admission(serial_number)
        actor = self.actor(serial_number)
        actor.motion_generation += 1
        actor.managed_motion = actor.motion_generation
        return actor.motion_generation

    @callback
    def managed_motion_is_current(self, serial_number: str, token: int) -> bool:
        """Return whether a plan still owns the robot's motion generation."""
        return self.actor(serial_number).managed_motion == token

    @callback
    def has_managed_task(self, serial_number: str) -> bool:
        """Return whether a plan run or persisted active room still exists."""
        return (
            self.lock(serial_number).locked()
            or self.repository.active_plan(serial_number) is not None
        )

    @callback
    def end_managed_motion(self, serial_number: str, token: int) -> None:
        """Release ownership without disturbing a newer replacement command."""
        actor = self.actor(serial_number)
        if actor.managed_motion == token:
            actor.managed_motion = None

    @callback
    def replace_managed_motion(self, serial_number: str) -> bool:
        """Transfer motion ownership to an admitted independent command."""
        actor = self.actor(serial_number)
        replaced = False
        if actor.start_confirmation is not None:
            actor.start_confirmation.set()
        if self.cancel(serial_number) or self._recovering(serial_number):
            actor.cancel_event.set()
            dispatch = self.managed_stop_dispatch_transaction.get()
            if dispatch is None or dispatch[0] != serial_number:
                actor.cancellation_reason = "motion_replaced"
                replaced = True
        self.cancel_reconciliation_tasks(serial_number)
        # Keep the settle countdown active, but revoke its persisted run owner:
        # replacement motion must not resume an obsolete dock watcher after a
        # Home Assistant restart.
        stop_owner_removed = self.repository.revoke(
            serial_number, plan_storage.STOP_FENCE_RUN_ID
        )
        reconciliation_removed = self.repository.revoke(
            serial_number, "pending_native_reconciliation"
        ) or bool(self.repository.native_history_saves.get(serial_number))
        reconciliation_removed = stop_owner_removed or reconciliation_removed
        if reconciliation_removed:
            self.repository.reconciliation_removal_pending.add(serial_number)
        actor.motion_generation += 1
        actor.managed_motion = None
        active = self.repository.active_plan(serial_number)
        if replaced and active is not None and active.room_id:
            self.repository.notify_listeners(serial_number)
        return reconciliation_removed

    @contextmanager
    def managed_stop_dispatch(
        self,
        serial_number: str,
        *,
        expected_generation: int | None = None,
        expected_stop_generation: int | None = None,
        run_id: str | None = None,
    ) -> Iterator[None]:
        """Keep an admitted physical Stop scoped to its original owner."""
        token = self.managed_stop_dispatch_transaction.set(
            (serial_number, expected_generation, expected_stop_generation, run_id)
        )
        try:
            yield
        finally:
            self.managed_stop_dispatch_transaction.reset(token)

    @callback
    def managed_stop_dispatch_generations(
        self, serial_number: str
    ) -> tuple[int, int] | None:
        """Return the expected generations for this task's managed Stop."""
        dispatch = self.managed_stop_dispatch_transaction.get()
        if (
            dispatch is None
            or dispatch[0] != serial_number
            or dispatch[1] is None
            or dispatch[2] is None
        ):
            return None
        return dispatch[1], dispatch[2]

    @callback
    def managed_stop_dispatch_run_id(self, serial_number: str) -> str | None:
        """Return the run captured when this Stop was admitted, if any."""
        dispatch = self.managed_stop_dispatch_transaction.get()
        if dispatch is None or dispatch[0] != serial_number:
            return None
        return dispatch[3]

    @callback
    def reserve_stop_dispatch(
        self,
        serial_number: str,
        *,
        expected_generation: int,
        expected_stop_generation: int,
    ) -> None:
        """Block RESUME until this accepted Stop reaches its dispatch path."""
        self.actor(serial_number).stop_dispatch_reservation = (
            expected_generation,
            expected_stop_generation,
        )

    @callback
    def release_stop_dispatch(
        self,
        serial_number: str,
        *,
        expected_generation: int,
        expected_stop_generation: int,
    ) -> None:
        """Release only the reservation owned by this Stop request."""
        actor = self.actor(serial_number)
        if actor.stop_dispatch_reservation == (
            expected_generation,
            expected_stop_generation,
        ):
            actor.stop_dispatch_reservation = None

    @callback
    def stop_dispatch_pending(self, serial_number: str) -> bool:
        """Return whether an accepted Stop is still crossing the HA service boundary."""
        return self.actor(serial_number).stop_dispatch_reservation is not None

    async def async_replace_managed_motion(self, serial_number: str) -> int:
        """Persist replacement ownership before its independent command runs."""
        reconciliation_removed = self.replace_managed_motion(serial_number)
        generation = self.motion_generation(serial_number)
        await self.async_persist_reconciliation_removal(
            serial_number, reconciliation_removed
        )
        return generation

    @callback
    def register_run_task(self, serial_number: str) -> None:
        """Tie the current managed run to config-entry lifecycle cleanup."""
        task = asyncio.current_task()
        if task is None:
            raise RuntimeError("managed plan has no current task")
        self.actor(serial_number).run_task = task

    @callback
    def set_queue_editor(
        self, serial_number: str, editor: RunQueueEditor | None
    ) -> None:
        """Publish or withdraw the running plan's queue editor."""
        self.actor(serial_number).queue_editor = editor

    @callback
    def unregister_run_task(self, serial_number: str) -> None:
        """Forget only the current run task, preserving a newer replacement."""
        actor = self.actor(serial_number)
        if actor.run_task is asyncio.current_task():
            actor.run_task = None
        actor.cancellation_reason = None

    @callback
    def register_reconciliation_task(
        self,
        serial_number: str,
        task: asyncio.Task[object],
        *,
        dock: bool = False,
        run_id: str | None = None,
    ) -> None:
        """Tie a late native-completion watcher to this robot's lifecycle."""
        actor = self.actor(serial_number)
        actor.reconciliation_tasks.add(task)
        if dock:
            actor.dock_watchers[task] = run_id

        def _discard(done: asyncio.Task[object]) -> None:
            # Cancelling the watchers already forgot them.
            if not actor.reconciliation_tasks:
                return
            actor.reconciliation_tasks.discard(done)
            if dock:
                actor.dock_watchers.pop(done, None)
                if not actor.dock_watchers and run_id is not None:
                    cleanups, actor.dock_scope_cleanups = actor.dock_scope_cleanups, {}
                    cleanup = cleanups.get(run_id)
                    if cleanup is not None:
                        set_scope, get_scope = cleanup
                        if get_scope is None or get_scope() == run_id:
                            set_scope(None)

        task.add_done_callback(_discard)

    @callback
    def dock_reconciliation_active(self, serial_number: str) -> bool:
        """Return whether a dock watcher still owns this robot's scope."""
        return bool(self.actor(serial_number).dock_watchers)

    @callback
    def defer_activity_scope_cleanup(
        self,
        serial_number: str,
        run_id: str,
        set_run_id: Callable[[str | None], None],
        get_run_id: Callable[[], str | None] | None,
    ) -> bool:
        """Release a run scope when its specific dock watcher terminates."""
        actor = self.actor(serial_number)
        tasks = tuple(
            task for task, owner in actor.dock_watchers.items() if owner == run_id
        )
        if not tasks or (get_run_id is not None and get_run_id() not in {None, run_id}):
            return False
        if get_run_id is not None and get_run_id() is None:
            set_run_id(run_id)

        remaining = set(tasks)

        def _release(done: asyncio.Task[object]) -> None:
            remaining.discard(done)
            if not remaining and (get_run_id is None or get_run_id() == run_id):
                set_run_id(None)

        for task in tasks:
            task.add_done_callback(_release)
        actor.dock_scope_cleanups[run_id] = (set_run_id, get_run_id)
        return True

    @callback
    def cancel_reconciliation_tasks(self, serial_number: str) -> None:
        """Cancel obsolete late-completion watchers without blocking."""
        actor = self.actor(serial_number)
        tasks, actor.reconciliation_tasks = actor.reconciliation_tasks, set()
        for task in tasks:
            task.cancel()
        actor.dock_watchers = {}
        actor.dock_scope_cleanups = {}

    def cancellation_reason(self, serial_number: str) -> str | None:
        """Return the lifecycle reason attached to the current cancellation."""
        return self.actor(serial_number).cancellation_reason

    @callback
    def run_ending(self, serial_number: str, run_id: str) -> asyncio.Future[None]:
        """Hold run ``run_id``'s dock closures until its ``plan_finished``."""
        return self.actor(serial_number).run_ends.setdefault(
            run_id, asyncio.get_running_loop().create_future()
        )

    async def async_wait_for_run_end(
        self, serial_number: str, run_id: str, running: bool
    ) -> None:
        """Wait for a running or ending run's ``plan_finished``; else return.

        A run already announced does not wait, even when its stored end
        failed to save and the record still reads running.
        """
        actor = self.actor(serial_number)
        if run_id != actor.ended_run_id and (running or run_id in actor.run_ends):
            # Waiters share the future; one cancelled waiter must not cancel it.
            await asyncio.wait((self.run_ending(serial_number, run_id),))

    @callback
    def run_ended(self, serial_number: str, run_id: str) -> None:
        """Release what waits for run ``run_id``, which ``run_ending`` held."""
        actor = self.actor(serial_number)
        actor.ended_run_id = run_id
        actor.run_ends.pop(run_id).set_result(None)

    @callback
    def mark_managed_stop(self, serial_number: str) -> None:
        """Name a graceful managed stop as the run's cancellation reason."""
        self.actor(serial_number).cancellation_reason = "managed_stop"

    async def async_cancel_and_wait(
        self, serial_number: str, *, preserve_run: bool = False
    ) -> None:
        """Interrupt a managed run and wait before its client can be closed.

        The run ends on its cancel event, which records why. A cancelled
        caller stops waiting, but neither cancels the run nor skips the
        cleanup after it: the run's watchers are still cancelled and its
        metadata settled once it ends, unless the entry was set up again
        meanwhile and they now belong to the new entry.
        """
        actor = self.actor(serial_number)
        task = actor.run_task
        run: asyncio.Task[Any] | None = None
        if task is not None and not task.done():
            if actor.cancellation_reason not in {"managed_stop", "motion_replaced"}:
                actor.cancellation_reason = (
                    "home_assistant_shutdown" if preserve_run else "config_entry_unload"
                )
            actor.finish_room_event.clear()
            actor.cancel_event.set()
            self.interrupt_confirmations(serial_number)
            if task is not asyncio.current_task():
                run = task
        teardown = asyncio.ensure_future(
            self._async_end_run(serial_number, run, actor.generation)
        )
        # The actor keeps the teardown alive after a cancelled caller.
        actor.teardowns.add(teardown)
        teardown.add_done_callback(actor.teardowns.discard)
        await asyncio.shield(teardown)

    async def _async_end_run(
        self, serial_number: str, run: asyncio.Task[Any] | None, generation: int
    ) -> None:
        """Wait for ``run`` to end, then cancel its watchers and settle metadata.

        A setup since ``generation`` owns the watchers and metadata now.
        """
        actor = self.actor(serial_number)
        if run is not None:
            await asyncio.gather(run, return_exceptions=True)
            if actor.generation != generation:
                return
        reconciliation_tasks = tuple(actor.reconciliation_tasks)
        actor.reconciliation_tasks = set()
        actor.dock_watchers = {}
        for reconciliation_task in reconciliation_tasks:
            reconciliation_task.cancel()
        if reconciliation_tasks:
            await asyncio.gather(*reconciliation_tasks, return_exceptions=True)

        await self.repository.async_wait_metadata_persistence(serial_number)

    async def async_close_command_admission_and_wait(self, serial_number: str) -> None:
        """Reject new external commands and wait for the current owner to exit."""
        actor = self.actor(serial_number)
        actor.command_admission = ("closed", actor.command_admission[1] + 1)
        async with actor.command_lock:
            pass

    @callback
    def begin_command_teardown(self, serial_number: str) -> None:
        """Fence external commands while current managed work settles."""
        actor = self.actor(serial_number)
        state, epoch = actor.command_admission
        if state == "open":
            actor.command_admission = ("managed_only", epoch + 1)

    @callback
    def command_admission_epoch(self, serial_number: str) -> int:
        """Return the current epoch for binding an admitted dispatch."""
        return self.actor(serial_number).command_admission[1]

    def require_command_admission(
        self,
        serial_number: str,
        *,
        managed_owner: bool = False,
        expected_epoch: int | None = None,
    ) -> None:
        """Raise when a command reaches dispatch after its owner has closed."""
        admission, epoch = self.actor(serial_number).command_admission
        if (
            (expected_epoch is not None and expected_epoch != epoch)
            or serial_number in self.repository.removed_robots
            or admission == "closed"
            or (admission == "managed_only" and not managed_owner)
        ):
            raise HomeAssistantError(
                "Robot commands are unavailable during unload",
                translation_domain=DOMAIN,
                translation_key="integration_unloading",
            )

    @asynccontextmanager
    async def external_command(self, serial_number: str) -> AsyncIterator[None]:
        """Admit one external command while holding its dispatch lock."""
        epoch = self.command_admission_epoch(serial_number)
        self.require_command_admission(serial_number, expected_epoch=epoch)
        async with self.command_lock(serial_number):
            start = self.actor(serial_number).start_confirmation
            if start is not None:
                await start.control_idle.wait()
            self.require_command_admission(serial_number, expected_epoch=epoch)
            yield

    @callback
    def reopen_metadata_admission(self, serial_number: str) -> None:
        """Reopen command and metadata admission after a failed config-entry unload."""
        self.repository.metadata_admission_closed.discard(serial_number)
        actor = self.actor(serial_number)
        actor.command_admission = ("open", actor.command_admission[1] + 1)

    @callback
    def activate_robot(self, serial_number: str) -> int:
        """Clear removal state when a config entry activates this robot."""
        self.repository.removed_robots.discard(serial_number)
        self.repository.metadata_admission_closed.discard(serial_number)
        actor = self.actor(serial_number)
        actor.command_admission = ("open", actor.command_admission[1] + 1)
        actor.generation += 1
        return actor.generation

    def robot_generation(self, serial_number: str) -> int:
        """Return the current config-entry generation for a robot."""
        return self.actor(serial_number).generation

    @asynccontextmanager
    async def external_motion(
        self,
        serial_number: str,
        *,
        expected_generation: int | None = None,
        expected_stop_generation: int | None = None,
        defer_persistence: Callable[[bool], None] | None = None,
    ) -> AsyncIterator[int | None]:
        """Replace managed ownership only for an admitted, current command."""
        epoch = self.command_admission_epoch(serial_number)
        self.require_command_admission(serial_number, expected_epoch=epoch)
        async with self.command_lock(serial_number):
            start = self.actor(serial_number).start_confirmation
            if start is not None:
                await start.control_idle.wait()
            self.require_command_admission(serial_number, expected_epoch=epoch)
            if (
                expected_generation is not None
                and self.motion_generation(serial_number) != expected_generation
            ) or (
                expected_stop_generation is not None
                and self.stop_request_generation(serial_number)
                != expected_stop_generation
            ):
                yield None
            else:
                reconciliation_removed = self.replace_managed_motion(serial_number)
                generation = self.motion_generation(serial_number)
                if defer_persistence is None:
                    await self.async_persist_reconciliation_removal(
                        serial_number, reconciliation_removed
                    )
                else:
                    defer_persistence(reconciliation_removed)
                yield generation

    @asynccontextmanager
    async def managed_command(
        self,
        serial_number: str,
        token: int,
        *,
        teardown_cleanup: bool = False,
    ) -> AsyncIterator[None]:
        """Serialize a plan command and reject a superseded generation."""
        async with self.command_lock(serial_number):
            self.require_command_admission(
                serial_number, managed_owner=teardown_cleanup
            )
            if not self.managed_motion_is_current(serial_number, token):
                raise ManagedMotionReplacedError("managed motion was replaced")
            reconciliation_removed = self.repository.revoke(
                serial_number, "pending_native_reconciliation"
            )
            await self.async_persist_reconciliation_removal(
                serial_number, reconciliation_removed
            )
            self.require_command_admission(
                serial_number, managed_owner=teardown_cleanup
            )
            if not self.managed_motion_is_current(serial_number, token):
                raise ManagedMotionReplacedError("managed motion was replaced")
            yield

    @asynccontextmanager
    async def managed_reconciliation(
        self, serial_number: str, token: int
    ) -> AsyncIterator[bool]:
        """Serialize a late-completion marker and report current ownership."""
        async with self.command_lock(serial_number):
            yield self.managed_motion_is_current(serial_number, token)

    def cancellation_event(self, serial_number: str) -> asyncio.Event:
        """Return the cancellation signal for the current managed run."""
        return self.actor(serial_number).cancel_event

    def finish_room_event(self, serial_number: str) -> asyncio.Event:
        """Return the graceful-stop signal for the current managed run."""
        return self.actor(serial_number).finish_room_event

    def _recovering(self, serial_number: str) -> bool:
        """Whether the stored run runs with a checkpoint a restart resumes."""
        run = self.repository.last_run(serial_number)
        return run is not None and run.live_checkpoint is not None

    def smart_stop_phase(self, serial_number: str) -> SmartStopPhase | None:
        """Return where the running run's accepted Smart Stop stands, else None.

        Smart Stop is pending while the checkpoint holds the after-room intent
        and the finish signal is set, until another command replaces the run.
        """
        run = self.repository.last_run(serial_number)
        checkpoint = run.live_checkpoint if run is not None else None
        if (
            run is None
            or checkpoint is None
            or checkpoint.stop_intent != "after_room"
            or not self.finish_room_event(serial_number).is_set()
            or self.cancellation_reason(serial_number) == "motion_replaced"
        ):
            return None
        active = self.repository.active_plan(serial_number)
        if active is None:
            return "returning_to_dock"
        if active.run_id != run.run_id:
            return None
        if active.status == "verifying":
            return "verifying_completion"
        return "finishing_room" if active.target["kind"] == "room" else "finishing_area"

    def active_smart_stop(
        self, serial_number: str, active: ActivePlan
    ) -> tuple[bool, int | None]:
        """The admitted entry policy used by both Stop and the live queue."""
        policy = active.stop_policy
        if policy is None:
            run = self.repository.last_run(serial_number)
            if run and run.run_id == active.run_id:
                policy = run.stop_policy or (
                    run.checkpoint.stop_policy if run.checkpoint else None
                )
        if policy is None:
            # Runs predating frozen policies can only recover their saved plan's rule.
            plan = (
                self.repository.robot(serial_number)["plans"].get(active.plan_id) or {}
            )
            policy = (
                ManagedStopPolicy.from_plan(plan)
                if isinstance(plan, Mapping)
                and (plan.get("rooms") or plan.get("entries"))
                else ManagedStopPolicy(legacy=managed_stop_policy(plan))
            )
        return policy.for_target(active.target)

    def smart_stop_decision(
        self, serial_number: str, active: ActivePlan
    ) -> PlanStopDecision:
        """Decide whether Stop will finish the active target before docking."""
        enabled, threshold = self.active_smart_stop(serial_number, active)
        if not enabled:
            return PlanStopDecision("immediate")
        progress = None
        if threshold is not None:
            progress = plan_timing.room_timing(
                self.repository.robot(serial_number), active, dt_util.utcnow()
            )["estimated_percent"]
        if not plan_timing.smart_stop_finishes_target(threshold, progress):
            return PlanStopDecision("immediate", progress, threshold)
        return PlanStopDecision("after_room", progress, threshold, target=active.target)

    @callback
    def prepare_run(self, serial_number: str) -> asyncio.Event:
        """Clear and return the cancellation signal for a new managed run."""
        actor = self.actor(serial_number)
        actor.cancel_event.clear()
        actor.cancellation_reason = None
        actor.finish_room_event.clear()
        return actor.cancel_event

    @callback
    def cancel(self, serial_number: str) -> bool:
        """Request cancellation and report whether a plan is active."""
        if not self.lock(serial_number).locked():
            return False
        self.finish_room_event(serial_number).clear()
        self.cancellation_event(serial_number).set()
        return True

    @callback
    def request_stop(
        self, serial_number: str, *, stop_now: bool = False
    ) -> PlanStopDecision:
        """Apply the active plan's immediate-or-after-room stop policy."""
        actor = self.actor(serial_number)
        actor.stop_request_generation += 1

        def fence_new_motion() -> None:
            actor.motion_generation += 1

        if stop_now and self.smart_stop_phase(serial_number) not in {
            "finishing_room",
            "finishing_area",
        }:
            # The current room may have completed between the UI read and
            # the explicit override. Keep the accepted graceful stop and
            # let its existing dock path finish without a duplicate dock.
            return PlanStopDecision("after_room")

        # Fence undispatched direct starts/resumes even if no managed lock is
        # held yet. A graceful stop keeps the current managed owner intact so
        # its active room can reach the room-boundary STOP.
        if not self.lock(serial_number).locked():
            fence_new_motion()
            if stop_now:
                self.finish_room_event(serial_number).clear()
                self.cancellation_event(serial_number).set()
                actor.cancellation_reason = "managed_stop"
                return PlanStopDecision("immediate")
            if self._recovering(serial_number):
                self.cancellation_event(serial_number).set()
                actor.cancellation_reason = "managed_stop"
                return PlanStopDecision("immediate")
            return PlanStopDecision("not_running")

        active = self.repository.active_plan(serial_number)
        if active is None:
            fence_new_motion()
            self.cancel(serial_number)
            # Keep a reason already given, as replacement or unload.
            actor.cancellation_reason = actor.cancellation_reason or "managed_stop"
            return PlanStopDecision("immediate")
        if actor.cancellation_reason == "motion_replaced":
            # An external command may already have replaced this persisted
            # plan's owner while its executor is still unwinding. In that
            # interval the active-plan snapshot is stale: honoring its
            # after-room policy would return without stopping the new owner.
            fence_new_motion()
            self.cancel(serial_number)
            return PlanStopDecision("immediate")
        if stop_now:
            fence_new_motion()
            self.finish_room_event(serial_number).clear()
            self.cancellation_event(serial_number).set()
            actor.cancellation_reason = "managed_stop"
            return PlanStopDecision("immediate")
        if self.finish_room_event(serial_number).is_set():
            return PlanStopDecision("after_room")
        decision = self.smart_stop_decision(serial_number, active)
        if decision.behavior == "immediate":
            fence_new_motion()
            self.cancel(serial_number)
            actor.cancellation_reason = actor.cancellation_reason or "managed_stop"
            return decision

        self.cancellation_event(serial_number).clear()
        self.finish_room_event(serial_number).set()
        return decision

    async def async_persist_reconciliation_removal(
        self, serial_number: str, removed: bool
    ) -> None:
        """Save a durable-marker removal before replacement motion dispatches."""
        pending_saves = tuple(
            self.repository.native_history_saves.get(serial_number, ())
        )
        if removed or pending_saves:
            self.repository.reconciliation_removal_pending.add(serial_number)
        if serial_number in self.repository.reconciliation_removal_pending:
            for done in pending_saves:
                await done.wait()
            # An import that saved while this command waited can bring its
            # marker back. Remove it again before persisting ownership.
            self.repository.revoke(serial_number, "pending_native_reconciliation")
            await self.repository.async_save_fences(serial_number)
            self.repository.reconciliation_removal_pending.discard(serial_number)


@callback
def _retrieve_run_end(task: asyncio.Task[Any]) -> None:
    """Retrieve the end of a run nobody awaits; plan_finished reports it."""
    if not task.cancelled() and (err := task.exception()) is not None:
        _LOGGER.debug("Managed cleaning run ended: %s", err)


def evidence_is_current(
    control: RunControl,
    serial_number: str,
    token: int,
    cancel_event: asyncio.Event | None,
    floor_is_current: Callable[[], bool] | None,
) -> bool:
    """Return whether a run still owns the motion and floor it credits."""
    return (
        (cancel_event is None or not cancel_event.is_set())
        and control.managed_motion_is_current(serial_number, token)
        and (floor_is_current is None or floor_is_current())
    )
