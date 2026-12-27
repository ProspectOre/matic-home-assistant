"""Admit a Stop, then send the stopped robot home once its native task settles.

Matic's firmware owns a graceful countdown after an accepted STOP and docks
only once it expires.  A DOCK sent while that task is still running is
reinterpreted as recharge-and-resume, which is why the integration lets STOP
own the return.  Once the task has actually ended there is nothing left to
resume, so a DOCK then simply sends the robot home: measured live on firmware
v172.12, stop-to-docked falls from 11.5 minutes to under one.

The watcher is deliberately evidence-driven and fails closed.  It docks only
while the robot is idle, the robot's own session reports inactive, and this
stop still owns the fence; anything else leaves the firmware countdown in
charge exactly as before.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from contextlib import asynccontextmanager, contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from enum import Enum, auto
from functools import partial
from time import monotonic
from typing import TYPE_CHECKING, Protocol, cast

from homeassistant.core import Context, HomeAssistant
from homeassistant.exceptions import ServiceValidationError

from .client import MaticError, RobotOperationalState, UserCommand
from .const import DOMAIN
from .native_history import OEM_STOP_FENCE_SECONDS
from .plan_schema import RunTarget
from .plans import CleaningPlanManager

if TYPE_CHECKING:
    from . import MaticConfigEntry

DOCK_SETTLE_POLL_SECONDS = 3
DOCK_SETTLE_TIMEOUT_SECONDS = OEM_STOP_FENCE_SECONDS
DOCK_CONFIRM_TIMEOUT_SECONDS = OEM_STOP_FENCE_SECONDS
# Pushed state can still show the pre-STOP task for one publish. Keep
# that stale edge from abandoning the settlement watcher, but stop waiting if
# cleaning or pause persists long enough to be replacement work.
DOCK_SETTLE_TRANSITION_GRACE_SECONDS = 60
DOCK_CONFIRM_TRANSITION_GRACE_SECONDS = DOCK_SETTLE_TRANSITION_GRACE_SECONDS

SETTLED_STATE = "idle"
ERROR_STATE = "error"
HOMEWARD_STATES = frozenset({"docked", "returning", "charging"})
DOCKED_STATES = frozenset({"docked", "charging"})
REPLACEMENT_STATES = frozenset({"cleaning", "paused"})
# Without a task to resume, DOCK then only sends the robot home.
DOCKABLE_STATES = HOMEWARD_STATES | {SETTLED_STATE}
# A stopped robot with a full bag reports an error where it stands.
SAMPLED_STATES = HOMEWARD_STATES | {SETTLED_STATE, ERROR_STATE}

_LOGGER = logging.getLogger(__name__)


@dataclass(slots=True)
class StopTransmission:
    """Record whether a service's physical command reached the transport."""

    sent: bool = False


_STOP_TRANSMISSION: ContextVar[StopTransmission | None] = ContextVar(
    "matic_stop_transmission", default=None
)


@contextmanager
def track_stop_transmission() -> Iterator[StopTransmission]:
    """Track the command sent by the nested vacuum service call."""
    transmission = StopTransmission()
    token = _STOP_TRANSMISSION.set(transmission)
    try:
        yield transmission
    finally:
        _STOP_TRANSMISSION.reset(token)


def mark_stop_transmitted() -> None:
    """Record a written command for the enclosing service, if any."""
    transmission = _STOP_TRANSMISSION.get()
    if transmission is not None:
        transmission.sent = True


class StopReturnClient(Protocol):
    """The small part of the robot client this watcher needs."""

    async def async_get_active_cleaning_session_state(self) -> bool | None:
        """Return whether the robot still owns an active cleaning task."""

    async def async_get_state(self) -> object:
        """Read one fresh operational snapshot directly from the robot."""

    async def async_send_user_command(self, command: UserCommand) -> None:
        """Send one vetted user command to the robot."""


async def _async_native_settled_state(
    native_active: Callable[[], Awaitable[bool | None]],
    fresh_state: Callable[[], Awaitable[object]],
) -> str | None:
    """Return a fresh state name once the native task reports inactive, else None."""
    try:
        active = await native_active()
    except MaticError as err:
        _LOGGER.debug(
            "Native Matic stop settlement unreadable (%s)", type(err).__name__
        )
        return None
    if active is not False:
        return None
    try:
        confirmed = await fresh_state()
    except MaticError as err:
        _LOGGER.debug("Fresh Matic stop state unreadable (%s)", type(err).__name__)
        return "unknown"
    return _fresh_state_name(confirmed)


