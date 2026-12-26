"""Guarded managed commands, identity recovery and stop settlement."""

from __future__ import annotations

import asyncio
import hashlib
import logging
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from contextlib import asynccontextmanager
from functools import partial
from typing import TYPE_CHECKING
from uuid import UUID, uuid4

from google.protobuf.message import DecodeError
from homeassistant.core import Context, HomeAssistant, ServiceCall
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util import dt as dt_util

from . import managed_observation as observation
from . import managed_run
from .client import (
    CannotConnectError,
    ConfirmationInterrupted,
    MaticError,
    MixedCoverageBootstrapEnded,
    NativeHistoryIncompleteError,
    UserCommand,
    uuid_string,
)
from .managed_run import (
    NativeHistoryBaselineUnavailableError,
    NativeHistoryIncompleteBaselineError,
    PreparedRoomDispatch,
    RobotConnectionLostError,
    RoomTakenOverError,
)
from .plan_model import (
    AreaLeg,
    CleaningRoom,
    effective_room_settings,
    normalize_run_provenance,
)
from .plans import CleaningPlanManager
from .robot_commands import CleanPlanArea, CleanRooms, PlanStart
from .robot_port import RobotPort
from .run_control import ManagedMotionReplacedError
from .start_pause import async_start_when_ready
from .stop_return import (
    async_mark_run_docked,
    async_send_stop,
    schedule_dock_after_stop,
    schedule_dock_confirmation,
)

if TYPE_CHECKING:
    from . import MaticConfigEntry

_LOGGER = logging.getLogger(__name__)

DISPATCH_IDENTITY_RECOVERY_TIMEOUT_SECONDS = 10


def shutdown_suspends_run(
    hass: HomeAssistant, manager: CleaningPlanManager, serial_number: str
) -> bool:
    """Distinguish HA shutdown from an explicit stop, replacement, or unload."""
    reader = manager.control.cancellation_reason
    reason = reader(serial_number)
    if reason in {"managed_stop", "motion_replaced", "config_entry_unload"}:
        return False
    return reason == "home_assistant_shutdown" or hass.is_stopping


async def async_managed_user_command(
    hass: HomeAssistant,
    entry: MaticConfigEntry,
    manager: CleaningPlanManager,
    serial_number: str,
    entity_id: str,
    context: Context | None,
    token: int,
    command: UserCommand,
) -> None:
    """Send a run's command under its lease; a STOP then docks once it settles."""
    runtime = entry.runtime_data
    if command is not UserCommand.STOP:
        async with manager.control.managed_command(serial_number, token):
            await runtime.client.async_send_user_command(command)
            await runtime.session.heartbeat.async_request_refresh()
        return
    run_id = manager.ledger.active_run_id(serial_number)
    async with manager.control.managed_command(
        serial_number, token, teardown_cleanup=True
    ):
        await async_send_stop(
            entry,
            manager,
            serial_number,
            run_id,
            on_transmitted=partial(
                schedule_dock_after_stop,
                hass,
                entry,
                manager,
                serial_number,
                entity_id,
                run_id=run_id,
                context=context,
            ),
        )


def schedule_run_dock_confirmation(
    hass: HomeAssistant,
    manager: CleaningPlanManager,
    robot: RobotPort,
    serial_number: str,
    entity_id: str,
    run_id: str,
    context: Context | None,
) -> None:
    """Close a run its Smart Stop ended once the robot is seen docked."""
    schedule_dock_confirmation(
        hass,
        refresh=robot.refresh,
        manager=manager,
        serial_number=serial_number,
        entity_id=entity_id,
        run_id=run_id,
        set_run_id=robot.set_activity_run_id,
        get_run_id=robot.get_activity_run_id,
        on_docked=partial(
            async_mark_run_docked, manager, serial_number, run_id, entity_id, context
        ),
    )


