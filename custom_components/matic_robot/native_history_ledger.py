"""Commit native cleaning history and reconcile late completion evidence."""

from __future__ import annotations

import asyncio
import hashlib
from collections.abc import (
    AsyncIterator,
    Callable,
    Iterable,
)
from contextlib import asynccontextmanager
from copy import deepcopy
from datetime import datetime
from typing import Any
from uuid import UUID

from homeassistant.core import callback
from homeassistant.helpers import entity_registry as er
from homeassistant.util import dt as dt_util

from . import native_history, plan_state, plan_timing
from .client import (
    CleaningSessionRecord,
    CoverageReceipt,
    CoverageVerifier,
    FloorPlan,
    coverage_floor_hash,
    native_session_hash,
)
from .const import DOMAIN
from .coverage_accounting import (
    async_confirm_completed_coverage,
    coverage_evidence_from_storage,
    verified_room_coverage,
)
from .native_cadence import import_native_cadence
from .plan_model import (
    CleaningRoom,
    plan_floor_token,
)
from .plan_repository import (
    MetadataLockLease,
    PlanRepository,
)
from .run_control import (
    RunControl,
)


class NativeHistoryLedger:
    """Reconcile native session records under the robot's motion and storage locks."""

    def __init__(self, control: RunControl, repository: PlanRepository) -> None:
        self.control = control
        self.repository = repository

    @callback
    def pending_reconciliation(self, serial_number: str) -> dict[str, Any] | None:
        """Return a copy of the exact late-completion marker, when present."""
        pending = native_history.validated_native_reconciliation(
            self.repository.robot(serial_number).get("pending_native_reconciliation")
        )
        return deepcopy(pending) if pending is not None else None

    async def async_import_history(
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
        proof_pending = self.pending_reconciliation(serial_number)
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
            async with self._native_history_commit(serial_number):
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
                return self._import_native_history_transaction(
                    serial_number,
                    floor_plan,
                    records,
                    reconciled=reconciled,
                    verified_coverage_receipt=verified_coverage
                    if proof_generation == motion_generation
                    and self.pending_reconciliation(serial_number) == proof_pending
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

    def _import_native_history_transaction(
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

    async def async_set_cleanings_enabled(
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

    async def async_claim_session(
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

    async def async_mark_completed(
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
            async with self._native_history_commit(serial_number):
                return self._mark_native_completed_transaction(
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

    def _mark_native_completed_transaction(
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

    async def async_clear_reconciliation(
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

    @asynccontextmanager
    async def _native_history_commit(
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
