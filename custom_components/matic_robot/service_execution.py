"""Discoverable Home Assistant actions for Matic robots."""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Coroutine, Mapping, Sequence
from contextlib import ExitStack
from functools import partial
from typing import TYPE_CHECKING, Any

from homeassistant.components.vacuum.const import DOMAIN as VACUUM_DOMAIN
from homeassistant.const import (
    ATTR_ENTITY_ID,
)
from homeassistant.core import (
    HomeAssistant,
    ServiceCall,
    SupportsResponse,
)
from homeassistant.exceptions import HomeAssistantError

from . import service_context as context
from .client import FloorPlan
from .const import (
    DOMAIN,
)
from .managed_dispatch import ScheduleContext, async_managed_user_command
from .managed_executor import async_execute_rooms
from .managed_run import (
    RobotConnectionLostError,
    coverage_guard_cause,
    validation_error,
)
from .plan_model import (
    CleaningRoom,
    PlanRoomMissingError,
    PlanRoomsHeldError,
    plan_floor_token,
    plan_setting,
)
from .plans import CleaningPlanManager
from .robot_port import RobotPort
from .room_coherence import current_floor_plan as _current_floor_plan
from .run_floor import RunFloor
from .run_stop_policy import ManagedStopPolicy
from .scheduled_start import (
    ScheduledStartDeferred,
    ScheduledStartEnded,
    ScheduledStartUnconfirmed,
    deferred_guard_reason,
)
from .service_context import ServiceRuntime, register_robot_action
from .service_names import (
    SERVICE_CLEAN_ROOM_SEQUENCE,
    SERVICE_PREVIEW_PLAN,
    SERVICE_PREVIEW_ROOM_SEQUENCE,
    SERVICE_RUN_SELECTED_PLAN,
    SERVICE_STOP_INTELLIGENT_CLEANING,
)
from .service_option_sequence import (
    option_sequence_request,
    resolve_option_sequence,
    sequence_preview_entries,
    sequence_preview_rooms,
)
from .service_plans import (
    only_daily_limit_holds,
    plan_occupancy_holds,
    plan_request_error,
    preview_has_area,
    saved_plan_execution,
    saved_plan_preview,
    unknown_plan_error,
)
from .service_schemas import (
    CLEAN_ROOM_SEQUENCE_SCHEMA,
    PLAN_TARGET_SCHEMA,
    PREVIEW_ROOM_SEQUENCE_SCHEMA,
    RUN_SELECTED_PLAN_SCHEMA,
    SAVED_PLAN_SERVICE_SCHEMA,
)
from .stop_return import StopAdmission, admit_stop, track_stop_transmission

if TYPE_CHECKING:
    from . import MaticConfigEntry

# The targeted vacuum, its entry, its serial number and its room names by ID.
type _Target = tuple[str, MaticConfigEntry, str, dict[str, str]]


def register_execution_services(runtime: ServiceRuntime) -> None:
    """Register this action domain against the shared integration runtime."""
    hass = runtime.hass
    manager = runtime.manager
    register_robot_action(
        hass,
        SERVICE_CLEAN_ROOM_SEQUENCE,
        partial(_async_clean_room_sequence, hass, manager),
        CLEAN_ROOM_SEQUENCE_SCHEMA,
        supports_response=SupportsResponse.OPTIONAL,
    )
    register_robot_action(
        hass,
        SERVICE_PREVIEW_ROOM_SEQUENCE,
        partial(_async_preview_room_sequence, hass, manager),
        PREVIEW_ROOM_SEQUENCE_SCHEMA,
        supports_response=SupportsResponse.ONLY,
        admin_only=True,
    )
    register_robot_action(
        hass,
        SERVICE_RUN_SELECTED_PLAN,
        partial(_async_run_selected_plan, hass, manager),
        RUN_SELECTED_PLAN_SCHEMA,
        supports_response=SupportsResponse.OPTIONAL,
    )
    register_robot_action(
        hass,
        SERVICE_PREVIEW_PLAN,
        partial(_async_preview_plan, hass, manager),
        SAVED_PLAN_SERVICE_SCHEMA,
        supports_response=SupportsResponse.ONLY,
    )
    register_robot_action(
        hass,
        SERVICE_STOP_INTELLIGENT_CLEANING,
        partial(_async_stop_intelligent_cleaning, hass, manager),
        PLAN_TARGET_SCHEMA,
        supports_response=SupportsResponse.OPTIONAL,
    )


