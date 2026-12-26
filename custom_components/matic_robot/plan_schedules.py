"""Weekly times at which Home Assistant starts a saved plan.

The robot keeps its own schedules for rooms and refills. These are Home
Assistant's: a plan has more in it than a robot schedule can hold. Matic Map
edits them, and ``PlanScheduleRunner`` starts them.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass, field, replace
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Literal, cast
from uuid import uuid4

from homeassistant.components.calendar import CalendarEvent
from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.event import async_track_time_change
from homeassistant.helpers.start import async_at_started
from homeassistant.util import dt as dt_util

from .client import CoverageGuardError, MaticError
from .const import DOMAIN
from .managed_dispatch import ScheduleContext
from .native_schedules import (
    SCHEDULED_RUN_DURATION,
    WEEKDAY_NUMBERS,
    async_refill_schedules,
    refill_near,
    schedule_occurrences,
    weekly_starts,
)
from .occupancy import entry_vacuum_entity_id
from .plan_identity import async_identify_plan, plan_identities
from .plan_model import PlanRoomsHeldError, plan_setting
from .plan_storage import PlanRaisingStore
from .scheduled_start import (
    ScheduledStartDeferred,
    ScheduledStartUnconfirmed,
    deferred_guard_reason,
)
from .service_names import SERVICE_RUN_SELECTED_PLAN
from .service_plans import (
    only_daily_limit_holds,
    plan_occupancy_holds,
    saved_plan_preview,
)

if TYPE_CHECKING:
    from . import MaticConfigEntry, MaticRuntimeData

_LOGGER = logging.getLogger(__name__)

STORAGE_VERSION = 1
MAX_PLAN_SCHEDULES = 50
# A plan that can't start at its time starts as soon as it can within this
# time, and is skipped after it.
START_WINDOW = timedelta(hours=1)
# The robot starts its own schedule around the minute it is set for.
_ROBOT_SCHEDULE_MARGIN = timedelta(minutes=2)

type StartResult = Literal["starting", "started", "skipped"]
type SkipReason = Literal[
    "missed",
    "interrupted",
    "plan_replaced",
    "not_started",
    "unconfirmed",
    "robot_unavailable",
    "robot_busy",
    "robot_problem",
    "map_unavailable",
    "rooms_occupied",
    "plan_off",
    "plan_blocked",
    "daily_limit",
]
# Waiting won't change these before the start window ends.
_FINAL: frozenset[SkipReason] = frozenset({"plan_off", "plan_blocked", "daily_limit"})


@dataclass(frozen=True, slots=True)
class LastStart:
    """What came of the latest time a schedule was due."""

    at: datetime
    result: StartResult
    reason: SkipReason | None = None


@dataclass(frozen=True, slots=True)
class PlanSchedule:
    """A plan and the weekly time, in Home Assistant's time zone, it starts at.

    ``settled`` is the time up to which every start is dealt with: started,
    skipped, or from before the schedule was saved or turned on.
    """

    schedule_id: str
    plan_id: str
    weekdays: tuple[str, ...]
    minute: int
    enabled: bool
    settled: datetime
    last: LastStart | None = None

    claimed_date: str | None = None
    claimed_minute: int | None = None
    # A concurrent edit can keep the preceding result, never the in-flight one.
    last_before_claim: LastStart | None = field(default=None, kw_only=True)
    waiting_at: datetime | None = None
    waiting_reason: SkipReason | None = None
    # Which plan of that ID; see ``plan_identity``. A schedule saved without
    # one takes its plan's at the next look.
    plan_identity: str | None = None

    @property
    def revision(self) -> str:
        """Only edits change the revision. A start leaves an open form valid."""
        fields = self.plan_id, self.weekdays, self.minute, self.enabled
        return hashlib.sha256(json.dumps(fields).encode()).hexdigest()

    @property
    def completed(self) -> LastStart | None:
        """The last result that an edit keeps."""
        last = (
            self.last_before_claim
            if self.last and self.last.result == "starting"
            else self.last
        )
        return None if last and last.reason == "plan_replaced" else last

    def edited(self, **changes: Any) -> PlanSchedule:
        return replace(
            self,
            settled=dt_util.utcnow(),
            last=self.completed,
            last_before_claim=None,
            waiting_at=None,
            waiting_reason=None,
            **changes,
        )

    def replaced(self, identity: str | None) -> bool:
        """Whether this is on for another plan than the one with ``identity``."""
        return self.enabled and self.plan_identity not in (None, identity)

    def matched(self, identity: str | None) -> PlanSchedule:
        """Take the plan's identity if there was none, and turn off a stale row."""
        if self.plan_identity is None:
            return replace(self, plan_identity=identity)
        if not self.replaced(identity):
            return self
        last = LastStart(dt_util.utcnow(), "skipped", "plan_replaced")
        return replace(self.edited(enabled=False), last=last)

    def due_at(self, now: datetime) -> datetime | None:
        """Return the latest start that is neither settled nor still to come."""
        if not self.enabled:
            return None
        # A week holds every start there can be, so an older one never counts.
        since = max(self.settled, now - timedelta(days=7))
        at = max(self.starts(since, now + timedelta(microseconds=1)), default=None)
        if (
            at
            and self.claimed_minute == self.minute
            and self.claimed_date == dt_util.as_local(at).date().isoformat()
        ):
            return None
        return at

    def starts(self, after: datetime, before: datetime) -> list[datetime]:
        """Return the starts after ``after`` and before ``before``."""
        zone = dt_util.get_default_time_zone()
        return [
            start
            for start in weekly_starts(
                self.weekdays, self.minute, zone, after.astimezone(zone).date(), before
            )
            if start > after
        ]