async def _session_before_dispatch(robot: RobotPort) -> bytes:
    identity_baseline: bytes | None = None
    for attempt in range(observation.ACTIVE_SESSION_UNKNOWN_ATTEMPTS):
        identity_baseline = await observation.async_read_session_identity(
            robot.session_identity
        )
        if identity_baseline is not None:
            break
        if attempt + 1 < observation.ACTIVE_SESSION_UNKNOWN_ATTEMPTS:
            await asyncio.sleep(observation.ACTIVE_SESSION_UNKNOWN_RETRY_SECONDS)
    if identity_baseline is None:
        # Nothing is sent to a robot that isn't answering, so there is no
        # task to wait for.
        raise RobotConnectionLostError(
            "The robot didn't answer before the leg was sent", sent=False
        )
    return identity_baseline


def _raise_if_start_unavailable(error: BaseException) -> None:
    """Convert a channel failure before any possible write to a safe retry."""
    cause: BaseException | None = error
    while cause is not None:
        if isinstance(cause, CannotConnectError):
            raise RobotConnectionLostError(
                "The robot did not answer before the start was sent", sent=False
            ) from error
        cause = cause.__cause__


async def _async_prepare_tiptoe(
    robot: RobotPort,
    identity_baseline: bytes,
    floor_is_current: Callable[[], bool] | None,
) -> None:
    """Bracket the Tiptoe setting change with native idle evidence."""
    if not await robot.still_idle(identity_baseline):
        raise RoomTakenOverError("Cannot verify an idle mission before Tiptoe setup")
    assert robot.before_room is not None
    await robot.before_room(identity_baseline)
    _require_current_floor(floor_is_current)
    if not await robot.still_idle(identity_baseline):
        raise RoomTakenOverError("The native task changed during Tiptoe setup")


def _leg_command(
    area: AreaLeg | None,
    leg: tuple[CleaningRoom, ...],
    *,
    motion_token: int,
    managed_session_id: UUID,
    floor_token: str,
    expected_dispatch_revision: str | None,
    require_tiptoe: bool,
    on_transmitted: Callable[[], None] | None,
    on_attempted: Callable[[], None] | None,
) -> PlanStart:
    """Bind the same session and transmission receipt to either kind of leg."""
    if area is not None:
        return CleanPlanArea(
            area_id=area.area_id,
            fingerprint=area.fingerprint,
            cleaning_mode=area.cleaning_mode,
            coverage=area.coverage_setting,
            motion_token=motion_token,
            session_id=managed_session_id,
            floor_token=floor_token,
            idle_revision=expected_dispatch_revision,
            on_transmitted=on_transmitted,
            on_attempted=on_attempted,
        )
    mixed = len({effective_room_settings(room) for room in leg}) > 1
    return CleanRooms(
        rooms=tuple(room.room_id for room in leg),
        cleaning_mode=leg[0].cleaning_mode,
        coverage=leg[0].coverage_setting,
        ordered=len(leg) > 1,
        require_tiptoe=require_tiptoe,
        room_coverage=(tuple(room.coverage_setting for room in leg) if mixed else None),
        room_modes=tuple(room.cleaning_mode for room in leg) if mixed else None,
        motion_token=motion_token,
        session_id=managed_session_id,
        floor_token=floor_token,
        idle_revision=expected_dispatch_revision,
        on_transmitted=on_transmitted,
        on_attempted=on_attempted,
    )


