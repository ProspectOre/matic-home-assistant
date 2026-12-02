"""Record accepted area sessions and their observed outcomes."""

from __future__ import annotations

from collections.abc import (
    Callable,
)
from typing import Any

from homeassistant.util import dt as dt_util

from .plan_catalog import PlanCatalog
from .plan_model import (
    AreaLeg,
    stored_count,
)
from .plan_records import stored_active_plan
from .plan_repository import (
    MetadataLockLease,
    PlanRepository,
)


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


class AreaRunLedger:
    """Track custom-area runs without crediting room coverage or cadence."""

    def __init__(self, catalog: PlanCatalog, repository: PlanRepository) -> None:
        self.catalog = catalog
        self.repository = repository

    async def async_mark_started(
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

    async def _async_mutate_area_history(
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

    async def async_mark_accepted(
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
            rotation = self.repository.rotation(serial_number, plan_id)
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

        return await self._async_mutate_area_history(serial_number, mutate)

    async def async_mark_finished(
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

        return await self._async_mutate_area_history(serial_number, mutate)