def scheduled_events(
    runtime: MaticRuntimeData, start: datetime, end: datetime
) -> list[CalendarEvent]:
    """Return the runs of the robot's schedules and the scheduled plans, in order."""
    session = runtime.session
    events = schedule_occurrences(
        session.telemetry.value, session.floor.value, start, end
    )
    catalog = runtime.cleaning_plans.catalog
    plans = catalog.plans(session.info.serial_number)
    names = catalog.plan_names(session.info.serial_number)
    events += [
        CalendarEvent(
            start=dt_util.as_local(begins),
            end=dt_util.as_local(begins + SCHEDULED_RUN_DURATION),
            summary=names[schedule.plan_id],
        )
        for schedule in runtime.plan_schedules.all
        if schedule.enabled
        and (plan := plans.get(schedule.plan_id)) is not None
        and plan_setting(plan, "enabled")
        for begins in schedule.starts(start - SCHEDULED_RUN_DURATION, end)
    ]
    return sorted(events, key=lambda event: event.start_datetime_local.timestamp())


class _ScheduleStore(PlanRaisingStore):
    """Require a durable schedule claim before starting a plan."""

    write_error_message = "Plan schedules could not be saved"


class ScheduleChangedError(HomeAssistantError):
    """A different revision of this schedule is on file."""