async def async_dispatch_leg_command(
    robot: RobotPort,
    rooms: Sequence[CleaningRoom] | AreaLeg,
    motion_token: int,
    *,
    floor_token: str,
    floor_is_current: Callable[[], bool] | None = None,
    on_dispatch: Callable[[], None] | None = None,
    on_transmitted: Callable[[], None] | None = None,
    on_claim: Callable[[str], Awaitable[None]] | None = None,
    on_identity: Callable[[bytes | None], None] | None = None,
    expected_dispatch_identity: bytes | None = None,
    expected_dispatch_history: frozenset[str] | None = None,
    expected_dispatch_revision: str | None = None,
    cancel_event: asyncio.Event | None = None,
    on_dispatching: Callable[[], Awaitable[object]] | None = None,
) -> PreparedRoomDispatch:
    """Start one owned leg mission and keep what its completion is judged by.

    A custom area leg is its own mission, started with the same ownership.
    ``on_dispatching`` runs once the handoff boundary holds, before the claim
    and the start: a stop or unload before then sent nothing.
    """
    with robot.preparing(motion_token) as interrupted:
        attempted = False

        def mark_attempted() -> None:
            nonlocal attempted
            attempted = True
            if on_dispatch is not None:
                on_dispatch()

        area = rooms if isinstance(rooms, AreaLeg) else None
        leg = () if isinstance(rooms, AreaLeg) else tuple(rooms)
        _require_current_floor(floor_is_current)
        history_baseline = await _async_dispatch_history_baseline(
            robot, on_claim is not None, expected_dispatch_history, cancel_event
        )
        identity_baseline = await _session_before_dispatch(robot)
        if expected_dispatch_identity is not None and not (
            identity_baseline == expected_dispatch_identity
            or (expected_dispatch_identity != b"" and identity_baseline == b"")
        ):
            raise RoomTakenOverError(
                "The native task changed during the handoff boundary"
            )
        _require_current_floor(floor_is_current)
        managed_session_id = uuid4()
        dispatched_at = dt_util.utcnow()
        command = _leg_command(
            area,
            leg,
            motion_token=motion_token,
            managed_session_id=managed_session_id,
            floor_token=floor_token,
            expected_dispatch_revision=expected_dispatch_revision,
            require_tiptoe=robot.before_room is not None,
            on_transmitted=on_transmitted,
            on_attempted=mark_attempted,
        )
        if robot.before_room is not None and area is None:
            await _async_prepare_tiptoe(robot, identity_baseline, floor_is_current)
        if on_dispatching is not None:
            await on_dispatching()
        if on_claim is not None:
            # The claim is durable before the start is sent. Native history may
            # arrive immediately after the robot accepts it.
            await on_claim(str(managed_session_id))
            _require_current_floor(floor_is_current)
        session_hash = hashlib.sha256(str(managed_session_id).encode()).hexdigest()
        bootstrap_ended = False
        identity: bytes | None
        try:
            await async_start_when_ready(interrupted, partial(robot.start, command))
        except MixedCoverageBootstrapEnded as ended:
            if (
                not isinstance(command, CleanRooms)
                or command.room_modes is None
                or ended.session_hash != session_hash
                or (
                    ended.identity
                    and not _identity_matches_session(
                        ended.identity, managed_session_id
                    )
                )
            ):
                raise
            # Before UPDATE, only the first room was sent.
            leg = leg[:1]
            identity = ended.identity
            bootstrap_ended = True
        except ConfirmationInterrupted, ManagedMotionReplacedError:
            # The waiting Stop or Pause owns the next command. Do not recover
            # ownership and trigger a cleanup STOP after that command.
            raise
        except asyncio.CancelledError:
            try:
                identity, _ = await _async_recover_managed_dispatch_identity(
                    robot.session_identity,
                    managed_session_id,
                    identity_baseline,
                )
                if identity is not None and on_identity is not None:
                    on_identity(identity)
            except asyncio.CancelledError:
                # Preserve the original cancellation while keeping recovery
                # bounded; an additional cancellation must not strand the caller.
                pass
            raise
        except Exception as err:
            if not attempted:
                _raise_if_start_unavailable(err)
                raise
            # A start can fail after START reached Hermes, for example when
            # settings readback times out. Recover cleanup ownership only when the
            # robot reports the exact session UUID carried by that command; a
            # changed or merely different identity is never ours to stop.
            identity, _ = await _async_recover_managed_dispatch_identity(
                robot.session_identity,
                managed_session_id,
                identity_baseline,
            )
            if identity is not None and on_identity is not None:
                on_identity(identity)
            raise
        else:
            identity = await _async_read_back_dispatch(
                robot.session_identity, managed_session_id, identity_baseline
            )
        if on_identity is not None:
            on_identity(identity)
        return PreparedRoomDispatch(
            leg,
            history_baseline,
            dispatched_at,
            identity_baseline,
            identity,
            session_hash=session_hash,
            bootstrap_ended=bootstrap_ended,
        )


def _require_current_floor(floor_is_current: Callable[[], bool] | None) -> None:
    """Refuse the dispatch when the robot left the floor the run was planned on."""
    if floor_is_current is not None and not floor_is_current():
        raise managed_run.validation_error(
            "The robot's room map is unavailable", "room_plan_unavailable"
        )


