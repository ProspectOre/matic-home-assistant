"""Start a mixed-mode mission and recover only its own partial dispatch."""

from __future__ import annotations

import asyncio
import logging
from collections import Counter
from collections.abc import Awaitable, Callable
from functools import partial
from typing import TYPE_CHECKING
from uuid import UUID

from .command_dispatch import dispatch_options, floor_command_identity
from .commands import (
    CleaningMode,
    CoverageSetting,
    UserCommand,
    encode_mixed_coverage_commands,
)
from .coverage_goals import coverage_command_goal_signatures
from .coverage_receipts import CoverageReceipt
from .exceptions import (
    ConfirmationInterrupted,
    CoverageGuardError,
    CoverageGuardReason,
    MaticError,
    MixedCoverageBootstrapEnded,
)
from .floor_plan import room_name_key
from .mixed_bootstrap import MixedCoverageBootstrap
from .models import FloorPlan
from .readback import async_interruptible_read
from .start_confirmation import StartChecksChanged, StartConfirmation
from .wire import uuid_string

if TYPE_CHECKING:
    from .hermes_commands import HermesCommands

_LOGGER = logging.getLogger(__name__)


async def _wait_for_first_room(
    bootstrap: MixedCoverageBootstrap, first_room_name: str
) -> bytes:
    """Wait only while the initial mission still belongs to this start."""
    async with asyncio.timeout(180):
        while True:
            bootstrap.require_current()
            identity = await bootstrap.client.async_get_cleaning_session_identity()
            state = await bootstrap.client.async_get_state()
            await bootstrap.async_observe(identity, state)
            if (
                identity
                and identity != bootstrap.baseline_identity
                and state.clean_under_way
                and room_name_key(state.current_area) == room_name_key(first_room_name)
            ):
                return identity
            await asyncio.sleep(2)


async def _async_check_first_room(
    bootstrap: MixedCoverageBootstrap,
    floor_plan: FloorPlan,
    identity: bytes,
    first_room_name: str,
    confirmation_cancel: asyncio.Event | None,
) -> None:
    """Refuse the update unless our mission still cleans its first room."""
    client = bootstrap.client
    latest = await async_interruptible_read(
        client.async_get_floor_plan, confirmation_cancel
    )
    if floor_command_identity(latest) != floor_command_identity(floor_plan):
        raise MaticError("Room map changed before coverage update")
    current = await async_interruptible_read(
        client.async_get_cleaning_session_identity, confirmation_cancel
    )
    if current == b"":
        bootstrap.require_current()
        raise MixedCoverageBootstrapEnded(identity, bootstrap.session_hash)
    if current != identity:
        raise MaticError("Native mission changed before coverage update")
    state = await async_interruptible_read(client.async_get_state, confirmation_cancel)
    current = await async_interruptible_read(
        client.async_get_cleaning_session_identity, confirmation_cancel
    )
    await async_interruptible_read(
        partial(bootstrap.async_observe, current, state), confirmation_cancel
    )
    if current != identity:
        raise MaticError("Native mission changed before coverage update")
    if not state.clean_under_way or room_name_key(state.current_area) != room_name_key(
        first_room_name
    ):
        raise MaticError("First room changed before coverage update")