async def async_native_stop_is_settled(
    hass: HomeAssistant,
    native_active: Callable[[], Awaitable[bool | None]],
    entity_id: str,
    *,
    fresh_state: Callable[[], Awaitable[object]],
    allowed_states: frozenset[str] = DOCKED_STATES,
) -> bool:
    """Require native inactivity followed by a direct, fresh robot snapshot."""
    fresh = await _async_native_settled_state(native_active, fresh_state)
    if fresh not in allowed_states:
        return False
    cached = hass.states.get(entity_id)
    return cached is not None and cached.state not in REPLACEMENT_STATES


def _fresh_state_name(state: object) -> str:
    """Classify only operational fields present in the direct snapshot."""
    flags = ("returning", "cleaning", "paused", "charging", "charging_idle")
    values = tuple(getattr(state, flag, None) for flag in flags)
    errors = getattr(state, "blocking_error_codes", None)
    if any(type(value) is not bool for value in values) or not isinstance(
        errors, tuple
    ):
        return "unknown"
    returning, cleaning, paused, charging, charging_idle = values
    if returning:
        return "returning"
    if cleaning:
        return "cleaning"
    if paused:
        return "paused"
    if charging:
        return "charging"
    if charging_idle:
        return "docked"
    if getattr(state, "lid_open", False):
        # Somebody is at the robot. It is asked again once the lid is closed.
        return "lid_open"
    if errors and getattr(state, "asks_only_for_care", False) is not True:
        return ERROR_STATE
    # A full bag keeps a stopped robot from cleaning, not from driving home.
    return SETTLED_STATE


async def async_settled_state(client: StopReturnClient) -> str | None:
    """Ask the robot for its state; None unless it says that no task is left."""
    return await _async_native_settled_state(
        client.async_get_active_cleaning_session_state, client.async_get_state
    )


def dock_held(
    state: RobotOperationalState, settled: str | None
) -> ServiceValidationError | None:
    """Say why a robot that stands with an error was not sent home.

    ``settled`` is the robot's own answer: one that is on its way, or at work
    again, is not held.
    """
    if settled in DOCKABLE_STATES or settled in REPLACEMENT_STATES:
        return None
    if settled in (None, "unknown") and state.asks_only_for_care:
        # Seen on a stopped robot with a full bag: the new bag alone cleared
        # nothing. Resumed in the Matic app it cleaned on, and then went home.
        return ServiceValidationError(
            "The robot still holds its clean. Fix what it reports, press Resume "
            "in the Matic app, then send it home",
            translation_domain=DOMAIN,
            translation_key="dock_held_by_alert",
        )
    return ServiceValidationError(
        "The robot reports a problem, so it can't go home. Fix it, then try again",
        translation_domain=DOMAIN,
        translation_key="dock_held_by_problem",
    )


async def async_clear_ownerless_stop_if_settled(
    hass: HomeAssistant,
    *,
    native_active: Callable[[], Awaitable[bool | None]],
    fresh_state: Callable[[], Awaitable[object]],
    manager: CleaningPlanManager,
    serial_number: str,
    entity_id: str,
) -> bool:
    """Clear only the captured ownerless fence after native dock settlement."""
    stop_fence_token = manager.control.stop_fence_token(serial_number)
    if stop_fence_token is None:
        return False
    if not await async_native_stop_is_settled(
        hass,
        native_active,
        entity_id,
        fresh_state=fresh_state,
        allowed_states=DOCKED_STATES,
    ):
        return False
    return await manager.control.async_clear_stop_pending_if_token(
        serial_number, stop_fence_token, run_id=None
    )


class _Settlement(Enum):
    """What one settlement sample lets the watcher do."""

    ABANDON = auto()  # Another command owns the robot: the firmware keeps STOP.
    MOVING = auto()  # Replacement work, or a late report of the stopped task.
    WAIT = auto()
    REFRESH = auto()  # Refresh state before the next sample.
    SETTLING = auto()  # The robot said the task ended but is not at rest yet.
    DOCKED = auto()  # Already home: settle without DOCK.
    DOCK = auto()