async def _async_dispatch_history_baseline(
    robot: RobotPort,
    tracked: bool,
    expected_hashes: frozenset[str] | None,
    cancel_event: asyncio.Event | None,
) -> frozenset[bytes] | None:
    """Read the history keys a dispatch is judged by; None when it needs none.

    A new tracked mission claims its session ID before the start and reads
    that exact identity back, so it verifies its result without old history,
    which can then be empty, slow or unreadable. An untracked dispatch and a
    handoff still read it, and a handoff's keys must match ``expected_hashes``.
    Setting ``cancel_event`` ends the read at once.
    """
    if tracked and expected_hashes is None:
        return None
    try:
        baseline = await managed_run.async_unless_cancelled(
            robot.history_keys(
                handoff=expected_hashes is not None,
                expected_hashes=expected_hashes,
                raise_incomplete=True,
            ),
            cancel_event,
        )
    except NativeHistoryIncompleteError as err:
        raise NativeHistoryIncompleteBaselineError from err
    if baseline is None:
        # Without a baseline, completion could never be attributed to this
        # mission, so it is not started.
        raise NativeHistoryBaselineUnavailableError(
            "The robot's cleaning history could not be read. "
            "Try again before starting this plan."
        )
    if expected_hashes is not None and (
        frozenset(hashlib.sha256(key).hexdigest() for key in baseline)
        != expected_hashes
    ):
        raise RoomTakenOverError("Native history changed during the handoff boundary")
    return baseline


def _identity_matches_session(identity: bytes, session_id: UUID) -> bool:
    """Correlate an opaque native identity to the UUID in our dispatched command."""
    try:
        return uuid_string(identity) == str(session_id)
    except DecodeError:
        return False


async def _async_read_back_dispatch(
    reader: Callable[[], Awaitable[bytes | None]],
    session_id: UUID,
    baseline: bytes | None,
) -> bytes:
    """Return the identity of the task a sent leg started, or raise why not."""
    observed = await observation.async_read_session_identity(reader)
    identity = observed if observed and observed != baseline else None
    if identity is not None and not _identity_matches_session(identity, session_id):
        # A newly observed foreign identity is explicit takeover evidence.
        # Do not keep polling until a later value happens to match ours.
        raise RoomTakenOverError(
            "The dispatched native task was replaced before readback"
        )
    if identity is None:
        identity, answered = await _async_recover_managed_dispatch_identity(
            reader, session_id, baseline
        )
        if not answered:
            # The start went out, so the robot may be cleaning this run's task.
            raise RobotConnectionLostError(
                "The robot stopped answering after the leg was sent"
            )
    if identity is None or not _identity_matches_session(identity, session_id):
        raise RoomTakenOverError(
            "The dispatched native task could not be verified after readback"
        )
    return identity


async def _async_recover_managed_dispatch_identity(
    reader: Callable[[], Awaitable[bytes | None]],
    session_id: UUID,
    baseline: bytes | None,
) -> tuple[bytes | None, bool]:
    """Boundedly recover only this command's identity after an uncertain write.

    Return that identity, or None, and whether the robot answered the last
    read: a different identity is an answer, a failed or unfinished read is not.
    """
    answered = False
    try:
        async with asyncio.timeout(DISPATCH_IDENTITY_RECOVERY_TIMEOUT_SECONDS):
            while True:
                answered = False
                observed = await observation.async_read_session_identity(reader)
                answered = observed is not None
                if observed and observed != baseline:
                    return (
                        observed
                        if _identity_matches_session(observed, session_id)
                        else None
                    ), True
                await asyncio.sleep(observation.ACTIVE_SESSION_UNKNOWN_RETRY_SECONDS)
    except TimeoutError:
        return None, answered


