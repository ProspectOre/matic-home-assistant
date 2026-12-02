"""Observed run accounting and native-history completion commits."""

from __future__ import annotations

import asyncio
from collections.abc import (
    Callable,
    Mapping,
    Sequence,
)
from dataclasses import asdict
from functools import partial
from typing import Any, Literal, cast

from homeassistant.core import Context, callback
from homeassistant.util import dt as dt_util

from . import native_history, plan_storage, plan_timing
from .area_run_ledger import AreaRunLedger, close_unfinished_area_records
from .client import (
    CoverageReceipt,
)
from .const import DOMAIN, EVENT_PLAN_DOCKED
from .coverage_accounting import (
    verified_room_coverage,
)
from .native_completion import RobotEnded
from .native_history_ledger import NativeHistoryLedger
from .plan_cadence import (
    PlanCadence,
)
from .plan_catalog import PlanCatalog
from .plan_model import (
    CleaningRoom,
    normalize_run_outcome,
    normalize_run_provenance,
    stored_count,
)
from .plan_records import ActivePlan, LastRun, stored_active_plan
from .plan_repository import (
    MetadataLockLease,
    PlanRepository,
)
from .room_settlement import (
    close_unfinished_room_records,
    count_partial_work,
    settle_room_record,
)
from .run_control import (
    RunControl,
)
from .run_history import (
    append_run_history,
    smart_stop_target_completed,
    smart_stop_target_snapshot,
    update_run_history,
)
from .run_machine import CheckpointWrite, count_room
from .run_stop_policy import ManagedStopPolicy
from .verified_completion import (
    VerifiedCompletion,
    global_room,
    record_verified_completion,
)


