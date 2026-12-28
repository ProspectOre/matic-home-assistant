"""Read-only robot status, schedule and map-zone tools."""

from __future__ import annotations

from datetime import UTC, timedelta
from typing import TYPE_CHECKING, Any, cast, override

import probatio
from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import llm
from homeassistant.util import dt as dt_util
from homeassistant.util.json import JsonObjectType

from .client import zone_overlaps_polygon
from .const import (
    DOMAIN,
)
from .llm_common import (
    READ_ONLY,
    ROBOT_FIELD,
    MaticTool,
    entry_name,
)
from .plan_model import plan_setting
from .plan_schedules import scheduled_events

if TYPE_CHECKING:
    from . import MaticConfigEntry

MAX_SCHEDULE_RESULTS = 64
MAX_SCHEDULE_DAYS = 14
MAX_ZONE_RESULTS = 64


class MaticGetOperationsTool(MaticTool):
    """Return current robot, plan and run state."""

    name = "MaticGetOperations"
    title = "Get robot status"
    description = (
        "Returns read-only status for every loaded robot: live activity, whether "
        "a plan is running, the active room and its sampled time estimate, the "
        "names of its saved plans, and dust-bag observations."
    )
    annotations = READ_ONLY

    @override
    async def async_run(
        self,
        hass: HomeAssistant,
        args: dict[str, Any],
        llm_context: llm.LLMContext,
    ) -> llm.ToolResult:
        entries = self.entries(hass, llm_context)
        return llm.ToolResult(
            data={
                "read_only": True,
                "robots": [_robot_summary(hass, entry) for entry in entries],
                "robot_count": len(entries),
            }
        )


class MaticGetSchedulesTool(MaticTool):
    """Return the robot's schedules, the scheduled plans and their next runs."""

    name = "MaticGetSchedules"
    title = "Get robot schedules"
    description = (
        "Returns the robot's own weekly cleaning schedules, with their rooms and "
        "cleaning mode, and the saved plans Home Assistant starts on a schedule. "
        "Water refill schedules are excluded. Includes scheduled runs still to "
        "start. Reads up to 64 schedules. When "
        "schedules_readable is false, the robot's schedules "
        "couldn't be read, so say they are unknown. Read-only: this can't "
        "change a schedule."
    )
    annotations = READ_ONLY
    parameters = llm.Tool.parameters.extend(
        {
            **ROBOT_FIELD,
            probatio.Optional("days", default=7): probatio.All(
                probatio.Coerce(int),
                probatio.Range(min=1, max=MAX_SCHEDULE_DAYS),
            ),
        }
    )

    @override
    async def async_run(
        self,
        hass: HomeAssistant,
        args: dict[str, Any],
        llm_context: llm.LLMContext,
    ) -> llm.ToolResult:
        entry = self.resolve_entry(hass, llm_context, args.get("robot"))
        session = entry.runtime_data.session
        floor_plan = session.floor.value
        telemetry = session.telemetry.value
        room_names = (
            {room.protocol_id: room.name for room in floor_plan.rooms}
            if floor_plan is not None
            else {}
        )
        catalog = entry.runtime_data.cleaning_plans.catalog
        plans = catalog.plans(session.info.serial_number)
        names = catalog.plan_names(session.info.serial_number)
        now = dt_util.now()
        # A run's nominal block can overlap now after it started; list only
        # starts still ahead.
        upcoming = [
            event
            for event in scheduled_events(
                entry.runtime_data,
                now.astimezone(UTC),
                now.astimezone(UTC) + timedelta(days=args["days"]),
            )
            if event.start_datetime_local.timestamp() >= now.timestamp()
        ]
        return llm.ToolResult(
            data={
                "read_only": True,
                "robot": entry_name(entry),
                # The schedule count is unknown when the robot's schedule list
                # couldn't be read, so empty lists then mean unknown, not none.
                "schedules_readable": telemetry.scheduled_cleanings is not None,
                "schedules": [
                    cast(
                        JsonObjectType,
                        {
                            "name": schedule.name,
                            "enabled": schedule.enabled,
                            "suggested": schedule.suggested,
                            "weekdays": list(schedule.weekdays),
                            "time": schedule.time,
                            "timezone": schedule.timezone or telemetry.timezone,
                            "cleaning_mode": schedule.cleaning_mode,
                            "rooms": [
                                room_names.get(room_id, "Unknown room")
                                for room_id in schedule.room_ids
                            ],
                            "rooms_in_order": schedule.ordered,
                        },
                    )
                    for schedule in telemetry.schedules[:MAX_SCHEDULE_RESULTS]
                ],
                "scheduled_plans": [
                    {
                        "name": names[schedule.plan_id],
                        "enabled": schedule.enabled,
                        "plan_enabled": bool(plan_setting(plan, "enabled")),
                        "weekdays": list(schedule.weekdays),
                        "time": "{:02}:{:02}".format(*divmod(schedule.minute, 60)),
                        "timezone": hass.config.time_zone,
                    }
                    for schedule in entry.runtime_data.plan_schedules.all
                    if (plan := plans.get(schedule.plan_id)) is not None
                ],
                "upcoming": [
                    cast(
                        JsonObjectType,
                        {"name": event.summary, "starts_at": event.start.isoformat()},
                    )
                    for event in upcoming[:MAX_SCHEDULE_RESULTS]
                ],
                "upcoming_truncated": len(upcoming) > MAX_SCHEDULE_RESULTS,
            }
        )


