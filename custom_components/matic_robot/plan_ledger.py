"""Observed run accounting and native-history completion commits."""

from __future__ import annotations

import asyncio
import hashlib
import logging
from collections.abc import (
    AsyncIterator,
    Callable,
    Iterable,
    Mapping,
    Sequence,
)
from contextlib import asynccontextmanager
from copy import deepcopy
from dataclasses import asdict
from datetime import datetime
from functools import partial
from typing import Any, Literal, cast
from uuid import UUID

from homeassistant.core import Context, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.util import dt as dt_util

from . import native_history, plan_state, plan_storage, plan_timing
from .client import (
    CleaningSessionRecord,
    CoverageReceipt,
    CoverageVerifier,
    FloorPlan,
    coverage_floor_hash,
    native_session_hash,
)
from .const import DOMAIN, EVENT_PLAN_DOCKED
from .coverage_accounting import (
    async_confirm_completed_coverage,
    coverage_evidence_from_storage,
    verified_room_coverage,
)
from .native_cadence import import_native_cadence
from .native_completion import RobotEnded
from .plan_cadence import (
    PlanCadence,
)
from .plan_catalog import PlanCatalog
from .plan_model import (
    AreaLeg,
    CleaningRoom,
    bounded_stop_threshold,
    managed_stop_policy,
    normalize_run_outcome,
    normalize_run_provenance,
    plan_floor_token,
    stored_count,
)
from .plan_records import ActivePlan, LastRun, stored_active_plan
from .plan_repository import (
    MetadataLockLease,
    PlanRepository,
)
from .room_settlement import count_partial_work, settle_room_record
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

_LOGGER = logging.getLogger(__name__)


def close_unfinished_area_records(
    robot: dict[str, Any], *, ended_at: str, run_id: str | None = None
) -> bool:
    """Retain accepted opportunities without inventing success after a stop/restart."""
    changed = False
    containers = [
        robot["area_history"],
        *(rotation.get("areas", {}) for rotation in robot["rotations"].values()),
    ]
    for records in containers:
        for record in records.values():
            if record.get("last_result") == "running" and (
                run_id is None or record.get("run_id") == run_id
            ):
                record.update(
                    {
                        "last_result": "ended_unverified",
                        "last_ended_unverified": ended_at,
                    }
                )
                changed = True
    return changed


def close_unfinished_room_records(
    robot: dict[str, Any],
    *,
    plan_id: str | None = None,
    run_id: str | None = None,
    ended_at: str | None = None,
    recovered_at: str | None = None,
    skipped: frozenset[str] = frozenset(),
) -> list[dict[str, str]]:
    """Close attempts lacking terminal evidence without inventing completion.

    A room the owner skipped during ``run_id`` closes as skipped instead, and
    its entry carries ``"result": "skipped"``.
    """
    closed = []
    for record_plan_id, rotation in robot["rotations"].items():
        if plan_id is not None and record_plan_id != plan_id:
            continue
        for room_id, record in rotation["rooms"].items():
            previous = record.get("last_result")
            if (
                not isinstance(previous, str)
                or previous not in {"running", "suspended", "verifying"}
                or (run_id is not None and record.get("run_id") != run_id)
            ):
                continue
            if room_id in skipped and run_id is not None and ended_at is not None:
                global_room = robot["rooms"].get(room_id)
                settle_room_record(
                    record,
                    global_room if isinstance(global_room, dict) else {},
                    "skipped",
                    run_id=run_id,
                    settled_at=ended_at,
                )
            else:
                record["last_result"] = "ended_unverified"
                record["unverified_runs"] = stored_count(record, "unverified_runs") + 1
            if ended_at is not None and room_id not in skipped:
                record["last_ended_unverified"] = ended_at
            if recovered_at is not None:
                record["recovered_at"] = recovered_at
                record["last_result_before_recovery"] = previous
            closed.append(
                {
                    "plan_id": record_plan_id,
                    "room_id": room_id,
                    "room": str(record.get("name", room_id)),
                    **{
                        key: record[key]
                        for key in ("cleaning_mode", "coverage_setting")
                        if isinstance(record.get(key), str)
                    },
                    "result": record["last_result"],
                }
            )
    return closed