class PlanSchedules:
    """One robot's plan schedules, kept in Home Assistant's private storage."""

    def __init__(self, hass: HomeAssistant, entry_id: str) -> None:
        self._store = _ScheduleStore(
            hass,
            STORAGE_VERSION,
            f"{DOMAIN}.plan_schedules.{entry_id}",
            private=True,
            atomic_writes=True,
        )
        self._lock = asyncio.Lock()
        self._schedules: dict[str, PlanSchedule] = {}
        self._listeners: set[Callable[[], None]] = set()
        self._pending_results: dict[int, tuple[LastStart, dict[str, PlanSchedule]]] = {}

    @property
    def has_pending_results(self) -> bool:
        """Whether a release or final result still needs to be saved."""
        return bool(self._pending_results)

    @property
    def waiting(self) -> dict[str, SkipReason]:
        """Reasons saved for occurrences that are still waiting."""
        return {
            row.schedule_id: row.waiting_reason
            for row in self.all
            if row.waiting_reason is not None
        }

    @property
    def all(self) -> tuple[PlanSchedule, ...]:
        return tuple(self._schedules.values())

    def get(self, schedule_id: str) -> PlanSchedule | None:
        return self._schedules.get(schedule_id)

    @callback
    def async_add_listener(self, listener: Callable[[], None]) -> CALLBACK_TYPE:
        """Call ``listener`` after a schedule changes."""
        self._listeners.add(listener)
        return lambda: self._listeners.discard(listener)

    async def async_load(self) -> None:
        async with self._lock:
            stored = await self._store.async_load()
            items = stored.get("schedules") if isinstance(stored, dict) else None
            loaded = (
                _decode(item) for item in (items if isinstance(items, list) else [])
            )
            self._schedules = {item.schedule_id: item for item in loaded if item}

    def _current(self, schedule_id: str, revision: str | None) -> PlanSchedule:
        item = self.get(schedule_id)
        if item is None or (revision is not None and item.revision != revision):
            raise ScheduleChangedError
        return item

    async def async_save(
        self,
        plan_id: str,
        weekdays: tuple[str, ...],
        minute: int,
        *,
        schedule_id: str | None = None,
        revision: str | None = None,
        plan_identity: str | None = None,
    ) -> None:
        """Adding a time turns it on. Editing a time keeps its switch."""
        weekdays = tuple(day for day in WEEKDAY_NUMBERS if day in weekdays)
        async with self._lock:
            before = (
                self._current(schedule_id, revision)
                if schedule_id is not None
                else None
            )
            enabled = before is None or before.enabled
            rows = self._schedules.copy()
            if before:
                del rows[before.schedule_id]
            for item in rows.values():
                if (item.plan_id, item.weekdays, item.minute) == (
                    plan_id,
                    weekdays,
                    minute,
                ):
                    rows[item.schedule_id] = item.edited(
                        enabled=enabled or item.enabled, plan_identity=plan_identity
                    )
                    await self._async_replace(rows)
                    return
            if len(rows) >= MAX_PLAN_SCHEDULES:
                raise ValueError("too many plan schedules")
            if before and before.plan_id == plan_id:
                row = before.edited(
                    weekdays=weekdays, minute=minute, plan_identity=plan_identity
                )
            else:
                row = PlanSchedule(
                    schedule_id or uuid4().hex,
                    plan_id,
                    weekdays,
                    minute,
                    enabled,
                    dt_util.utcnow(),
                    before.completed if before else None,
                    plan_identity=plan_identity,
                )
            await self._async_replace({**self._schedules, row.schedule_id: row})

    async def async_set_enabled(
        self,
        schedule: PlanSchedule,
        enabled: bool,
        *,
        revision: str | None = None,
        plan_identity: str | None = None,
    ) -> None:
        """Turning one on is for the plan there is now, ``plan_identity``."""
        async with self._lock:
            row = self._current(schedule.schedule_id, revision).edited(enabled=enabled)
            if enabled:
                row = replace(row, plan_identity=plan_identity)
            await self._async_replace({**self._schedules, row.schedule_id: row})

    async def async_match_plans(self, identities: Mapping[str, str | None]) -> None:
        """Turn off a schedule whose plan was replaced by another of that ID."""
        async with self._lock:
            rows = {
                item.schedule_id: item.matched(identities.get(item.plan_id))
                for item in self.all
            }
            if rows != self._schedules:
                await self._async_replace(rows)

    async def async_put(
        self, schedule: PlanSchedule, *, last: LastStart | None = None
    ) -> None:
        """Insert a row, or settle a start if the same row is still present."""
        async with self._lock:
            if last is not None:
                if self.get(schedule.schedule_id) is not schedule:
                    return
                schedule = replace(
                    schedule,
                    settled=max(schedule.settled, last.at),
                    last=last,
                    waiting_at=None,
                    waiting_reason=None,
                )
            await self._async_replace(
                {**self._schedules, schedule.schedule_id: schedule}
            )

    async def async_settle(self, schedule_id: str, last: LastStart) -> None:
        if (schedule := self.get(schedule_id)) is not None:
            await self.async_put(schedule, last=last)

    async def async_claim(
        self, schedule: PlanSchedule, at: datetime
    ) -> tuple[LastStart, dict[str, PlanSchedule]] | None:
        """Save one claim for all the rows that would start this plan now."""
        async with self._lock:
            if self.get(schedule.schedule_id) is not schedule:
                return None
            claim = LastStart(at, "starting")
            local_date = dt_util.as_local(at).date().isoformat()
            rows = self._schedules.copy()
            previous: dict[str, PlanSchedule] = {}
            for row in self.all:
                if row.plan_id == schedule.plan_id and row.due_at(at) == at:
                    previous[row.schedule_id] = row
                    rows[row.schedule_id] = replace(
                        row,
                        settled=at,
                        last=claim,
                        last_before_claim=row.completed,
                        claimed_date=local_date,
                        claimed_minute=row.minute,
                        waiting_at=None,
                        waiting_reason=None,
                    )
            await self._async_replace(rows)
        # Let edits queued during the write finish before deciding to dispatch.
        async with self._lock:
            current = self.get(schedule.schedule_id)
            if (
                current is not None
                and current.last is claim
                and current.revision == schedule.revision
                and schedule.due_at(dt_util.utcnow()) == at
            ):
                return claim, previous
            # No command was sent. Release any unchanged siblings for the next
            # look, preserving the switch, edits and deletions that won the race.
            # Publish fresh rows so this look cannot dispatch a sibling from
            # its snapshot taken before the claim.
            await self._async_release(claim, previous, None)
            return None

    async def async_wait(
        self, schedule: PlanSchedule, at: datetime, reason: SkipReason
    ) -> None:
        """Save a changed waiting reason for this occurrence only."""
        async with self._lock:
            if self.get(schedule.schedule_id) is not schedule:
                return
            if schedule.waiting_at == at and schedule.waiting_reason == reason:
                return
            await self._async_replace(
                {
                    **self._schedules,
                    schedule.schedule_id: replace(
                        schedule, waiting_at=at, waiting_reason=reason
                    ),
                }
            )

    async def async_defer(
        self, claim: LastStart, previous: dict[str, PlanSchedule], reason: SkipReason
    ) -> None:
        """Release a claim only when the service proved it sent nothing."""
        async with self._lock:
            await self._async_release(claim, previous, reason)

    async def _async_release(
        self,
        claim: LastStart,
        previous: dict[str, PlanSchedule],
        reason: SkipReason | None,
    ) -> None:
        """Save a release while holding the lock, retaining it on write failure."""
        changes = {
            key: replace(
                row,
                waiting_at=claim.at if reason is not None else row.waiting_at,
                waiting_reason=reason if reason is not None else row.waiting_reason,
            )
            for key, row in previous.items()
        }
        await self._async_save_result(claim, changes)

    async def async_finish(self, claim: LastStart, last: LastStart) -> None:
        """Settle the whole occurrence without reopening it for dispatch."""
        async with self._lock:
            changes = {
                row.schedule_id: replace(row, last=last, last_before_claim=None)
                for row in self.all
                if row.last is claim
            }
            await self._async_save_result(claim, changes)

    async def _async_save_result(
        self, claim: LastStart, changes: dict[str, PlanSchedule]
    ) -> None:
        """Retry only the write. Never overwrite an edit or a later claim."""
        current = {
            row.schedule_id: changes[row.schedule_id]
            for row in self.all
            if row.last is claim and row.schedule_id in changes
        }
        if current:
            self._pending_results[id(claim)] = claim, current
            await self._async_replace({**self._schedules, **current})
        self._pending_results.pop(id(claim), None)

    async def async_retry_results(self) -> None:
        """Finish pending writes before looking for new starts."""
        async with self._lock:
            for claim, changes in tuple(self._pending_results.values()):
                await self._async_save_result(claim, changes)

    async def async_delete(
        self, schedule_id: str, *, revision: str | None = None
    ) -> None:
        async with self._lock:
            self._current(schedule_id, revision)
            await self._async_keep(lambda item: item.schedule_id != schedule_id)

    async def async_forget_plan(self, plan_id: str) -> None:
        """Before reusing an ID, remove only schedules left under that ID."""
        async with self._lock:
            await self._async_keep(lambda item: item.plan_id != plan_id)

    async def async_keep_plans(self, plans: Callable[[], set[str]]) -> None:
        """Read the live catalog after waiting for any pending schedule writes."""
        async with self._lock:
            plan_ids = plans()
            await self._async_keep(lambda item: item.plan_id in plan_ids)

    async def async_remove(self) -> None:
        async with self._lock:
            await self._store.async_remove()

    async def _async_keep(self, keep: Callable[[PlanSchedule], bool]) -> None:
        kept = {item.schedule_id: item for item in self.all if keep(item)}
        if len(kept) != len(self._schedules):
            await self._async_replace(kept)

    async def _async_replace(self, schedules: dict[str, PlanSchedule]) -> None:
        await self._store.async_save(
            {"schedules": [_encode(item) for item in schedules.values()]}
        )
        self._schedules = schedules
        self.async_changed()

    @callback
    def async_changed(self) -> None:
        for listener in tuple(self._listeners):
            listener()