async def _async_sample_settlement(
    client: StopReturnClient,
    cached_state: str,
    objection: Callable[[], _Settlement | None],
) -> _Settlement:
    """Classify a settled-looking STOP from the robot's own evidence.

    Runs under the command lock. A replacement invalidates the fence before
    waiting for that lock, so ``objection`` is asked before the native reads
    and again before acting on them: a late inactive result cannot DOCK.
    """
    if (objected := objection()) is not None:
        return objected
    fresh = await _async_native_settled_state(
        client.async_get_active_cleaning_session_state, client.async_get_state
    )
    if fresh is None:
        # A cached homeward value can outlive the task while the native probe
        # is active or unreadable. Retry within the bound; never DOCK until
        # native inactivity is authoritative.
        if cached_state in HOMEWARD_STATES:
            return _Settlement.REFRESH
        return _Settlement.WAIT
    if (objected := objection()) is not None:
        return objected
    if fresh in REPLACEMENT_STATES:
        return _Settlement.MOVING
    if fresh not in DOCKED_STATES and fresh != SETTLED_STATE:
        # A failed, opaque or still-returning snapshot is not permission to
        # DOCK or clear the fence; the next fresh sample can settle it.
        return _Settlement.REFRESH if fresh == "unknown" else _Settlement.SETTLING
    return _Settlement.DOCKED if fresh in DOCKED_STATES else _Settlement.DOCK


async def _async_send_dock(
    client: StopReturnClient,
    run_id: str | None,
    set_run_id: Callable[[str | None], None] | None,
) -> bool:
    """Send DOCK in the run's journal scope; False if the robot refused it."""
    if set_run_id is not None and run_id is not None:
        set_run_id(run_id)
    try:
        await client.async_send_user_command(UserCommand.DOCK)
    except MaticError as err:
        _LOGGER.warning(
            "Unable to dock Matic after its stop settled (%s)", type(err).__name__
        )
        return False
    return True


async def _async_settle_fenced_stop(
    hass: HomeAssistant,
    client: StopReturnClient,
    manager: CleaningPlanManager,
    serial_number: str,
    entity_id: str,
    stop_fence_token: int,
    run_id: str | None,
    on_docked: Callable[[], Awaitable[bool | None]] | None,
) -> bool:
    """Settle a captured STOP fence once the robot is natively done and home."""
    if not await async_native_stop_is_settled(
        hass,
        client.async_get_active_cleaning_session_state,
        entity_id,
        fresh_state=client.async_get_state,
    ):
        return False
    if on_docked is not None:
        return (await on_docked()) is not False
    if run_id is None:
        return bool(
            await manager.control.async_clear_stop_pending_if_token(
                serial_number, stop_fence_token, run_id=None
            )
        )
    # A run's fence settles only through that run's finalizer.
    return False