async def async_start_mixed_coverage(
    self: HermesCommands,
    floor_plan: FloorPlan,
    region_ids: list[str],
    settings: list[CoverageSetting],
    modes: list[CleaningMode],
    *,
    first_room_name: str,
    require_current: Callable[[], None],
    require_owned: Callable[[], None],
    prepare_stop: Callable[[], Awaitable[None]],
    rollback_stop: Callable[[], Awaitable[None]],
    on_recovery_stop_transmitted: Callable[[], None] | None = None,
    checkpoint_initial_session: Callable[[str], Awaitable[None]] | None = None,
    session_id: UUID | None = None,
    expected_idle_revision: str | None = None,
    confirmation_cancel: asyncio.Event | None = None,
    on_transmitted: Callable[[], None] | None = None,
    on_attempted: Callable[[], None] | None = None,
) -> CoverageReceipt | None:
    """Start then update only our accepted, still-current native mission.

    Neither write is retried. A partial failure stops only the generated
    session, never an external replacement. Managed callers checkpoint its
    identity before the first write, so restart can fence it.
    """
    commands = encode_mixed_coverage_commands(
        mission_id=floor_plan.mission_id,
        partition_id=floor_plan.partition_protocol_id,
        region_ids=region_ids,
        settings=settings,
        modes=modes,
        session_id=session_id,
    )
    expected_goals = Counter(coverage_command_goal_signatures(commands.update))
    require_current()
    baseline_identity = await async_interruptible_read(
        self._async_require_idle_native_session, confirmation_cancel
    )
    bootstrap = MixedCoverageBootstrap(
        self, commands.session_id, baseline_identity, require_current
    )
    require_current()
    if checkpoint_initial_session is not None:
        await checkpoint_initial_session(bootstrap.session_hash)
        # Durable persistence can yield to an external native start. Revoke
        # this transaction before sending any bytes if ownership changed.
        if await self._async_require_idle_native_session() != baseline_identity:
            raise CoverageGuardError(CoverageGuardReason.IDENTITY_CHANGED)
    await self._async_check_idle_session_revision(expected_idle_revision)
    require_current()

    try:
        await self._connection._async_send_user_payload(
            commands.initial,
            command_name="START_COVERAGE",
            **dispatch_options(
                confirmation_cancel,
                require_current,
                on_transmitted,
                on_attempted=on_attempted,
                recheck=partial(
                    self._async_require_still_idle,
                    baseline_identity,
                    expected_idle_revision,
                ),
            ),
        )
        while True:
            revision = (
                confirmation_cancel.revision
                if isinstance(confirmation_cancel, StartConfirmation)
                else None
            )
            identity = await async_interruptible_read(
                partial(_wait_for_first_room, bootstrap, first_room_name),
                confirmation_cancel,
            )
            await _async_check_first_room(
                bootstrap, floor_plan, identity, first_room_name, confirmation_cancel
            )
            require_current()
            if (
                isinstance(confirmation_cancel, StartConfirmation)
                and confirmation_cancel.revision != revision
            ):
                continue
            try:
                await self._connection._async_send_user_payload(
                    commands.update,
                    command_name="UPDATE_COVERAGE",
                    **dispatch_options(
                        confirmation_cancel, require_current, revision=revision
                    ),
                )
            except StartChecksChanged:
                continue
            break
        if (
            await async_interruptible_read(
                self.async_get_cleaning_session_identity, confirmation_cancel
            )
            != identity
        ):
            raise MaticError("Native mission changed after coverage update")
        return await async_interruptible_read(
            lambda: self._async_wait_for_mixed_coverage_readback(
                expected_goals,
                require_current=require_current,
                expected_identity=identity,
                command_payload=commands.update,
                floor_plan=floor_plan,
                expected_session_id=commands.session_id,
            ),
            confirmation_cancel,
        )
    except MixedCoverageBootstrapEnded, ConfirmationInterrupted:
        raise
    except Exception, asyncio.CancelledError:
        await _async_recover_mixed_stop(
            self,
            commands.session_id,
            require_owned,
            prepare_stop,
            rollback_stop,
            on_recovery_stop_transmitted,
        )
        raise


async def _async_recover_mixed_stop(
    self: HermesCommands,
    session_id: str,
    require_owned: Callable[[], None],
    prepare_stop: Callable[[], Awaitable[None]],
    rollback_stop: Callable[[], Awaitable[None]],
    on_recovery_stop_transmitted: Callable[[], None] | None,
) -> None:
    # Reconnection/read failure must not turn into an unowned STOP.
    try:
        require_owned()
        current = await self.async_get_cleaning_session_identity()
        require_owned()
        if current and uuid_string(current) == session_id:
            stop_fence_prepared = False
            stop_may_have_been_sent = False
            try:
                # A callback can install an in-memory fence before its
                # persistence await fails, so arrange rollback first.
                stop_fence_prepared = True
                await prepare_stop()
                require_owned()
                if await self.async_get_cleaning_session_identity() != current:
                    raise MaticError("Native mission changed before recovery STOP")

                def note_stop_transmitted() -> None:
                    nonlocal stop_may_have_been_sent
                    if stop_may_have_been_sent:
                        return
                    stop_may_have_been_sent = True
                    if on_recovery_stop_transmitted is not None:
                        on_recovery_stop_transmitted()

                await self.async_send_user_command(
                    UserCommand.STOP, on_transmitted=note_stop_transmitted
                )
                stop_fence_prepared = False
            except Exception, asyncio.CancelledError:
                if stop_fence_prepared and not stop_may_have_been_sent:
                    try:
                        await rollback_stop()
                    except Exception, asyncio.CancelledError:
                        _LOGGER.warning("Mixed coverage STOP fence rollback failed")
                raise
    except Exception:
        _LOGGER.warning("Mixed coverage recovery could not confirm safe ownership")