async def _async_run_selected_plan(
    hass: HomeAssistant,
    manager: CleaningPlanManager,
    call: ServiceCall,
    entity_ids: list[str],
) -> dict[str, Any]:
    """Run a saved plan in its saved cleaning order, or the one asked for."""
    run_behavior = call.data.get("run_behavior")
    preview_token = call.data.get("preview_token")
    target = context.saved_plan_context(hass, entity_ids, require_current_floor=True)
    entity_id, entry, serial_number, room_map = target
    execution_floor_plan = _current_floor_plan(entry)
    execution_floor_token = plan_floor_token(execution_floor_plan)
    # Occupancy is read once at admission. A sensor that changes while the
    # run waits for the robot does not invalidate the run.
    preview_plan = partial(
        saved_plan_preview,
        manager,
        serial_number,
        entry,
        plan_reference=call.data.get("plan"),
        intelligent=None if run_behavior is None else run_behavior == "intelligent",
        held_rooms=plan_occupancy_holds(
            hass, manager, serial_number, entity_id, call.data.get("plan"), room_map
        ),
    )
    try:
        _preview_floor, preview, initial_preview_token = preview_plan(room_map)
        if preview_token is not None and preview_token != initial_preview_token:
            raise validation_error(
                "The saved-plan preview is stale; refresh it before starting",
                "plan_preview_changed",
            )
        if only_daily_limit_holds(preview):
            raise validation_error(
                "Every selected room has reached its daily cleaning limit",
                "daily_room_limit_reached",
            )
        plan, rooms, cadence_by_room = saved_plan_execution(
            manager, serial_number, execution_floor_plan, preview
        )
    except PlanRoomsHeldError as err:
        if isinstance(call.context, ScheduleContext):
            raise ScheduledStartDeferred("rooms_occupied") from err
        raise plan_request_error(err) from err
    except KeyError as err:
        raise unknown_plan_error(err) from err
    except ValueError as err:
        raise plan_request_error(err) from err

    run = partial(
        _async_execute,
        hass,
        manager,
        _execution_call(hass, call, plan, preview["rooms"]),
        target,
        rooms,
        execution_floor_token,
        cadence_by_room=cadence_by_room,
        validate_prepared_run=partial(
            _require_unchanged_plan, entry, preview_plan, initial_preview_token
        ),
        # The run order of rooms and custom areas, when there is an area.
        entries=preview["entries"] if preview_has_area(preview) else None,
        held_rooms=preview.get("held_rooms", ()),
        missing_rooms=preview.get("missing_rooms", ()),
    )
    if plan_setting(plan, "before_after_photos"):
        run = partial(
            entry.runtime_data.before_after_photos.async_run,
            entity_id,
            [room.room_id for room in rooms],
            call.context,
            run,
        )
    return await _async_start(hass, manager, call, run)


def _require_unchanged_plan(
    entry: MaticConfigEntry,
    preview_plan: Callable[[Mapping[str, str]], tuple[FloorPlan, dict[str, Any], str]],
    preview_token: str,
) -> None:
    """Revalidate authoritative saved-plan inputs after executor waits."""
    try:
        current_floor = _current_floor_plan(entry)
        current_room_map = {room.id: room.name for room in current_floor.rooms}
        _current_floor, _current_preview, current_token = preview_plan(current_room_map)
    except PlanRoomMissingError as err:
        raise plan_request_error(err) from err
    except (KeyError, TypeError, ValueError) as err:
        raise validation_error(
            "The saved plan can no longer run", "invalid_plan"
        ) from err
    if current_token != preview_token:
        raise validation_error(
            "The saved-plan resolution changed before starting",
            "plan_preview_changed",
        )