class PlanScheduleRunner:
    """Start each scheduled plan once, at its time or as soon after as it can.

    It looks once a minute. A start that has to wait, because the robot is
    busy or can't be reached, is tried again for ``START_WINDOW``. A start is
    saved as begun before the robot hears of it, so a restart can lose one but
    never repeats one. A clean that is under way is never replaced.
    """

    def __init__(self, hass: HomeAssistant, entry: MaticConfigEntry) -> None:
        self._hass = hass
        self._entry = entry
        self._schedules = entry.runtime_data.plan_schedules
        self._plans = entry.runtime_data.cleaning_plans
        self._serial = entry.runtime_data.session.info.serial_number
        self._known_plans = self._plan_ids()
        self._running = False

    @callback
    def async_start(self) -> None:
        """Watch the clock and the saved plans until the entry unloads."""
        self._entry.async_on_unload(
            self._plans.repository.async_add_listener(self._serial, self._plans_changed)
        )
        self._entry.async_on_unload(async_at_started(self._hass, self._async_begin))

    @callback
    def _async_begin(self, _hass: HomeAssistant) -> None:
        self._plans_changed()
        self._entry.async_on_unload(
            async_track_time_change(self._hass, self._async_minute, second=0)
        )
        self._async_minute(dt_util.utcnow())

    def _plan_ids(self) -> set[str]:
        return set(self._plans.catalog.plan_names(self._serial))

    @callback
    def _plans_changed(self) -> None:
        plans = self._plan_ids()
        deleted = self._known_plans - plans
        self._known_plans = plans
        identities = plan_identities(self._plans.repository, self._serial)
        # A pending save is not visible in all until its write succeeds.
        if deleted or any(
            item.plan_id not in plans
            or item.plan_identity is None
            or item.replaced(identities.get(item.plan_id))
            for item in self._schedules.all
        ):
            self._entry.async_create_task(self._hass, self._async_settle_plans())

    async def _async_settle_plans(self) -> None:
        """Drop the schedules of deleted plans, and match the rest to theirs."""
        repository = self._plans.repository
        try:
            await self._schedules.async_keep_plans(self._plan_ids)
            for item in self._schedules.all:
                if item.plan_identity is None:
                    await async_identify_plan(repository, self._serial, item.plan_id)
            await self._schedules.async_match_plans(
                plan_identities(repository, self._serial)
            )
        except HomeAssistantError:
            _LOGGER.error("Could not match the schedules to the saved plans")

    @callback
    def _async_minute(self, now: datetime) -> None:
        now = dt_util.as_utc(now)
        # A start can take minutes, and the looks due meanwhile are left out.
        if not self._running and (
            self._schedules.has_pending_results
            or any(item.due_at(now) for item in self._schedules.all)
        ):
            self._running = True
            self._entry.async_create_background_task(
                self._hass, self._async_look(now), f"{DOMAIN} scheduled plans"
            )

    async def _async_look(self, now: datetime) -> None:
        try:
            try:
                await self._schedules.async_retry_results()
            except HomeAssistantError:
                _LOGGER.error("A scheduled plan's pending result couldn't be saved")
                return
            due = [
                (at, item) for item in self._schedules.all if (at := item.due_at(now))
            ]
            for at, schedule in sorted(due, key=lambda each: each[0]):
                # Changed or removed since: the next look sees what it is now.
                if self._schedules.get(schedule.schedule_id) is not schedule:
                    continue
                try:
                    if schedule.plan_id not in self._plans.catalog.plan_names(
                        self._serial
                    ):
                        await self._schedules.async_delete(
                            schedule.schedule_id, revision=schedule.revision
                        )
                    elif schedule.replaced(
                        plan_identities(self._plans.repository, self._serial).get(
                            schedule.plan_id
                        )
                    ):
                        await self._async_settle_plans()
                    elif await self._async_due(schedule, at, now):
                        break
                except HomeAssistantError:
                    _LOGGER.error("A scheduled plan's start couldn't be saved")
        finally:
            self._running = False

    async def _async_due(
        self, schedule: PlanSchedule, at: datetime, now: datetime
    ) -> bool:
        """Start, skip or hold a due plan; return whether it was sent."""
        schedule_id = schedule.schedule_id
        reason: SkipReason | None = (
            schedule.waiting_reason if schedule.waiting_at == at else "missed"
        )
        if now - at < START_WINDOW:
            reason = self._obstacle(schedule.plan_id, now)
            if reason is None:
                reason = await self._async_robot_obstacle()
                now = dt_util.utcnow()
                if (
                    self._schedules.get(schedule_id) is not schedule
                    or schedule.due_at(now) != at
                ):
                    return False
                if schedule.plan_id not in self._plans.catalog.plan_names(self._serial):
                    await self._schedules.async_delete(
                        schedule_id, revision=schedule.revision
                    )
                    return False
                reason = reason or self._obstacle(schedule.plan_id, now)
            if now - at >= START_WINDOW:
                reason = reason or "missed"
            elif reason is not None and reason not in _FINAL:
                await self._schedules.async_wait(schedule, at, reason)
                return False
        if reason is not None:
            await self._schedules.async_settle(
                schedule_id, LastStart(at, "skipped", reason)
            )
            return False
        claimed = await self._schedules.async_claim(schedule, at)
        if claimed is None:
            return False
        claim, previous = claimed
        if (
            not at <= dt_util.utcnow() < at + START_WINDOW
            or schedule.plan_id not in self._plans.catalog.plan_names(self._serial)
        ):
            await self._schedules.async_finish(
                claim, LastStart(at, "skipped", "not_started")
            )
            return False
        context = ScheduleContext()
        try:
            await self._hass.services.async_call(
                DOMAIN,
                SERVICE_RUN_SELECTED_PLAN,
                {"entity_id": self._vacuum(), "plan": schedule.plan_id},
                blocking=True,
                context=context,
            )
        except ScheduledStartDeferred as err:
            await self._schedules.async_defer(claim, previous, err.reason)
            return False
        except HomeAssistantError as err:
            # Validation can reject the call before the run task exists.
            if (
                context.attempted
                or context.sent
                or isinstance(err, ScheduledStartUnconfirmed)
            ):
                last = LastStart(at, "skipped", "unconfirmed")
            elif getattr(err, "translation_key", None) == "robot_unavailable":
                await self._schedules.async_defer(claim, previous, "robot_unavailable")
                return False
            else:
                last = LastStart(at, "skipped", "not_started")
        else:
            last = LastStart(at, "started")
        try:
            await self._schedules.async_finish(claim, last)
        except HomeAssistantError:
            # The command may already be running. Give it the rest of this tick.
            _LOGGER.error("A scheduled plan's result couldn't be saved")
        return True

    async def _async_robot_obstacle(self) -> SkipReason | None:
        """Check native activity and refills before recording a run."""
        runtime = self._entry.runtime_data
        try:
            # The cached vacuum state can miss an active mission. Check before
            # opening the run as well as at the actual dispatch boundary.
            await runtime.client.async_check_idle_for_plan()
            refills = await async_refill_schedules(runtime.client)
        except CoverageGuardError as err:
            return deferred_guard_reason(err)
        except MaticError:
            return "robot_unavailable"
        # Only a known occurrence competes for this minute. An unread
        # collection, unlike an entry with no occurrence, is retried above.
        zone = runtime.session.telemetry.value.timezone
        near = refill_near(refills, zone, dt_util.utcnow(), _ROBOT_SCHEDULE_MARGIN)
        return "robot_busy" if near else None

    def _vacuum(self) -> str | None:
        return entry_vacuum_entity_id(self._hass, self._entry.entry_id)

    def _obstacle(self, plan_id: str, now: datetime) -> SkipReason | None:
        """Return why the plan can't start now, or None."""
        plan = self._plans.catalog.plan(self._serial, plan_id)
        if not plan_setting(plan, "enabled"):
            return "plan_off"
        vacuum = self._vacuum()
        session = self._entry.runtime_data.session
        if vacuum is None or session.error.value is not None:
            return "robot_unavailable"
        if (
            session.telemetry.value.scheduled_cleanings is None
            and self._entry.runtime_data.client.endpoint_health.get("schedule_events")
            != "EndpointUnsupportedError"
        ):
            return "robot_unavailable"
        if self._busy(now):
            return "robot_busy"
        operational = session.state.value.operational
        # An open lid stops no clean under way, but nothing new starts under one.
        if operational.blocking_error_codes or operational.lid_open:
            return "robot_problem"
        return self._plan_obstacle(plan_id, vacuum)

    def _busy(self, now: datetime) -> bool:
        """Return whether the robot has something else to do, or is about to."""
        runtime = self._entry.runtime_data
        control = self._plans.control
        state = runtime.session.state.value.operational
        return (
            state.cleaning
            or state.paused
            or state.returning
            or state.recharge_and_resume
            or state.heading_to_sink
            or state.waiting_for_refill
            or runtime.photo_tours.running
            or control.lock(self._serial).locked()
            or control.stop_pending(self._serial)
            or self._plans.recovery.recovery_run(self._serial) is not None
            # Its own schedule for about now goes first, seen running or not.
            or any(
                abs(event.start_datetime_local - now) <= _ROBOT_SCHEDULE_MARGIN
                for event in schedule_occurrences(
                    runtime.session.telemetry.value,
                    None,
                    now,
                    now + _ROBOT_SCHEDULE_MARGIN + timedelta(microseconds=1),
                )
            )
        )

    def _plan_obstacle(self, plan_id: str, vacuum: str) -> SkipReason | None:
        runtime = self._entry.runtime_data
        floor = runtime.session.floor.value
        if (
            floor is None
            or not floor.rooms
            or not runtime.slam_map.floor_plan_is_current(floor)
        ):
            return "map_unavailable"
        rooms = {room.id: room.name for room in floor.rooms}
        held = plan_occupancy_holds(
            self._hass, self._plans, self._serial, vacuum, plan_id, rooms
        )
        try:
            _floor, preview, _token = saved_plan_preview(
                self._plans,
                self._serial,
                self._entry,
                rooms,
                plan_id,
                held_rooms=held,
            )
        except PlanRoomsHeldError:
            return "rooms_occupied"
        except KeyError, ValueError:
            return "plan_blocked"
        return "daily_limit" if only_daily_limit_holds(preview) else None