async def async_dock_when_stop_settles(
    hass: HomeAssistant,
    *,
    client: StopReturnClient,
    refresh: Callable[[], Awaitable[None]],
    manager: CleaningPlanManager,
    serial_number: str,
    entity_id: str,
    run_id: str | None = None,
    set_run_id: Callable[[str | None], None] | None = None,
    get_run_id: Callable[[], str | None] | None = None,
    on_docked: Callable[[], Awaitable[bool | None]] | None = None,
    stop_fence_token: int | None = None,
) -> bool:
    """Dock once the stopped task ends and report whether DOCK was sent."""
    started = monotonic()
    deadline = started + DOCK_SETTLE_TIMEOUT_SECONDS
    transition_grace_deadline = min(
        deadline, started + DOCK_SETTLE_TRANSITION_GRACE_SECONDS
    )
    # Only the robot's own answer proves this: cached state can predate the start.
    task_ended = False
    settle = (
        on_docked
        if stop_fence_token is None
        else partial(
            _async_settle_fenced_stop,
            hass,
            client,
            manager,
            serial_number,
            entity_id,
            stop_fence_token,
            run_id,
            on_docked,
        )
    )

    def owns_stop_fence() -> bool:
        if not manager.control.stop_pending(serial_number):
            return False
        return (
            stop_fence_token is None
            or manager.control.stop_fence_token(serial_number) == stop_fence_token
        )

    async def release_fence() -> None:
        """Drop this stop's fence: somebody has set the robot to work again."""
        if stop_fence_token is not None:
            await manager.control.async_clear_stop_pending_if_token(
                serial_number, stop_fence_token, run_id=run_id
            )

    def objection() -> _Settlement | None:
        """Return why the robot may not be docked on what is known now."""
        latest = hass.states.get(entity_id)
        if latest is None or not owns_stop_fence():
            return _Settlement.ABANDON
        return _Settlement.MOVING if latest.state in REPLACEMENT_STATES else None

    try:
        while True:
            if not owns_stop_fence():
                return False
            now = monotonic()
            step = _Settlement.WAIT
            state = hass.states.get(entity_id)
            if state is not None and state.state in REPLACEMENT_STATES:
                step = _Settlement.MOVING
            elif state is not None and state.state in SAMPLED_STATES:
                async with manager.control.external_command(serial_number):
                    step = await _async_sample_settlement(
                        client, state.state, objection
                    )
                    if step is _Settlement.DOCK and not await _async_send_dock(
                        client, run_id, set_run_id
                    ):
                        return False
                if step is _Settlement.ABANDON:
                    return False
                if step is _Settlement.DOCKED:
                    return settle is None or (await settle()) is not False
                if step is _Settlement.DOCK:
                    # Failure finalization also needs the command lease. Do
                    # not hold it while waiting for the run's terminal state.
                    if settle is None:
                        await refresh()
                    else:
                        await async_confirm_docked(
                            hass,
                            refresh=refresh,
                            entity_id=entity_id,
                            on_docked=settle,
                            run_id=run_id,
                            set_run_id=set_run_id,
                            get_run_id=get_run_id,
                        )
                        latest = hass.states.get(entity_id)
                        if latest is not None and latest.state in REPLACEMENT_STATES:
                            await release_fence()
                    return True
            if step is _Settlement.MOVING and (
                task_ended or now >= transition_grace_deadline
            ):
                # The task that accepted STOP can still be reported, even for
                # the first time, in the grace. Later it is replacement motion.
                await release_fence()
                return False
            task_ended = task_ended or step is _Settlement.SETTLING
            if now >= deadline:
                return False
            await asyncio.sleep(DOCK_SETTLE_POLL_SECONDS)
            if step is not _Settlement.WAIT:
                await refresh()
    finally:
        # Release this watcher without clearing a newer managed run.
        if set_run_id is not None and (get_run_id is None or get_run_id() == run_id):
            set_run_id(None)


async def async_send_stop(
    entry: MaticConfigEntry,
    manager: CleaningPlanManager,
    serial_number: str,
    run_id: str | None,
    *,
    on_transmitted: Callable[[], None] | None = None,
) -> None:
    """Send STOP and fence new motion until it settles.

    The caller holds the command lease and calls ``schedule_dock_after_stop``
    once it has released it.
    """
    session = entry.runtime_data.session
    transmitted = False
    note: asyncio.Task[None] | None = None

    def mark_transmitted() -> None:
        nonlocal transmitted, note
        transmitted = True
        if run_id is not None:
            # The plan file can take seconds. Until then this tells a restart.
            note = asyncio.create_task(
                manager.stop_notes.async_note(serial_number, run_id)
            )
        mark_stop_transmitted()
        session.visit.end()
        manager.control.mark_stop_pending(serial_number, run_id=run_id)
        if on_transmitted is not None:
            on_transmitted()

    try:
        await session.client.async_send_user_command(
            UserCommand.STOP, on_transmitted=mark_transmitted
        )
    finally:
        if transmitted:
            await manager.control.repository.async_save_fences(serial_number)
        if note is not None:
            await note
    await session.heartbeat.async_request_refresh()


def schedule_dock_after_stop(
    hass: HomeAssistant,
    entry: MaticConfigEntry,
    manager: CleaningPlanManager,
    serial_number: str,
    entity_id: str | None,
    *,
    run_id: str | None,
    context: Context | None = None,
) -> None:
    """Dock once the robot reports the accepted STOP settled, then close ``run_id``.

    Without ``run_id`` the stop's own fence clears once the robot is home. It
    needs the vacuum's state, so nothing is watched before the vacuum is added.
    """
    if entity_id is None:
        return
    session = entry.runtime_data.session
    journal = session.client.activity_journal
    stop_fence_token = manager.control.stop_fence_token(serial_number)
    task = hass.async_create_background_task(
        async_dock_when_stop_settles(
            hass,
            client=session.client,
            refresh=session.heartbeat.async_request_refresh,
            manager=manager,
            serial_number=serial_number,
            entity_id=entity_id,
            run_id=run_id,
            set_run_id=journal.set_run_id,
            get_run_id=journal.current_run_id,
            on_docked=None
            if run_id is None
            else partial(
                async_mark_run_docked,
                manager,
                serial_number,
                run_id,
                entity_id,
                context,
                stop_fence_token,
            ),
            stop_fence_token=stop_fence_token,
        ),
        f"{DOMAIN} dock after stop",
    )
    manager.control.register_reconciliation_task(
        serial_number, task, dock=True, run_id=run_id
    )