def _execution_call(
    hass: HomeAssistant,
    call: ServiceCall,
    plan: Mapping[str, Any],
    selected: Sequence[Mapping[str, Any]] = (),
) -> ServiceCall:
    """Carry the same run settings and caller context into either kind of clean."""
    data = {
        "plan_id": plan["id"],
        "start_timeout": int(plan_setting(plan, "start_timeout")),
        "completion_timeout": int(plan_setting(plan, "completion_timeout")),
        "return_to_base": bool(plan_setting(plan, "return_to_base")),
    }
    quiet = [
        room["room_id"]
        for room in selected
        if isinstance(room, Mapping) and room.get("tiptoe") is True
    ]
    if quiet:
        data["tiptoe_rooms"] = quiet
    return ServiceCall(hass, DOMAIN, call.service, data, context=call.context)


async def _async_execute(
    hass: HomeAssistant,
    manager: CleaningPlanManager,
    execution_call: ServiceCall,
    target: _Target,
    rooms: list[CleaningRoom],
    floor_token: str,
    on_started: Callable[[str], None],
    *,
    cadence_by_room: Mapping[str, Mapping[str, Any]],
    validate_prepared_run: Callable[[], None],
    entries: Sequence[Mapping[str, Any]] | None = None,
    stop_policy: ManagedStopPolicy | None = None,
    held_rooms: Sequence[Mapping[str, str]] = (),
    missing_rooms: Sequence[Mapping[str, str | None]] = (),
    run_id: str | None = None,
) -> str:
    """Hand one resolved run to the executor, bound to its robot and map."""
    entity_id, entry, serial_number, room_map = target
    entry.runtime_data.before_after_photos.require_no_start_held()
    return await async_execute_rooms(
        hass,
        execution_call,
        manager,
        entity_id,
        serial_number,
        rooms,
        robot=RobotPort.for_entry(hass, entry, entity_id),
        managed_user_command=partial(
            async_managed_user_command,
            hass,
            entry,
            manager,
            serial_number,
            entity_id,
            execution_call.context,
        ),
        mapped_room_names=tuple(room_map.values()),
        floor_is_current=RunFloor(entry, floor_token, rooms),
        floor_token=floor_token,
        on_started=on_started,
        cadence_by_room=cadence_by_room,
        validate_prepared_run=validate_prepared_run,
        entries=entries,
        stop_policy=stop_policy,
        held_rooms=held_rooms,
        missing_rooms=missing_rooms,
        run_id=run_id,
    )


async def _async_start(
    hass: HomeAssistant,
    manager: CleaningPlanManager,
    call: ServiceCall,
    run: Callable[[Callable[[str], None]], Coroutine[Any, Any, str]],
) -> dict[str, Any]:
    """Start the run in the background; with ``wait``, return when it ends."""
    if isinstance(call.context, ScheduleContext):
        return await _async_scheduled_start(hass, manager, call, run)
    run_id = await manager.control.async_start_run(
        hass,
        run,
        f"{DOMAIN} {call.service}",
        wait=bool(call.data.get("wait", False)),
    )
    return {"run_id": run_id}