class MaticGetZonesTool(MaticTool):
    """Return the robot's zones on the current map and the rooms they cover."""

    name = "MaticGetZones"
    title = "Get zones"
    description = (
        "Returns the zones on the robot's current map and the "
        "rooms each one covers. kind is no_go (the robot never enters), stairs "
        "(the robot stays off), pass_through (the robot drives through without "
        "cleaning) or unknown. Reads "
        "up to 64 zones. When zones_readable is false, the robot's zones couldn't "
        "be read, so say they are unknown. Read-only: an administrator can "
        "add or remove no-go and pass-through zones in Matic Map, and the Matic "
        "app changes every kind."
    )
    annotations = READ_ONLY
    parameters = llm.Tool.parameters.extend(ROBOT_FIELD)

    @override
    async def async_run(
        self,
        hass: HomeAssistant,
        args: dict[str, Any],
        llm_context: llm.LLMContext,
    ) -> llm.ToolResult:
        entry = self.resolve_entry(hass, llm_context, args.get("robot"))
        session = entry.runtime_data.session
        floor_plan = session.floor.value
        all_zones = session.telemetry.value.zones
        zones = [
            zone
            for zone in all_zones
            if floor_plan is not None and zone.mission_id == floor_plan.mission_id
        ]
        return llm.ToolResult(
            data={
                "read_only": True,
                "robot": entry_name(entry),
                "map_available": floor_plan is not None,
                "zones_readable": (
                    entry.runtime_data.client.endpoint_health.get("zones") == "ok"
                ),
                "zones": [
                    cast(
                        JsonObjectType,
                        {
                            "kind": zone.kind,
                            "rooms": [
                                room.name
                                for room in floor_plan.rooms
                                if zone_overlaps_polygon(zone, room.boundary)
                            ],
                        },
                    )
                    for zone in zones[:MAX_ZONE_RESULTS]
                    if floor_plan is not None
                ],
                "zones_on_other_maps": (
                    len(all_zones) - len(zones) if floor_plan is not None else None
                ),
            }
        )


def _sampled_room_timing(
    hass: HomeAssistant, entry: MaticConfigEntry
) -> dict[str, Any] | None:
    """Read the registered active-time entity's shared sample, without a clock tick.

    The sample counts only while it names the current managed room.
    """
    session = entry.runtime_data.session
    if session.error.value is not None:
        return None
    current = entry.runtime_data.cleaning_plans.history.current_room(
        session.info.serial_number
    )
    if current is None:
        return None
    entity_id = er.async_get(hass).async_get_entity_id(
        "sensor",
        DOMAIN,
        f"{session.info.serial_number}_current_room_active_time",
    )
    state = hass.states.get(entity_id) if entity_id else None
    if state is None or state.state in {"unknown", "unavailable"}:
        return None
    sample = state.attributes
    if (
        sample.get("matic_entry_id") != entry.entry_id
        or sample.get("matic_metric") != "current_room_active_time"
        or any(sample.get(key) != value for key, value in current.items())
        or not isinstance(sample.get("room"), str)
        or not sample["room"]
    ):
        return None
    elapsed = sample.get("active_elapsed_seconds")
    expected = sample.get("expected_seconds")
    percent = sample.get("estimated_percent")
    samples = sample.get("baseline_samples")
    if any(
        not isinstance(value, int) or isinstance(value, bool) or value < 0
        for value in (elapsed, samples)
    ):
        return None
    if expected is not None and (
        not isinstance(expected, int) or isinstance(expected, bool) or expected <= 0
    ):
        return None
    if percent is not None and (
        not isinstance(percent, int)
        or isinstance(percent, bool)
        or not 0 <= percent <= 100
    ):
        return None
    return {
        key: sample.get(key)
        for key in (
            "run_id",
            "room_id",
            "room",
            "status",
            "active_elapsed_seconds",
            "expected_seconds",
            "estimated_percent",
            "baseline_samples",
        )
    }


def _robot_summary(hass: HomeAssistant, entry: MaticConfigEntry) -> JsonObjectType:
    """Build one bounded robot and plan-run snapshot."""
    runtime = entry.runtime_data
    session = runtime.session
    live = session.state.value
    operational = live.operational
    serial_number = session.info.serial_number
    manager = runtime.cleaning_plans
    snapshot = manager.history.snapshot(serial_number)
    robot_summary: dict[str, object] = {
        "activity": operational.activity.value,
        "battery_percentage": operational.battery_percentage,
        "current_room": operational.current_area,
        "previous_room": operational.previous_area,
        "error_codes": list(operational.error_codes),
        "bag_full": operational.bag_full,
        "bag_missing": operational.bag_missing,
        "native_session_active": live.session_active,
        "software_version": (
            session.telemetry.value.software_version or operational.software_version
        ),
        # The session keeps this bounded, read-only observation state even
        # while public bag entities remain withheld pending real-world
        # validation.
        "bag_observation": session.health.bag_observation(operational),
    }
    return cast(
        JsonObjectType,
        {
            "name": entry_name(entry),
            "entry_id": entry.entry_id,
            "robot_reachable": session.error.value is None,
            "robot": robot_summary,
            "managed_runner": {
                "lock_held": manager.control.lock(serial_number).locked(),
                "stop_settle_pending": manager.control.stop_pending(serial_number),
                "active_plan": snapshot.get("active_plan"),
                "last_run": snapshot.get("last_run"),
                "current_room_timing": _sampled_room_timing(hass, entry),
            },
            "saved_plans": list(manager.catalog.plan_names(serial_number).values()),
            "native_reconciliation": manager.ledger.pending_native_reconciliation(
                serial_number
            ),
        },
    )