async def async_mark_run_docked(
    manager: CleaningPlanManager,
    serial_number: str,
    run_id: str,
    entity_id: str,
    context: Context | None,
    stop_fence_token: int | None = None,
) -> bool:
    """Close ``run_id`` at the dock; with ``stop_fence_token``, only its own stop."""
    return await manager.ledger.async_mark_run_docked(
        serial_number,
        run_id,
        entity_id=entity_id,
        context=context,
        stop_fence_token=stop_fence_token,
    )


async def ensure_stop_settled(
    hass: HomeAssistant,
    manager: CleaningPlanManager,
    serial_number: str,
    entity_id: str | None,
    native_active: Callable[[], Awaitable[bool | None]],
    fresh_state: Callable[[], Awaitable[object]],
) -> None:
    """Refuse new motion while the robot's STOP countdown is still running.

    A stop no run owns clears here once the robot reports it settled at home.
    """
    if not manager.control.stop_pending(serial_number):
        return
    if entity_id is not None and await async_clear_ownerless_stop_if_settled(
        hass,
        native_active=native_active,
        fresh_state=fresh_state,
        manager=manager,
        serial_number=serial_number,
        entity_id=entity_id,
    ):
        return
    raise ServiceValidationError(
        "The robot is stopping; wait until it docks",
        translation_domain=DOMAIN,
        translation_key="robot_stop_pending",
    )


async def async_confirm_docked(
    hass: HomeAssistant,
    *,
    refresh: Callable[[], Awaitable[None]],
    entity_id: str,
    on_docked: Callable[[], Awaitable[bool | None]],
    run_id: str | None = None,
    set_run_id: Callable[[str | None], None] | None = None,
    get_run_id: Callable[[], str | None] | None = None,
) -> bool:
    """Wait for a DOCK command to produce an observed docked state."""
    deadline = monotonic() + DOCK_CONFIRM_TIMEOUT_SECONDS
    run_scope_claimed = False
    if set_run_id is not None and run_id is not None:
        current_run_id = get_run_id() if get_run_id is not None else None
        if get_run_id is not None and current_run_id not in {None, run_id}:
            return False
        set_run_id(run_id)
        run_scope_claimed = True
    replacement_deadline: float | None = None
    try:
        # The command sender has usually refreshed once, but that read can be
        # the pre-command cleaning state. Refresh before interpreting the
        # first confirmation state, then allow a bounded transition edge.
        await refresh()
        while True:
            state = hass.states.get(entity_id)
            now = monotonic()
            if state is not None and state.state in DOCKED_STATES:
                if await on_docked() is not False:
                    return True
            if state is not None and state.state in REPLACEMENT_STATES:
                if replacement_deadline is None:
                    replacement_deadline = now + DOCK_CONFIRM_TRANSITION_GRACE_SECONDS
                if now >= replacement_deadline:
                    _LOGGER.debug(
                        "Matic DOCK confirmation abandoned after replacement motion"
                    )
                    return False
            else:
                replacement_deadline = None
            if now >= deadline:
                return False
            await asyncio.sleep(DOCK_SETTLE_POLL_SECONDS)
            await refresh()
    finally:
        if (
            run_scope_claimed
            and set_run_id is not None
            and (get_run_id is None or get_run_id() == run_id)
        ):
            set_run_id(None)


def schedule_dock_confirmation(
    hass: HomeAssistant,
    *,
    refresh: Callable[[], Awaitable[None]],
    manager: CleaningPlanManager,
    serial_number: str,
    entity_id: str,
    run_id: str,
    on_docked: Callable[[], Awaitable[bool | None]],
    set_run_id: Callable[[str | None], None] | None = None,
    get_run_id: Callable[[], str | None] | None = None,
) -> None:
    """Start a lifecycle-bound watcher for an already-sent DOCK command."""
    task = hass.async_create_background_task(
        async_confirm_docked(
            hass,
            refresh=refresh,
            entity_id=entity_id,
            on_docked=on_docked,
            run_id=run_id,
            set_run_id=set_run_id,
            get_run_id=get_run_id,
        ),
        f"{DOMAIN} confirm managed dock {run_id}",
    )
    manager.control.register_reconciliation_task(
        serial_number, task, dock=True, run_id=run_id
    )