class PlanLedger:
    """Account for observed runs without confusing activity with completion."""

    def __init__(
        self,
        cadence: PlanCadence,
        catalog: PlanCatalog,
        control: RunControl,
        repository: PlanRepository,
    ) -> None:
        self.native = NativeHistoryLedger(control, repository)
        self.areas = AreaRunLedger(catalog, repository)
        self.cadence = cadence
        self.catalog = catalog
        self.control = control
        self.repository = repository

    async def async_reset_history(
        self, serial_number: str, plan_id: str | None = None
    ) -> None:
        """Reset one plan's room and area history or all managed history."""

        async def commit(_lease: MetadataLockLease) -> None:
            async with self.repository.commit(serial_number, user=True) as robot:
                if plan_id is not None and plan_id not in robot["plans"]:
                    raise KeyError(plan_id)
                pending = native_history.validated_native_reconciliation(
                    robot.get("pending_native_reconciliation")
                )
                clear_reconciliation = plan_id is None or (
                    pending is not None and pending["plan_id"] == plan_id
                )
                if clear_reconciliation:
                    robot.pop("pending_native_reconciliation", None)
                if plan_id is None:
                    robot["rotations"] = {}
                    robot["rooms"] = {}
                    robot["area_history"] = {}
                    robot["rotation_resets"] = {}
                else:
                    robot["rotations"].pop(plan_id, None)
                    robot["rotation_resets"][plan_id] = dt_util.utcnow().isoformat()
            if clear_reconciliation:
                self.control.cancel_reconciliation_tasks(serial_number)

        await self.repository.async_run_owned_metadata(
            serial_number,
            commit,
            notify=True,
            reject_on_admission_close=True,
        )

    async def async_begin_run(
        self,
        serial_number: str,
        plan_id: str,
        run_id: str,
        room_count: int,
        *,
        trigger: str,
        service: str,
        provenance: str | None = None,
        stop_policy: ManagedStopPolicy | None = None,
        finish_current_room: bool | None = None,
        finish_current_room_threshold: int | None = None,
        held_rooms: Sequence[Mapping[str, str]] = (),
    ) -> None:
        """Persist the bounded identity and provenance of a managed run."""

        async def commit(_lease: MetadataLockLease) -> None:
            async with self.repository.commit(serial_number) as robot:
                safe_provenance = normalize_run_provenance(provenance or trigger)
                policy = stop_policy or ManagedStopPolicy.for_admission(
                    robot["plans"].get(plan_id, {}),
                    finish_current_room,
                    finish_current_room_threshold,
                )
                robot["last_run"] = {
                    "run_id": run_id,
                    "plan_id": plan_id,
                    "plan_name": self.catalog.plan_name(serial_number, plan_id),
                    "started_at": dt_util.utcnow().isoformat(),
                    "ended_at": None,
                    "outcome": "running",
                    "reason_code": "run_started",
                    "trigger": safe_provenance,
                    "provenance": safe_provenance,
                    "service": service[:128],
                    "room_count": max(0, room_count),
                    "completed_room_count": 0,
                    **policy.stored(),
                }
                if held_rooms:
                    robot["last_run"]["held_rooms"] = [
                        dict(room) for room in held_rooms
                    ]

        await self.repository.async_run_owned_metadata(
            serial_number, commit, notify=True
        )

    async def async_finish_run(
        self,
        serial_number: str,
        run_id: str,
        outcome: str,
        reason_code: str,
        completed_room_count: int,
        *,
        terminal_activity: str | None = None,
        cause: str = "unknown",
        entity_id: str | None = None,
        context: Context | None = None,
    ) -> bool:
        """Finish one matching run as an owned sticky metadata transaction."""

        async def commit(
            _lease: MetadataLockLease,
        ) -> tuple[bool, list[dict[str, Any]]]:
            result: tuple[bool, list[dict[str, Any]]] = (False, [])
            try:
                async with self.repository.commit(serial_number):
                    result = self.finish_run_transaction(
                        serial_number,
                        run_id,
                        outcome,
                        reason_code,
                        completed_room_count,
                        terminal_activity=terminal_activity,
                        cause=cause,
                    )
            finally:
                # Release even when the save fails: a restart rebuilds
                # ownership from the persisted checkpoint and run ID.
                if result[0]:
                    self.cadence.release_prepared_run(serial_number, run_id)
            return result

        def after_commit(result: tuple[bool, list[dict[str, Any]]]) -> None:
            committed, unfinished = result
            if not committed:
                return
            self.repository.notify_listeners(serial_number)
            for room in unfinished:
                skipped = room.pop("result") == "skipped"
                self.repository.hass.bus.async_fire(
                    f"{DOMAIN}_room_skipped"
                    if skipped
                    else f"{DOMAIN}_room_ended_unverified",
                    {
                        **({"entity_id": entity_id} if entity_id else {}),
                        **room,
                        "run_id": run_id,
                        **(
                            {"reason_code": "owner_skipped"}
                            if skipped
                            else {
                                "reason_code": "unverified_completion",
                                "cause": "unknown",
                            }
                        ),
                    },
                    context=context,
                )

        result = await self.repository.async_run_owned_metadata(
            serial_number, commit, after_commit=after_commit
        )
        return bool(result and result[0])

    def finish_run_transaction(
        self,
        serial_number: str,
        run_id: str,
        outcome: str,
        reason_code: str,
        completed_room_count: int,
        *,
        terminal_activity: str | None,
        cause: str,
    ) -> tuple[bool, list[dict[str, Any]]]:
        """Persist one terminal managed-run outcome when its ID still matches."""
        robot = self.repository.robot(serial_number)
        run = self.repository.run_record(serial_number, run_id)
        if run is None:
            return False, []
        last_run = self.repository.draft_run(serial_number)
        max_rooms = run.room_count
        ended_at = dt_util.utcnow().isoformat()
        unfinished = close_unfinished_room_records(
            robot,
            plan_id=run.plan_id,
            run_id=run_id,
            ended_at=ended_at,
            skipped=self.skipped_room_ids(serial_number, run_id),
        )
        close_unfinished_area_records(robot, run_id=run_id, ended_at=ended_at)
        stored_completed_count = run.completed_room_count
        was_completed = run.outcome == "completed"
        completed = was_completed or (
            last_run.get("native_reconciled_completion") is True
            and max_rooms > 0
            and stored_completed_count >= max_rooms
        )
        last_run.update(
            {
                "ended_at": ended_at,
                "outcome": "completed" if completed else normalize_run_outcome(outcome),
                "reason_code": (
                    last_run.get("reason_code", "all_rooms_verified")
                    if was_completed
                    else "all_rooms_verified"
                    if completed
                    else reason_code[:64]
                ),
                "cause": (
                    last_run.get("cause", "verified_completion")
                    if was_completed
                    else "verified_completion"
                    if completed
                    else cause[:64]
                ),
                "completed_room_count": min(
                    max(0, max(completed_room_count, stored_completed_count)),
                    max_rooms,
                ),
            }
        )
        if terminal_activity is not None:
            last_run["terminal_activity"] = terminal_activity[:64]
        append_run_history(robot, LastRun.parse(last_run))
        last_run.pop("recovery_checkpoint", None)
        last_run.pop("native_reconciled_completion", None)
        last_run.pop("recovery_status", None)
        last_run.pop("recovery_reason", None)
        active = stored_active_plan(robot)
        if active is not None and active.run_id == run_id:
            robot["active_plan"] = None
        return True, unfinished

    def active_target(self, serial_number: str) -> ActivePlan | None:
        """Return the stored room or area being cleaned, never the projection."""
        return self.repository.active_plan(serial_number)

    @callback
    def active_run_id(self, serial_number: str) -> str | None:
        """Return the current managed run ID without exposing user context."""
        run = self.repository.last_run(serial_number)
        return run.run_id if run is not None and run.running else None

    async def async_mark_run_docked(
        self,
        serial_number: str,
        run_id: str,
        *,
        entity_id: str | None = None,
        context: Context | None = None,
        stop_fence_token: int | None = None,
    ) -> bool:
        """Close a stopped run as ``stopped_docked``, its one writer, once home.

        A running run closes after its ``plan_finished``, which ``plan_docked``
        so always follows. A failed run only has its matching fence cleared.
        """
        run = self.repository.run_record(serial_number, run_id)
        await self.control.async_wait_for_run_end(
            serial_number, run_id, run is not None and run.running
        )
        run = self.repository.run_record(serial_number, run_id)
        if run is not None and run.outcome == "failed" and stop_fence_token is not None:
            return await self.control.async_clear_stop_pending_if_token(
                serial_number, stop_fence_token, run_id=run_id
            )

        def mutate() -> dict[str, Any] | None:
            robot = self.repository.robot(serial_number)
            run = self.repository.run_record(serial_number, run_id)
            if run is None or run.outcome not in {"cancelled", "unverified"}:
                return None
            if stop_fence_token is not None and (
                self.control.stop_fence_token(serial_number) != stop_fence_token
                or robot.get(plan_storage.STOP_FENCE_RUN_ID) != run_id
            ):
                return None
            now = dt_util.utcnow().isoformat()
            provenance = run.provenance
            published = run.published()
            target = smart_stop_target_snapshot(published.get("smart_stop_target"))
            smart_stop = (
                published.get("stop_intent") == "after_room"
                and target is not None
                and smart_stop_target_completed(robot, target, run.plan_id, run_id)
            )
            run_end = {
                "outcome": "stopped_docked",
                "reason_code": "stopped_docked",
                "terminal_activity": "docked",
                "docked_at": now,
                "provenance": provenance,
            }
            if smart_stop:
                run_end["cause"] = "smart_stop"
            self.repository.draft_run(serial_number).update(run_end)
            history_end = {
                "outcome": "stopped_docked",
                "reason_code": "stopped_docked",
                "terminal_activity": "docked",
            }
            if smart_stop:
                history_end["cause"] = "smart_stop"
            update_run_history(robot, run_id, history_end)
            if stop_fence_token is not None:
                self.control.clear_stop_pending(serial_number)
            return {
                **({"entity_id": entity_id} if entity_id else {}),
                "run_id": run_id,
                "plan_id": run.plan_id,
                "outcome": "stopped_docked",
                "reason_code": "stopped_docked",
                "terminal_activity": "docked",
                "docked_at": now,
                "provenance": provenance,
                **(
                    {
                        "ending": "smart_stop",
                        "cause": "smart_stop",
                        "stop_intent": "after_room",
                        "smart_stop_target": target,
                    }
                    if smart_stop
                    else {}
                ),
            }

        def notify_docked(event_data: dict[str, Any] | None) -> None:
            if event_data is not None:
                self.repository.hass.bus.async_fire(
                    EVENT_PLAN_DOCKED, event_data, context=context
                )

        result = await self.repository.async_mutate_and_save(
            serial_number, mutate, after_commit=notify_docked
        )
        return result is not None

    async def async_mark_started(
        self,
        serial_number: str,
        plan_id: str,
        room: CleaningRoom,
        *,
        run_id: str | None = None,
    ) -> bool:
        """Record and publish the start of one room."""

        def mutate() -> bool:
            now = dt_util.utcnow().isoformat()
            record = self.room(serial_number, plan_id, room)
            robot = self.repository.robot(serial_number)
            run = (
                self.repository.run_record(serial_number, run_id)
                if run_id is not None
                else None
            )
            checkpoint = run.checkpoint if run is not None else None
            started_ids = (
                checkpoint.started_room_ids or () if checkpoint is not None else ()
            )
            duplicate = run_id is not None and room.room_id in started_ids
            if not duplicate:
                record["last_started"] = now
            record["last_result"] = "running"
            if run_id is not None:
                record["run_id"] = run_id
            else:
                record.pop("run_id", None)
            robot.pop("pending_native_reconciliation", None)
            previous = stored_active_plan(robot)
            # A restart rejoining the same room keeps its clock.
            same = (
                previous
                if previous is not None
                and run_id is not None
                and (duplicate or previous.status == "recovering")
                and previous.plan_id == plan_id
                and previous.room_id == room.room_id
                and previous.run_id == run_id
                else None
            )
            robot["active_plan"] = {
                "plan_id": plan_id,
                "plan_name": self.catalog.plan_name(serial_number, plan_id),
                "room_id": room.room_id,
                "room": room.name,
                "started": now if same is None else same.started or now,
                "status": "starting",
                "cleaning_started": None if same is None else same.cleaning_started,
                "active_elapsed_seconds": 0 if same is None else same.elapsed_seconds,
                "active_segment_started": (
                    None if same is None else same.segment_started
                ),
            }
            stop_policy = (
                run.stop_policy or (checkpoint.stop_policy if checkpoint else None)
                if run is not None
                else None
            )
            if stop_policy is not None:
                robot["active_plan"].update(stop_policy.stored())
            if run_id is not None:
                robot["active_plan"]["run_id"] = run_id
                if checkpoint is not None:
                    self.repository.draft_run(serial_number)["recovery_checkpoint"][
                        "started_room_ids"
                    ] = list(dict.fromkeys([*started_ids, room.room_id]))
            return not duplicate

        result = await self.repository.async_mutate_and_save(serial_number, mutate)
        return bool(result)

    async def async_mark_completed(
        self,
        serial_number: str,
        plan_id: str,
        room: CleaningRoom,
        *,
        run_id: str | None = None,
        completed_at: str | None = None,
        duration_seconds: int | None = None,
        verified_coverage_receipt: CoverageReceipt | None = None,
        completion_session_hash: str | None = None,
        completion_is_current: Callable[[], bool] | None = None,
    ) -> bool:
        """Advance room history only after the room finishes.

        Native record evidence (``completed_at``/``duration_seconds``) takes
        precedence over wall-clock tracking so one multi-room leg mission can
        credit each verified room with the robot's own per-room timing.
        """

        return await self._async_commit_room_result(
            serial_number,
            partial(
                self.mark_completed_transaction,
                serial_number,
                plan_id,
                room,
                run_id=run_id,
                completed_at=completed_at,
                duration_seconds=duration_seconds,
                verified_coverage_receipt=verified_coverage_receipt,
                completion_session_hash=completion_session_hash,
            ),
            completion_is_current,
            domain_locks=(self.repository.plan_write_lock(serial_number),),
        )

    async def _async_commit_room_result(
        self,
        serial_number: str,
        transaction: Callable[[], bool],
        completion_is_current: Callable[[], bool] | None,
        *,
        domain_locks: Sequence[asyncio.Lock] = (),
    ) -> bool:
        """Commit a room result only if the run still owns it under the lock."""

        def mutate() -> bool | None:
            if completion_is_current is not None and not completion_is_current():
                return None
            return transaction() or None

        return bool(
            await self.repository.async_mutate_and_save(
                serial_number, mutate, domain_locks=domain_locks
            )
        )

    def mark_completed_transaction(
        self,
        serial_number: str,
        plan_id: str,
        room: CleaningRoom,
        *,
        run_id: str | None = None,
        completed_at: str | None = None,
        duration_seconds: int | None = None,
        verified_coverage_receipt: CoverageReceipt | None = None,
        completion_session_hash: str | None = None,
    ) -> bool:
        """Credit verified completion inside its commit."""
        now_value = dt_util.utcnow()
        robot = self.repository.robot(serial_number)
        run = self.repository.last_run(serial_number)
        if run_id is not None and (
            run is None
            or run.run_id != run_id
            or not run.running
            or run.plan_id != plan_id
        ):
            return False
        # Counted in the room record's commit, so a crash before the plan
        # finalizer keeps the room.
        if (
            run is not None
            and run.running
            and run.plan_id == plan_id
            and not count_room(self.repository.draft_run(serial_number), room.room_id)
        ):
            # Already credited and saved with its room record.
            return True
        checkpoint = run.checkpoint if run is not None else None
        now = (
            completed_at
            if completed_at is not None
            and plan_timing.latest_timestamp(completed_at, now=now_value) is not None
            else now_value.isoformat()
        )
        snapshots = checkpoint.cadence_by_room if checkpoint is not None else None
        cadence_state = snapshots.get(room.room_id) if snapshots is not None else None
        identity = (
            cadence_state.get("identity")
            if isinstance(cadence_state, Mapping)
            else None
        )
        # The robot's own per-room time first, else the time this room ran.
        active = stored_active_plan(robot)
        duration: int | None = None
        if (
            isinstance(duration_seconds, int)
            and not isinstance(duration_seconds, bool)
            and duration_seconds > 0
        ):
            duration = duration_seconds
        elif (
            active is not None
            and active.plan_id == plan_id
            and active.room_id == room.room_id
        ):
            duration = plan_timing.active_elapsed_seconds(active, now_value) or None
        record_verified_completion(
            robot,
            VerifiedCompletion(
                plan_id,
                room.room_id,
                room.name,
                now,
                room,
                duration,
                identity if isinstance(identity, str) else None,
                run_id,
                completion_session_hash,
                run_id or now,
                cadence_state,
                verified_room_coverage(
                    checkpoint.coverage_evidence if checkpoint is not None else None,
                    verified_coverage_receipt,
                    room.room_id,
                    room.cleaning_mode,
                    room.coverage_setting,
                    cadence_state,
                )
                if run_id is not None
                else None,
                native=False,
            ),
            self.room(serial_number, plan_id, room),
            now=now_value,
        )
        if run_id is None or (
            active is not None and active.run_id == run_id and active.plan_id == plan_id
        ):
            robot["active_plan"] = None
        return True

    async def async_mark_ended_unverified(
        self,
        serial_number: str,
        plan_id: str,
        room: CleaningRoom,
        *,
        native_reconciliation: Mapping[str, object] | None = None,
        completion_is_current: Callable[[], bool] | None = None,
    ) -> bool:
        """Record an operational room handoff without claiming completion."""

        def mutate() -> bool:
            now_value = dt_util.utcnow()
            record = self.room(serial_number, plan_id, room)
            record["last_result"] = "ended_unverified"
            record["last_ended_unverified"] = now_value.isoformat()
            record["unverified_runs"] = stored_count(record, "unverified_runs") + 1
            active = self.repository.active_plan(serial_number)
            if active is not None:
                record["last_unverified_duration_seconds"] = (
                    plan_timing.active_elapsed_seconds(active, now_value)
                )
            robot = self.repository.robot(serial_number)
            if native_reconciliation is not None:
                pending = native_history.validated_native_reconciliation(
                    native_reconciliation, create_expiry=True
                )
                if pending is not None:
                    native_history.attach_cadence_state(robot, pending)
                    robot["pending_native_reconciliation"] = pending
            robot["active_plan"] = None
            return True

        return await self._async_commit_room_result(
            serial_number, mutate, completion_is_current
        )

    async def async_mark_failed(
        self,
        serial_number: str,
        plan_id: str,
        room: CleaningRoom,
        reason: str,
        *,
        native_reconciliation: Mapping[str, object] | None = None,
    ) -> None:
        """Persist failure separately so it never advances room history."""

        def mutate() -> bool:
            robot = self.repository.robot(serial_number)
            record = self.room(serial_number, plan_id, room)
            record["last_result"] = "failed"
            record["last_failed"] = dt_util.utcnow().isoformat()
            record["last_error"] = reason
            record["failed_runs"] = stored_count(record, "failed_runs") + 1
            if native_reconciliation is not None:
                pending = native_history.validated_native_reconciliation(
                    native_reconciliation, create_expiry=True
                )
                if pending is not None:
                    native_history.attach_cadence_state(robot, pending)
                    robot["pending_native_reconciliation"] = pending
            robot["active_plan"] = None
            return True

        await self.repository.async_mutate_and_save(serial_number, mutate)

    async def async_mark_suspended(
        self, serial_number: str, plan_id: str, room: CleaningRoom, reason: str
    ) -> None:
        def mutate() -> bool:
            now_value = dt_util.utcnow()
            record = self.room(serial_number, plan_id, room)
            record["last_result"] = "suspended"
            record["last_suspended"] = now_value.isoformat()
            record["last_suspend_reason"] = reason
            record["suspended_runs"] = stored_count(record, "suspended_runs") + 1
            robot = self.repository.robot(serial_number)
            if (active := stored_active_plan(robot)) is not None:
                robot["active_plan"].update(
                    active_elapsed_seconds=plan_timing.active_elapsed_seconds(
                        active, now_value
                    ),
                    active_segment_started=None,
                    status="suspended",
                    suspend_reason=reason,
                )
            return True

        await self.repository.async_mutate_and_save(serial_number, mutate)

    async def async_mark_verifying(
        self,
        serial_number: str,
        plan_id: str,
        room: CleaningRoom,
        *,
        checkpoint: CheckpointWrite | None = None,
    ) -> None:
        def mutate() -> bool:
            now_value = dt_util.utcnow()
            record = self.room(serial_number, plan_id, room)
            record["last_result"] = "verifying"
            robot = self.repository.robot(serial_number)
            if (active := stored_active_plan(robot)) is not None:
                stored = robot["active_plan"]
                stored.update(
                    active_elapsed_seconds=plan_timing.active_elapsed_seconds(
                        active, now_value
                    ),
                    active_segment_started=None,
                    status="verifying",
                )
                stored.pop("suspend_reason", None)
            run = self.repository.last_run(serial_number)
            if (
                run is not None
                and run.checkpoint is not None
                and checkpoint is not None
            ):
                checkpoint.apply(
                    self.repository.draft_run(serial_number)["recovery_checkpoint"]
                )
            return True

        await self.repository.async_mutate_and_save(serial_number, mutate)

    async def async_mark_resumed(
        self, serial_number: str, plan_id: str, room: CleaningRoom
    ) -> None:
        def mutate() -> bool:
            now = dt_util.utcnow().isoformat()
            record = self.room(serial_number, plan_id, room)
            record["last_result"] = "running"
            robot = self.repository.robot(serial_number)
            active = stored_active_plan(robot)
            if (
                active is not None
                and active.plan_id == plan_id
                and active.room_id == room.room_id
            ):
                stored = robot["active_plan"]
                stored["status"] = "running"
                if active.cleaning_started is None:
                    stored["cleaning_started"] = now
                    stats = global_room(robot, room.room_id, room.name)
                    # A room skipped later in this run gets these back.
                    for target in (record, stats):
                        prior = target.get("opportunity_before_run")
                        run_id = active.run_id
                        if (
                            run_id is None
                            or not isinstance(prior, dict)
                            or prior.get("run_id") != run_id
                        ):
                            target["opportunity_before_run"] = {
                                "run_id": run_id,
                                "value": target.get("last_opportunity"),
                            }
                    record["last_opportunity"] = now
                    stats["name"] = room.name
                    stats["last_opportunity"] = now
                if active.segment_started is None:
                    stored["active_segment_started"] = now
                stored.pop("suspend_reason", None)
            return True

        await self.repository.async_mutate_and_save(serial_number, mutate)

    async def async_mark_interrupted(
        self,
        serial_number: str,
        plan_id: str,
        room: CleaningRoom,
        reason: str,
        *,
        native_reconciliation: Mapping[str, object] | None = None,
    ) -> None:
        def mutate() -> bool:
            now = dt_util.utcnow().isoformat()
            robot = self.repository.robot(serial_number)
            record = self.room(serial_number, plan_id, room)
            record["last_result"] = "interrupted"
            record["last_interrupted"] = now
            record["last_error"] = reason
            record["interrupted_runs"] = stored_count(record, "interrupted_runs") + 1
            if native_reconciliation is not None:
                pending = native_history.validated_native_reconciliation(
                    native_reconciliation, create_expiry=True
                )
                if pending is not None:
                    native_history.attach_cadence_state(robot, pending)
                    robot["pending_native_reconciliation"] = pending
            if (active := stored_active_plan(robot)) is not None:
                robot["last_interrupted_plan"] = active.published()
            robot["active_plan"] = None
            return True

        await self.repository.async_mutate_and_save(serial_number, mutate)

    async def async_note_room_skipped(
        self, serial_number: str, run_id: str, room_id: str
    ) -> bool:
        """Remember a room the owner skipped while this run was cleaning."""

        def mutate() -> bool:
            run = self.repository.run_record(serial_number, run_id)
            if run is None or not run.running:
                return False
            skipped = self.repository.draft_run(serial_number).setdefault(
                "skipped_room_ids", []
            )
            if room_id not in skipped:
                skipped.append(room_id)
            return True

        return bool(await self.repository.async_mutate_and_save(serial_number, mutate))

    def skipped_room_ids(self, serial_number: str, run_id: str) -> frozenset[str]:
        """Return the rooms skipped during a run that is still running."""
        run = self.repository.run_record(serial_number, run_id)
        return run.skipped_room_ids if run is not None else frozenset()

    async def async_mark_settled(
        self,
        serial_number: str,
        plan_id: str,
        room: CleaningRoom,
        settled: Literal["skipped"] | RobotEnded,
        *,
        run_id: str | None,
        completion_is_current: Callable[[], bool],
    ) -> bool:
        """Close a skipped, unreachable or partly cleaned room without credit."""

        def mutate() -> bool:
            robot = self.repository.robot(serial_number)
            now = dt_util.utcnow()
            if settle_room_record(
                self.room(serial_number, plan_id, room),
                global_room(robot, room.room_id, room.name),
                settled if isinstance(settled, str) else settled.result,
                run_id=run_id or "",
                settled_at=now.isoformat(),
            ):
                count_partial_work(
                    robot,
                    self.repository.last_run(serial_number),
                    plan_id,
                    room,
                    settled,
                    run_id=run_id,
                    settled_at=now,
                )
            robot["active_plan"] = None
            return True

        return await self._async_commit_room_result(
            serial_number, mutate, completion_is_current
        )

    async def async_mark_cancelled(
        self,
        serial_number: str,
        plan_id: str,
        room: CleaningRoom,
        *,
        completion_is_current: Callable[[], bool] | None = None,
    ) -> bool:
        def mutate() -> bool:
            now_value = dt_util.utcnow()
            record = self.room(serial_number, plan_id, room)
            record["last_result"] = "cancelled"
            record["last_cancelled"] = now_value.isoformat()
            record["cancelled_runs"] = stored_count(record, "cancelled_runs") + 1
            active = self.repository.active_plan(serial_number)
            if active is not None:
                record["last_cancelled_duration_seconds"] = (
                    plan_timing.active_elapsed_seconds(active, now_value)
                )
            self.repository.robot(serial_number)["active_plan"] = None
            return True

        return await self._async_commit_room_result(
            serial_number, mutate, completion_is_current
        )

    def room(
        self, serial_number: str, plan_id: str, room: CleaningRoom
    ) -> dict[str, Any]:
        records = self.repository.rotation(serial_number, plan_id)["rooms"]
        record = records.get(room.room_id)
        if not isinstance(record, dict):
            record = {}
            records[room.room_id] = record
        plan_timing.admit_room_settings(record, room)
        record.update(asdict(room))
        return cast(dict[str, Any], record)