async def _async_scheduled_start(
    hass: HomeAssistant,
    manager: CleaningPlanManager,
    call: ServiceCall,
    run: Callable[[Callable[[str], None]], Coroutine[Any, Any, str]],
) -> dict[str, Any]:
    """Preserve the distinction between a refusal and an uncertain send."""
    context = call.context
    assert isinstance(context, ScheduleContext)

    async def observed(on_started: Callable[[str], None]) -> str:
        def started(run_id: str) -> None:
            context.started = True
            on_started(run_id)

        return await run(started)

    try:
        run_id = await manager.control.async_start_run(
            hass, observed, f"{DOMAIN} {call.service}", wait=False
        )
    except asyncio.CancelledError as err:
        task = asyncio.current_task()
        if task is None or task.cancelling():
            raise
        if context.attempted or context.sent:
            raise ScheduledStartUnconfirmed from err
        raise ScheduledStartEnded from err
    except HomeAssistantError as err:
        if not context.attempted and not context.sent:
            if getattr(err, "translation_key", None) == "plan_already_running":
                raise ScheduledStartDeferred("robot_busy") from err
            if getattr(err, "translation_key", None) == "robot_unavailable":
                raise ScheduledStartDeferred("robot_unavailable") from err
        lost = err if isinstance(err, RobotConnectionLostError) else err.__cause__
        if (
            isinstance(lost, RobotConnectionLostError)
            and not lost.sent
            and not context.attempted
            and not context.sent
        ):
            raise ScheduledStartDeferred("robot_unavailable") from err
        guard = coverage_guard_cause(err)
        if not context.attempted and not context.sent and guard is not None:
            raise ScheduledStartDeferred(deferred_guard_reason(guard)) from err
        if context.attempted or context.sent:
            raise ScheduledStartUnconfirmed from err
        raise ScheduledStartEnded from err
    if not context.started:
        if context.attempted or context.sent:
            raise ScheduledStartUnconfirmed
        raise ScheduledStartEnded
    return {"run_id": run_id}


async def _async_clean_room_sequence(
    hass: HomeAssistant,
    manager: CleaningPlanManager,
    call: ServiceCall,
    entity_ids: list[str],
) -> dict[str, Any]:
    """Run legacy room lists and option-bearing entries through the same executor."""
    target = context.saved_plan_context(hass, entity_ids, require_current_floor=True)
    _, entry, serial_number, room_map = target
    request = option_sequence_request(call.data, entry, room_map)
    floor_plan = _current_floor_plan(entry)
    floor_token = plan_floor_token(floor_plan)
    user_id = call.context.user_id
    with ExitStack() as resources:
        plan_id = manager.catalog.reserve_manual_room_sequence_plan_id(serial_number)
        resources.callback(
            manager.catalog.release_manual_room_sequence_plan_id, serial_number, plan_id
        )
        resources.callback(
            manager.catalog.transient_definitions.release, serial_number, plan_id
        )
        resolved = resolve_option_sequence(
            manager,
            serial_number,
            entry,
            floor_plan,
            room_map,
            request,
            plan_id=plan_id,
            user_id=user_id,
        )
        preview = resolved["preview"]
        token = call.data.get("preview_token")
        if ("entries" in call.data or token is not None) and token != preview[
            "preview_token"
        ]:
            raise validation_error(
                "The one-time clean preview is stale; review it again before starting",
                "room_sequence_preview_changed",
            )
        if only_daily_limit_holds(preview):
            raise validation_error(
                "Every selected room has reached its daily cleaning limit",
                "daily_room_limit_reached",
            )
        # Resolution checked each review on this event-loop turn. From admission
        # onward, a refusal or cancellation also retires those one-use reviews.
        for ref in resolved["refs"]:
            resources.callback(manager.transient_area_reviews.pop, ref, None)
            manager.transient_area_reviews[ref]["consumed"] = True
        manager.control.require_command_admission(serial_number)
        plan, rooms, cadence_by_room = saved_plan_execution(
            manager, serial_number, floor_plan, preview
        )
        execution_call = _execution_call(hass, call, plan)

        async def run(on_started: Callable[[str], None]) -> str:
            # A non-waiting service returns once the robot starts. The execution
            # task keeps the temporary plan until its final leg settles.
            with resources.pop_all():
                return await _async_execute(
                    hass,
                    manager,
                    execution_call,
                    target,
                    rooms,
                    floor_token,
                    on_started,
                    cadence_by_room=cadence_by_room,
                    validate_prepared_run=partial(
                        _require_unchanged_option_sequence,
                        manager,
                        serial_number,
                        entry,
                        request,
                        plan_id,
                        user_id,
                        preview["preview_token"],
                    ),
                    entries=preview.get("entries"),
                    stop_policy=ManagedStopPolicy.from_plan(plan),
                )

        return await _async_start(hass, manager, call, run)