def guard_native_commands(
    sender: Callable[[int, UserCommand], Awaitable[None]] | None,
    manager: CleaningPlanManager,
    serial_number: str,
    reader: Callable[[], Awaitable[bytes | None]],
    expected_identity: Callable[[], bytes | None],
    *,
    allow_ended_dock: bool = False,
) -> Callable[[int, UserCommand], Awaitable[None]] | None:
    """Recheck native ownership at cleanup, including cancellation/unload races."""
    if sender is None:
        return sender

    async def send(token: int, command: UserCommand) -> None:
        expected = expected_identity()
        identity = await observation.async_read_session_identity(reader)
        ended_dock = (
            allow_ended_dock and command is UserCommand.DOCK and identity == b""
        )
        if not expected or (identity != expected and not ended_dock):
            # Revoke local ownership too, so outer abort cleanup and late
            # history reconciliation cannot act for this obsolete mission.
            await manager.control.async_replace_managed_motion(serial_number)
            raise ManagedMotionReplacedError("Native task ownership was lost")
        await sender(token, command)

    return send


async def async_cleanup_managed_motion(
    sender: Callable[[int, UserCommand], Awaitable[None]] | None,
    motion_token: int,
    dispatch_attempted: bool,
) -> None:
    """Best-effort STOP an accepted task without replacing newer ownership.

    STOP is intentionally the only cleanup command here.  Matic's firmware
    owns the ten-minute graceful countdown and will dock after it settles;
    sending DOCK immediately can turn that stop into a recharge-and-resume.
    """
    if sender is None or not dispatch_attempted:
        return
    try:
        await sender(motion_token, UserCommand.STOP)
        _LOGGER.debug("Matic managed STOP accepted; waiting for OEM settle")
    except (HomeAssistantError, MaticError, ManagedMotionReplacedError) as err:
        _LOGGER.warning(
            "Unable to stop a failed managed Matic motion before cleanup (%s)",
            type(err).__name__,
        )


def managed_stop_fence_owned_by_run(
    manager: CleaningPlanManager,
    serial_number: str,
    run_id: str | None,
) -> bool:
    """Return whether an already-transmitted STOP belongs to this managed run."""
    return (
        run_id is not None
        and manager.control.pending_stop_run_id(serial_number) == run_id
    )


@asynccontextmanager
async def managed_reconciliation_guard(
    manager: CleaningPlanManager,
    serial_number: str,
    motion_token: int,
) -> AsyncIterator[bool]:
    """Serialize durable reconciliation against replacement command dispatch."""
    async with manager.control.managed_reconciliation(
        serial_number, motion_token
    ) as current:
        yield bool(current)


def managed_reconciliation_is_current(
    manager: CleaningPlanManager,
    serial_number: str,
    motion_token: int,
) -> bool:
    """Recheck ownership after a durable marker write yields to other tasks."""
    return manager.control.managed_motion_is_current(serial_number, motion_token)


def suspended_run_reason(
    manager: CleaningPlanManager, serial_number: str
) -> str | None:
    """Capture a low-charge suspension before room cleanup clears its marker."""
    active = manager.ledger.active_target(serial_number)
    if active is not None and (active.status, active.suspend_reason) == (
        "suspended",
        "low_charge",
    ):
        return "low_charge"
    return None


class ScheduleContext(Context):
    """The context of a plan its own schedule starts."""

    __slots__ = ("attempted", "sent", "started")

    def __init__(self) -> None:
        super().__init__()
        self.attempted = False
        self.sent = False
        self.started = False

    def mark_sent(self) -> None:
        """Record that the transport wrote the start."""
        self.sent = True


def mark_scheduled_dispatch(call: ServiceCall) -> None:
    """Mark the start boundary before attempting the robot command."""
    if isinstance(call.context, ScheduleContext):
        call.context.attempted = True


def scheduled_transmission_callback(call: ServiceCall) -> Callable[[], None] | None:
    """Return a transport callback for a scheduled start only."""
    if isinstance(call.context, ScheduleContext):
        return call.context.mark_sent
    return None


def run_provenance(call: ServiceCall) -> str:
    """Return bounded trigger provenance without retaining account identity."""
    context = call.context
    if isinstance(context, ScheduleContext):
        return "schedule"
    if getattr(context, "parent_id", None):
        return "automation"
    if getattr(context, "user_id", None):
        return "user"
    return normalize_run_provenance(None)


def stop_is_pending(manager: CleaningPlanManager, serial_number: str) -> bool:
    """Read the OEM stop fence when the active manager supports it."""
    pending = manager.control.stop_pending
    return bool(pending(serial_number))