@dataclass(frozen=True, slots=True)
class StopAdmission:
    """An admitted Stop: the run, policy, frozen target and its fence."""

    run_id: str | None
    behavior: str
    generation: int
    stop_generation: int
    target: RunTarget | None = None
    save: asyncio.Task[Exception | None] | None = None

    async def async_saved(self) -> None:
        """Wait for the save of an immediate Stop and raise if it failed."""
        if self.save is not None and (err := await asyncio.shield(self.save)):
            raise err


async def _async_save_error(save: Awaitable[None]) -> Exception | None:
    """Return a failed save's error, so an unread one is not logged as lost."""
    try:
        await save
    except Exception as err:
        return err
    return None


def _stop_owner_is_current(
    manager: CleaningPlanManager,
    serial_number: str,
    run_id: str | None,
    behavior: str,
) -> bool:
    """Allow an immediate Stop whose original run has just cancelled itself."""
    active = manager.ledger.active_run_id(serial_number)
    if active == run_id:
        return True
    if active is not None or run_id is None:
        return False
    # Unregistering clears the in-memory reason. The cancelled record still
    # identifies this Stop after the run task has gone.
    if manager.control.cancellation_reason(serial_number) not in (None, "managed_stop"):
        return False
    if behavior != "immediate":
        return False
    last = manager.control.repository.last_run(serial_number)
    return (
        last is not None
        and last.run_id == run_id
        and last.outcome == "cancelled"
        and last.published().get("reason_code") == "managed_stop"
    )


@asynccontextmanager
async def admit_stop(
    manager: CleaningPlanManager,
    serial_number: str,
    *,
    stop_now: bool = False,
    include_unmanaged: bool = True,
    require: Callable[[str | None], None] | None = None,
) -> AsyncIterator[StopAdmission | None]:
    """Apply the run's stop policy and save it, under the command lock.

    ``require`` checks the request against the active run first. The lock is
    held while the caller dispatches. A Stop after this room is saved first.
    Any other Stop goes out while its save runs, because a slow disk must not
    keep the robot moving; the caller awaits ``async_saved`` once it is sent.
    It yields None when a newer command or Stop arrived while this one waited,
    so this one sends nothing.
    """
    control = manager.control
    control.require_command_admission(serial_number)
    run_id = manager.ledger.active_run_id(serial_number)
    if require is not None:
        require(run_id)
    decision = (
        control.request_stop(serial_number, stop_now=True)
        if stop_now
        else control.request_stop(serial_number)
    )
    if decision.behavior == "immediate" or (
        decision.behavior == "not_running"
        and (
            include_unmanaged or control.pending_stop_run_id(serial_number) is not None
        )
    ):
        control.interrupt_confirmations(serial_number)
    decision_target = getattr(decision, "target", None)
    generation = control.motion_generation(serial_number)
    stop_generation = control.stop_request_generation(serial_number)
    async with control.external_command(serial_number):
        if (
            not _stop_owner_is_current(
                manager, serial_number, run_id, decision.behavior
            )
            or control.motion_generation(serial_number) != generation
            or control.stop_request_generation(serial_number) != stop_generation
        ):
            yield None
            return
        checkpoint = manager.recovery.async_checkpoint_stop_intent
        target: RunTarget | None = None
        save: asyncio.Task[Exception | None] | None = None
        current = True
        if decision.behavior == "after_room":
            if decision_target is not None:
                target = cast(RunTarget, dict(decision_target))
                await checkpoint(
                    serial_number,
                    decision.behavior,
                    run_id=run_id,
                    target=decision_target,
                )
            else:
                await checkpoint(serial_number, decision.behavior, run_id=run_id)
            current = (
                control.motion_generation(serial_number) == generation
                and control.stop_request_generation(serial_number) == stop_generation
                and _stop_owner_is_current(
                    manager, serial_number, run_id, decision.behavior
                )
            )
        else:
            # Eager, so an unload that starts now already waits for this save.
            save = asyncio.create_task(
                _async_save_error(
                    checkpoint(serial_number, decision.behavior, run_id=run_id)
                ),
                eager_start=True,
            )
        yield (
            StopAdmission(
                run_id,
                decision.behavior,
                generation,
                stop_generation,
                target,
                save,
            )
            if current
            else None
        )