def _require_unchanged_option_sequence(
    manager: CleaningPlanManager,
    serial_number: str,
    entry: MaticConfigEntry,
    data: Mapping[str, Any],
    plan_id: str,
    user_id: str | None,
    preview_token: str,
) -> None:
    """Refuse dispatch if the reviewed entries or their map changed."""
    current_floor = _current_floor_plan(entry)
    current_room_map = {room.id: room.name for room in current_floor.rooms}
    current = resolve_option_sequence(
        manager,
        serial_number,
        entry,
        current_floor,
        current_room_map,
        data,
        plan_id=plan_id,
        user_id=user_id,
        allow_consumed_refs=True,
    )
    if current["preview"]["preview_token"] != preview_token:
        raise validation_error(
            "The one-time clean resolution changed before starting",
            "room_sequence_preview_changed",
        )


async def _async_preview_room_sequence(
    hass: HomeAssistant,
    manager: CleaningPlanManager,
    call: ServiceCall,
    entity_ids: list[str],
) -> dict[str, Any]:
    """Return the current authoritative resolution of a room sequence."""
    _entity_id, entry, serial_number, room_map = context.saved_plan_context(
        hass, entity_ids, require_current_floor=True
    )
    request = option_sequence_request(call.data, entry, room_map)
    preview_plan_id = manager.catalog.reserve_manual_room_sequence_plan_id(
        serial_number
    )
    try:
        resolved_options = resolve_option_sequence(
            manager,
            serial_number,
            entry,
            _current_floor_plan(entry),
            room_map,
            request,
            plan_id=preview_plan_id,
            user_id=call.context.user_id,
        )
        preview = resolved_options["preview"]
        return {
            "entry_id": preview["entry_id"],
            "floor_token": preview["floor_token"],
            "preview_token": preview["preview_token"],
            "rooms": sequence_preview_rooms(preview),
            "entries": sequence_preview_entries(preview),
            "mission_boundaries": preview.get("mission_boundaries", []),
            "blocker": preview.get("blocker"),
            "daily_limit_held_rooms": preview.get("daily_limit_held_rooms", []),
        }
    finally:
        manager.catalog.transient_definitions.release(serial_number, preview_plan_id)
        manager.catalog.release_manual_room_sequence_plan_id(
            serial_number, preview_plan_id
        )


async def _async_preview_plan(
    hass: HomeAssistant,
    manager: CleaningPlanManager,
    call: ServiceCall,
    entity_ids: list[str],
) -> dict[str, Any]:
    """Validate and return the exact next saved-plan execution."""
    entity_id, entry, serial_number, room_map = context.saved_plan_context(
        hass, entity_ids, require_current_floor=True
    )
    try:
        _floor_plan, preview, preview_token = saved_plan_preview(
            manager,
            serial_number,
            entry,
            room_map,
            call.data.get("plan"),
            held_rooms=plan_occupancy_holds(
                hass,
                manager,
                serial_number,
                entity_id,
                call.data.get("plan"),
                room_map,
            ),
        )
    except KeyError as err:
        raise unknown_plan_error(err) from err
    except ValueError as err:
        raise plan_request_error(err) from err
    result = {"entity_id": entity_id, **preview, "preview_token": preview_token}
    if only_daily_limit_holds(preview):
        result["blocker"] = "daily_limit_reached"
    return result