class PlanLedger:
    """Account for observed runs without confusing activity with completion."""

    def __init__(
        self,
        cadence: PlanCadence,
        catalog: PlanCatalog,
        control: RunControl,
        repository: PlanRepository,
    ) -> None:
        self.cadence = cadence
        self.catalog = catalog
        self.control = control
        self.repository = repository

    @callback
    def pending_native_reconciliation(
        self, serial_number: str
    ) -> dict[str, Any] | None:
        """Return a copy of the exact late-completion marker, when present."""
        pending = native_history.validated_native_reconciliation(
            self.repository.robot(serial_number).get("pending_native_reconciliation")
        )
        return deepcopy(pending) if pending is not None else None

    async def async_import_native_history(
        self,
        serial_number: str,
        floor_plan: FloorPlan | None,
        records: Iterable[CleaningSessionRecord],
        *,
        generation: int | None = None,
        coverage_verifier: CoverageVerifier | None = None,
        current_floor_plan: Callable[[], FloorPlan | None] | None = None,
    ) -> bool | None:
        """Import native activity and reconcile only the matching pending room."""
        if floor_plan is None:
            return None
        floor_token = plan_floor_token(floor_plan)
        entry_generation = self.control.robot_generation(serial_number)
        proof_generation = self.control.motion_generation(serial_number)
        records = tuple(records)
        proof_pending = self.pending_native_reconciliation(serial_number)
        verified_coverage = None
        if proof_pending is not None:
            evidence_candidates = {
                evidence
                for marker in (proof_pending, *proof_pending.get("rooms", ()))
                if (
                    evidence := coverage_evidence_from_storage(
                        marker.get("coverage_evidence")
                    )
                )
                is not None
            }
            evidence = (
                next(iter(evidence_candidates))
                if len(evidence_candidates) == 1
                else None
            )
            if (
                evidence is not None
                and evidence.receipt.floor_hash == coverage_floor_hash(floor_plan)
            ):
                matches = next(
                    (
                        matched
                        for marker in proof_pending.get("rooms", [proof_pending])
                        if len(
                            matched := native_history.native_marker_matches(
                                records, marker
                            )
                        )
                        == 1
                    ),
                    (),
                )
                if len(matches) == 1:
                    verified_coverage = await async_confirm_completed_coverage(
                        evidence.receipt,
                        native_session_hash(matches[0].record.key),
                        coverage_verifier,
                    )
        reconciled: list[dict[str, Any]] = []

        async def commit(lease: MetadataLockLease) -> bool | None:
            motion_generation = self.control.motion_generation(serial_number)
            lease.release(self.control.command_lock(serial_number))
            async with self.native_history_commit(serial_number):
                if (
                    serial_number in self.repository.removed_robots
                    or self.control.robot_generation(serial_number) != entry_generation
                    or self.control.motion_generation(serial_number)
                    != motion_generation
                    or motion_generation != proof_generation
                    or (
                        generation is not None
                        and generation != self.control.robot_generation(serial_number)
                    )
                ):
                    return None
                if current_floor_plan is not None:
                    current = current_floor_plan()
                    if current is None or plan_floor_token(current) != floor_token:
                        return None
                return self.import_native_history_transaction(
                    serial_number,
                    floor_plan,
                    records,
                    reconciled=reconciled,
                    verified_coverage_receipt=verified_coverage
                    if proof_generation == motion_generation
                    and self.pending_native_reconciliation(serial_number)
                    == proof_pending
                    and current_floor_plan is not None
                    and (current_floor := current_floor_plan()) is not None
                    and plan_floor_token(current_floor) == plan_floor_token(floor_plan)
                    else None,
                )

        def after_commit(changed: bool | None) -> None:
            if not changed:
                return
            self.repository.notify_listeners(serial_number)
            for marker in reconciled:
                entity_id = er.async_get(self.repository.hass).async_get_entity_id(
                    "vacuum", DOMAIN, f"{serial_number}_vacuum"
                )
                self.repository.hass.bus.async_fire(
                    f"{DOMAIN}_room_reconciled",
                    {
                        **({"entity_id": entity_id} if entity_id else {}),
                        "plan_id": marker["plan_id"],
                        "room_id": marker["room_id"],
                        "room": marker["room"],
                        **(
                            {"run_id": marker["run_id"]} if marker.get("run_id") else {}
                        ),
                        "native_stop_reconciled": True,
                        "reason_code": "native_reconciled_completion",
                        "cause": "late_native_history",
                    },
                )

        result = await self.repository.async_run_owned_metadata(
            serial_number,
            commit,
            domain_locks=(
                self.repository.plan_write_lock(serial_number),
                self.repository.native_history_lock(serial_number),
                self.control.command_lock(serial_number),
            ),
            after_commit=after_commit,
        )
        return None if result is None else bool(result)

    async def async_process_native_history(
        self,
        serial_number: str,
        floor_plan: FloorPlan | None,
        records: Iterable[CleaningSessionRecord],
        *,
        generation: int | None = None,
        coverage_verifier: CoverageVerifier | None = None,
        current_floor_plan: Callable[[], FloorPlan | None] | None = None,
    ) -> bool | None:
        """Process one complete native-history page for its captured floor."""
        return await self.async_import_native_history(
            serial_number,
            floor_plan,
            records,
            generation=generation,
            coverage_verifier=coverage_verifier,
            current_floor_plan=current_floor_plan,
        )

    def import_native_history_transaction(
        self,
        serial_number: str,
        floor_plan: FloorPlan,
        records: Iterable[CleaningSessionRecord],
        *,
        reconciled: list[dict[str, Any]],
        verified_coverage_receipt: CoverageReceipt | None = None,
    ) -> bool:
        """Import and reconcile native history inside its commit."""
        robot = self.repository.robot(serial_number)
        records = tuple(records)
        changed = native_history.import_native_room_activity(robot, floor_plan, records)
        changed = import_native_cadence(robot, floor_plan, records) or changed
        changed = (
            native_history.reconcile_pending_native_history(
                robot,
                floor_plan,
                records,
                on_reconciled=reconciled.append,
                verified_coverage_receipt=verified_coverage_receipt,
            )
            or changed
        )
        changed = (
            native_history.import_daily_native_uncertainty(robot, floor_plan, records)
            or changed
        )
        return changed

    async def async_set_native_cleanings_enabled(
        self, serial_number: str, enabled: bool
    ) -> None:
        """Set the native cadence activation boundary without backfilling."""
        if not isinstance(enabled, bool):
            raise ValueError("native cleanings option must be boolean")

        async def commit(_lease: MetadataLockLease) -> bool:
            async with self.repository.commit(serial_number) as robot:
                state = robot.get("native_cleanings")
                if isinstance(state, dict) and state.get("enabled") is enabled:
                    return False
                robot["native_cleanings"] = {
                    "enabled": enabled,
                    "since": dt_util.utcnow().isoformat(),
                }
            return True

        await self.repository.async_run_owned_metadata(
            serial_number, commit, notify=True
        )

    async def async_claim_native_session(
        self, serial_number: str, session_id: str, *, run_id: str | None = None
    ) -> None:
        """Persist our command UUID before sending it to the robot."""
        canonical_id = str(UUID(session_id))
        claim = hashlib.sha256(canonical_id.encode("ascii")).hexdigest()

        async def commit(_lease: MetadataLockLease) -> bool:
            async with self.repository.commit(serial_number) as robot:
                if run_id is not None:
                    run = self.repository.run_record(serial_number, run_id)
                    if run is None or not run.running:
                        raise ValueError("managed run no longer owns this dispatch")
                claims = robot.setdefault("managed_native_sessions", {})
                if claim in claims:
                    return False
                claims[claim] = {"at": dt_util.utcnow().isoformat(), "run_id": run_id}
                # This is only a deduplication window; old claims cannot affect
                # any future session and must not make storage grow forever.
                for old_claim in tuple(claims)[
                    : -plan_state.MAX_MANAGED_NATIVE_SESSION_CLAIMS
                ]:
                    claims.pop(old_claim, None)
            return True

        await self.repository.async_run_owned_metadata(
            serial_number,
            commit,
            reject_on_admission_close=True,
        )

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
                plan = robot["plans"].get(plan_id, {})
                policy = stop_policy
                if policy is None and (
                    finish_current_room is not None
                    or finish_current_room_threshold is not None
                ):
                    # Older callers supplied the run's frozen settings separately.
                    enabled, threshold = managed_stop_policy(plan)
                    policy = ManagedStopPolicy(
                        legacy=(
                            enabled
                            if finish_current_room is None
                            else finish_current_room,
                            threshold
                            if finish_current_room_threshold is None
                            else bounded_stop_threshold(finish_current_room_threshold),
                        )
                    )
                if policy is None:
                    policy = ManagedStopPolicy.from_plan(plan)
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
            smart_stop_target = smart_stop_target_snapshot(
                published.get("smart_stop_target")
            )
            smart_stop = (
                published.get("stop_intent") == "after_room"
                and smart_stop_target is not None
                and smart_stop_target_completed(robot, published)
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
                        "smart_stop_target": smart_stop_target,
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

    async def async_mark_area_started(
        self,
        serial_number: str,
        plan_id: str,
        area: AreaLeg,
        *,
        run_id: str,
    ) -> None:
        """Publish the custom area a managed run is cleaning now.

        Dispatch alone is not a cleaning opportunity. History is recorded
        separately once the native session's owned start is confirmed.
        """

        def mutate() -> bool | None:
            robot = self.repository.robot(serial_number)
            run = self.repository.run_record(serial_number, run_id)
            if run is None or not run.running or run.plan_id != plan_id:
                return None
            previous = stored_active_plan(robot)
            # A restart rejoining the same area keeps its original start.
            same_area = (
                previous is not None
                and previous.run_id == run_id
                and previous.plan_id == plan_id
                and previous.area_id == area.area_id
            )
            robot["active_plan"] = {
                "plan_id": plan_id,
                "plan_name": self.catalog.plan_name(serial_number, plan_id),
                "area_id": area.area_id,
                "area": area.name,
                "started": previous.started
                if previous is not None and same_area
                else dt_util.utcnow().isoformat(),
                "status": "running",
                "run_id": run_id,
            }
            if run.stop_policy is not None:
                robot["active_plan"].update(run.stop_policy.stored())
            return True

        await self.repository.async_mutate_and_save(serial_number, mutate)

    async def async_mutate_area_history(
        self, serial_number: str, mutate: Callable[[], bool]
    ) -> bool:
        """Commit area evidence atomically; failed writes cannot publish credit."""

        async def commit(_lease: MetadataLockLease) -> bool:
            async with self.repository.commit(serial_number):
                if serial_number in self.repository.removed_robots:
                    return False
                return mutate()

        def notify(changed: bool) -> None:
            if changed:
                self.repository.notify_listeners(serial_number)

        result = await self.repository.async_run_owned_metadata(
            serial_number, commit, after_commit=notify
        )
        return bool(result)

    async def async_mark_area_accepted(
        self,
        serial_number: str,
        plan_id: str,
        area: AreaLeg,
        *,
        run_id: str,
        acceptance_is_current: Callable[[], bool],
    ) -> bool:
        """Record one owned cleaning opportunity, never a dispatch or a retry."""

        def mutate() -> bool:
            robot = self.repository.robot(serial_number)
            run = self.repository.run_record(serial_number, run_id)
            active = stored_active_plan(robot)
            if (
                not acceptance_is_current()
                or run is None
                or not run.running
                or run.plan_id != plan_id
                or active is None
                or active.run_id != run_id
                or active.area_id != area.area_id
                or active.plan_id != plan_id
            ):
                return False
            now = dt_util.utcnow().isoformat()
            rotation = self.rotation(serial_number, plan_id)
            for records in (rotation.setdefault("areas", {}), robot["area_history"]):
                record = records.get(area.area_id)
                if (
                    not isinstance(record, dict)
                    or record.get("fingerprint") != area.fingerprint
                ):
                    record = {"fingerprint": area.fingerprint}
                    records[area.area_id] = record
                if record.get("run_id") == run_id:
                    continue
                record.update(
                    {
                        "name": area.name,
                        "run_id": run_id,
                        "last_opportunity": now,
                        "last_result": "running",
                        "started_runs": stored_count(record, "started_runs") + 1,
                    }
                )
            return True

        return await self.async_mutate_area_history(serial_number, mutate)

    async def async_mark_area_finished(
        self,
        serial_number: str,
        area: AreaLeg,
        *,
        run_id: str,
        completed: bool = False,
        completion_is_current: Callable[[], bool] | None = None,
    ) -> bool:
        """Record an owned session end separately from interrupted attempts.

        Firmware has no drawn-area coverage result. Completion here means an
        accepted, continuously owned session ended normally, not room coverage
        or cadence credit. Repeated recovery callbacks cannot increment twice.
        """

        def mutate() -> bool:
            robot = self.repository.robot(serial_number)
            active = stored_active_plan(robot)
            run = self.repository.run_record(serial_number, run_id)
            if (
                active is None
                or active.run_id != run_id
                or active.area_id != area.area_id
                or run is None
                or not run.running
                or run.plan_id != active.plan_id
                or (
                    completed
                    and (completion_is_current is None or not completion_is_current())
                )
            ):
                return False
            rotation = robot["rotations"].get(active.plan_id, {})
            record = rotation.get("areas", {}).get(area.area_id, {})
            if completed and (
                record.get("run_id") != run_id
                or record.get("fingerprint") != area.fingerprint
            ):
                return False
            now = dt_util.utcnow().isoformat()
            for records in (rotation.get("areas", {}), robot["area_history"]):
                record = records.get(area.area_id, {})
                if (
                    record.get("run_id") != run_id
                    or record.get("fingerprint") != area.fingerprint
                ):
                    continue
                if record.get("last_completed_run_id") == run_id:
                    continue
                record["last_result"] = "completed" if completed else "interrupted"
                if completed:
                    record.update(
                        {
                            "last_completed": now,
                            "last_completed_run_id": run_id,
                            "completion_basis": "owned_session_ended",
                            "completed_runs": stored_count(record, "completed_runs")
                            + 1,
                        }
                    )
                else:
                    record["last_interrupted"] = now
            robot["active_plan"] = None
            return True

        return await self.async_mutate_area_history(serial_number, mutate)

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

    async def async_mark_native_completed(
        self,
        serial_number: str,
        plan_id: str,
        room: CleaningRoom,
        *,
        dispatched_at: datetime,
        completed_at: str | None = None,
        duration_seconds: int | None = None,
        room_identity: str | None = None,
        verified_coverage_receipt: CoverageReceipt | None = None,
        floor_plan: FloorPlan | None = None,
    ) -> bool:
        """Credit a native completion that arrived after managed cleanup.

        The native robot can finish its graceful STOP countdown after the
        managed runner has already recorded an error.  This method applies
        only to the exact pending dispatch captured by that runner and is
        therefore safe against later or superseding native sessions.
        """
        changed: list[bool] = []

        async def commit(_lease: MetadataLockLease) -> bool:
            async with self.native_history_commit(serial_number):
                return self.mark_native_completed_transaction(
                    serial_number,
                    plan_id,
                    room,
                    dispatched_at=dispatched_at,
                    completed_at=completed_at,
                    duration_seconds=duration_seconds,
                    room_identity=room_identity,
                    verified_coverage_receipt=verified_coverage_receipt,
                    floor_plan=floor_plan,
                    changed=lambda: changed.append(True),
                )

        def notify_if_changed(_result: bool) -> None:
            if changed:
                self.repository.notify_listeners(serial_number)

        result = await self.repository.async_run_owned_metadata(
            serial_number,
            commit,
            domain_locks=(self.repository.plan_write_lock(serial_number),),
            after_commit=notify_if_changed,
        )
        return bool(result)

    def mark_native_completed_transaction(
        self,
        serial_number: str,
        plan_id: str,
        room: CleaningRoom,
        *,
        dispatched_at: datetime,
        completed_at: str | None = None,
        duration_seconds: int | None = None,
        room_identity: str | None = None,
        verified_coverage_receipt: CoverageReceipt | None = None,
        floor_plan: FloorPlan | None = None,
        changed: Callable[[], None] | None = None,
    ) -> bool:
        """Reconcile late completion inside its native-history commit."""
        robot = self.repository.robot(serial_number)
        pending = native_history.validated_native_reconciliation(
            robot.get("pending_native_reconciliation")
        )
        if pending is None:
            return False
        # Grouped markers are reconciled atomically by the native-history import.
        if "rooms" in pending:
            return False
        if native_history.native_reconciliation_expired(pending):
            robot.pop("pending_native_reconciliation", None)
            if changed is not None:
                changed()
            return False
        if (
            pending["plan_id"] != plan_id
            or pending["room_id"] != room.room_id
            or dt_util.parse_datetime(pending["dispatched_at"]) != dispatched_at
            or not native_history.native_marker_on_floor(pending, floor_plan)
        ):
            return False
        if native_history.native_reconciliation_was_committed(robot, pending):
            robot.pop("pending_native_reconciliation", None)
            if changed is not None:
                changed()
            return False
        completed_value = (
            completed_at
            if isinstance(completed_at, str)
            and plan_timing.latest_timestamp(completed_at) is not None
            else dt_util.utcnow().isoformat()
        )
        room_settings = native_history.native_completion_settings(pending, room)
        native_history.record_native_completion(
            robot,
            plan_id,
            room,
            completed_at=completed_value,
            duration_seconds=duration_seconds,
            room_settings=room_settings,
            room_identity=room_identity,
            run_id=pending.get("run_id"),
            session_hash=pending.get("session_hash"),
            cadence_state=pending.get("cadence_state"),
            cadence_key=pending.get("run_id") or pending["dispatched_at"],
            verified_coverage=verified_room_coverage(
                pending.get("coverage_evidence"),
                verified_coverage_receipt,
                room.room_id,
                room_settings.cleaning_mode,
                room_settings.coverage_setting,
                pending.get("cadence_state"),
            )
            if room_settings is not None
            else None,
        )
        native_history.remember_native_reconciliation(robot, pending)
        native_history.repair_native_reconciled_run(robot, pending, plan_id)
        robot.pop("pending_native_reconciliation", None)
        if changed is not None:
            changed()
        return True

    async def async_clear_native_reconciliation(
        self,
        serial_number: str,
        plan_id: str,
        room_id: str,
        dispatched_at: datetime,
    ) -> bool:
        """Durably clear one exact late-completion marker after its watcher ends."""

        async def commit(_lease: MetadataLockLease) -> bool:
            async with self.repository.commit(serial_number) as robot:
                pending = native_history.validated_native_reconciliation(
                    robot.get("pending_native_reconciliation")
                )
                if (
                    pending is None
                    or pending["plan_id"] != plan_id
                    or pending["room_id"] != room_id
                    or dt_util.parse_datetime(pending["dispatched_at"]) != dispatched_at
                ):
                    return False
                robot.pop("pending_native_reconciliation", None)
            return True

        def notify_if_cleared(cleared: bool) -> None:
            if cleared:
                self.repository.notify_listeners(serial_number)

        result = await self.repository.async_run_owned_metadata(
            serial_number,
            commit,
            domain_locks=(self.control.command_lock(serial_number),),
            after_commit=notify_if_cleared,
        )
        return bool(result)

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

    def rotation(self, serial_number: str, plan_id: str) -> dict[str, Any]:
        rotations = self.repository.robot(serial_number)["rotations"]
        rotation = rotations.get(plan_id)
        if not isinstance(rotation, dict):
            rotation = {"rooms": {}}
            rotations[plan_id] = rotation
        return cast(dict[str, Any], rotation)

    def room(
        self, serial_number: str, plan_id: str, room: CleaningRoom
    ) -> dict[str, Any]:
        records = self.rotation(serial_number, plan_id)["rooms"]
        record = records.get(room.room_id)
        if not isinstance(record, dict):
            record = {}
            records[room.room_id] = record
        plan_timing.admit_room_settings(record, room)
        record.update(asdict(room))
        return cast(dict[str, Any], record)

    @asynccontextmanager
    async def native_history_commit(
        self, serial_number: str
    ) -> AsyncIterator[dict[str, Any]]:
        """Commit native-history evidence; replacement motion waits for it."""
        done = asyncio.Event()
        saves = self.repository.native_history_saves.setdefault(serial_number, set())
        saves.add(done)
        try:
            async with self.repository.commit(serial_number) as robot:
                yield robot
        finally:
            saves.discard(done)
            if not saves:
                self.repository.native_history_saves.pop(serial_number, None)
            done.set()