def _encode(schedule: PlanSchedule) -> dict[str, Any]:
    last = schedule.last
    data = asdict(schedule)
    del data["last_before_claim"]
    return {
        **data,
        "settled": schedule.settled.isoformat(),
        "waiting_at": schedule.waiting_at.isoformat() if schedule.waiting_at else None,
        "last": last and {**asdict(last), "at": last.at.isoformat()},
    }


def _decode(data: Any) -> PlanSchedule | None:
    try:
        weekdays = tuple(day for day in WEEKDAY_NUMBERS if day in data["weekdays"])
        minute = int(data["minute"])
        settled = datetime.fromisoformat(data["settled"])
        last = data["last"]
        if last is not None:
            at = datetime.fromisoformat(last["at"])
            # A start still under way when it was saved was cut off by a stop
            # or restart, and may or may not have reached the robot.
            last = (
                LastStart(at, "skipped", "interrupted")
                if last["result"] == "starting"
                else LastStart(
                    at,
                    cast(StartResult, str(last["result"])),
                    cast(SkipReason | None, last["reason"]),
                )
            )
        schedule = PlanSchedule(
            str(data["schedule_id"]),
            str(data["plan_id"]),
            weekdays,
            minute,
            data["enabled"] is True,
            settled,
            last,
            data.get("claimed_date"),
            data.get("claimed_minute"),
            datetime.fromisoformat(data["waiting_at"])
            if data.get("waiting_at")
            else None,
            cast(SkipReason | None, data.get("waiting_reason")),
            data.get("plan_identity"),
        )
    except KeyError, TypeError, ValueError:
        return None
    return schedule if weekdays and 0 <= minute < 24 * 60 and settled.tzinfo else None