async def _async_stop_intelligent_cleaning(
    hass: HomeAssistant,
    manager: CleaningPlanManager,
    call: ServiceCall,
    entity_ids: list[str],
) -> dict[str, str]:
    """Apply the active plan's stop policy and report the dispatch decision."""
    entity_id, entry, serial_number, _room_map = context.saved_plan_context(
        hass, entity_ids, require_rooms=False
    )
    if (
        entry.runtime_data.before_after_photos.holding_start
        and "expected_run_id" not in call.data
    ):
        # The clean has no run to stop yet. Ending its photo trip cancels it.
        await hass.services.async_call(
            VACUUM_DOMAIN,
            "return_to_base",
            {ATTR_ENTITY_ID: entity_id},
            blocking=True,
            context=call.context,
        )
        return {"stop_result": "sent"}
    reserved = await _async_reserve_stop(manager, serial_number, call.data)
    if isinstance(reserved, str):
        return {"stop_result": reserved}
    admitted, run_id = reserved
    expected_generation = admitted.generation
    expected_stop_generation = admitted.stop_generation
    if (
        manager.control.motion_generation(serial_number) == expected_generation
        and manager.control.stop_request_generation(serial_number)
        == expected_stop_generation
    ):
        entry.runtime_data.session.heartbeat.async_discard_current_room()
    try:
        with (
            track_stop_transmission() as transmission,
            manager.control.managed_stop_dispatch(
                serial_number,
                expected_generation=expected_generation,
                expected_stop_generation=expected_stop_generation,
                run_id=run_id,
            ),
        ):
            await hass.services.async_call(
                VACUUM_DOMAIN,
                "return_to_base",
                {ATTR_ENTITY_ID: entity_id},
                blocking=True,
                context=call.context,
            )
    finally:
        manager.control.release_stop_dispatch(
            serial_number,
            expected_generation=expected_generation,
            expected_stop_generation=expected_stop_generation,
        )
    await admitted.async_saved()
    return {"stop_result": "sent" if transmission.sent else "not_sent"}


async def _async_reserve_stop(
    manager: CleaningPlanManager, serial_number: str, data: Mapping[str, Any]
) -> tuple[StopAdmission, str | None] | str:
    """Admit the stop and reserve its dispatch.

    Returns the admission and the run ID to stop, or the outcome when there
    is nothing to dispatch.
    """
    async with admit_stop(
        manager,
        serial_number,
        stop_now=bool(data.get("stop_now")),
        include_unmanaged=bool(data.get("include_unmanaged")),
        require=partial(_require_expected_run, manager, serial_number, data),
    ) as admitted:
        if admitted is None:
            return "not_sent"
        pending_run_id = manager.control.pending_stop_run_id(serial_number)
        will_dispatch = admitted.behavior != "after_room" and (
            admitted.behavior != "not_running"
            or bool(data.get("include_unmanaged"))
            or pending_run_id is not None
        )
        if not will_dispatch:
            return "after_room" if admitted.behavior == "after_room" else "not_sent"
        manager.control.reserve_stop_dispatch(
            serial_number,
            expected_generation=admitted.generation,
            expected_stop_generation=admitted.stop_generation,
        )
        return admitted, admitted.run_id or pending_run_id


def _require_expected_run(
    manager: CleaningPlanManager,
    serial_number: str,
    data: Mapping[str, Any],
    run_id: str | None,
) -> None:
    """Refuse a Stop aimed at a run that is no longer the active one."""
    if "expected_run_id" in data and (
        data["expected_run_id"] != run_id
        or manager.control.cancellation_reason(serial_number) == "motion_replaced"
    ):
        raise validation_error(
            "The managed cleaning run has changed; Stop was not sent",
            "managed_run_changed",
        )
    if data.get("stop_now"):
        _require_pending_smart_stop(manager, serial_number, data, run_id)


def _require_pending_smart_stop(
    manager: CleaningPlanManager,
    serial_number: str,
    data: Mapping[str, Any],
    run_id: str | None,
) -> None:
    """Refuse Stop now unless this run is finishing a room or area to stop."""
    if (
        not run_id
        or data.get("expected_run_id") != run_id
        or manager.control.smart_stop_phase(serial_number)
        not in {"finishing_room", "finishing_area"}
    ):
        raise validation_error(
            "The Smart Stop request is no longer active; no new stop was sent",
            "smart_stop_not_pending",
        )
