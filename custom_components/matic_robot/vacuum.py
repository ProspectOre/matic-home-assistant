"""Vacuum controls for Matic Hermes."""

from __future__ import annotations

import logging
from collections.abc import Iterable
from typing import Any

from homeassistant.components.vacuum import (
    Segment,
    StateVacuumEntity,
)
from homeassistant.components.vacuum.const import VacuumActivity, VacuumEntityFeature
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from . import MaticConfigEntry
from .client import MaticError, QueueAction, RobotActivity, UserCommand, mapping_stage
from .const import DOMAIN
from .entity import MaticEntity
from .managed_run import validation_error
from .robot_controls import QUEUE_COMMANDS, RobotControls, queue_options
from .run_history import ended_sessions
from .service_names import SERVICE_CLEAN_ROOM_SEQUENCE
from .stop_return import (
    DOCKABLE_STATES,
    admit_stop,
    async_send_stop,
    async_settled_state,
    dock_held,
    mark_stop_transmitted,
    schedule_dock_after_stop,
)
from .stores import Store
from .vacuum_catalog import FloorSegmentCatalog

_LOGGER = logging.getLogger(__name__)

PARALLEL_UPDATES = 1

SUPPORTED_FEATURES = (
    VacuumEntityFeature.STATE
    | VacuumEntityFeature.START
    | VacuumEntityFeature.PAUSE
    | VacuumEntityFeature.STOP
    | VacuumEntityFeature.RETURN_HOME
    | VacuumEntityFeature.CLEAN_AREA
    | VacuumEntityFeature.MAP
    | VacuumEntityFeature.SEND_COMMAND
)

ACTIVITY_MAP = {
    RobotActivity.ERROR: VacuumActivity.ERROR,
    RobotActivity.PAUSED: VacuumActivity.PAUSED,
    RobotActivity.CLEANING: VacuumActivity.CLEANING,
    # Home Assistant has no state for a refill: the clean is on hold until the
    # robot has water, and ``water_refill`` says which part of the trip it is.
    # A robot sent to the sink without a clean waits there idle.
    RobotActivity.HEADING_TO_SINK: VacuumActivity.PAUSED,
    RobotActivity.WAITING_FOR_REFILL: VacuumActivity.PAUSED,
    RobotActivity.RETURNING: VacuumActivity.RETURNING,
    RobotActivity.CHARGING: VacuumActivity.DOCKED,
    RobotActivity.DOCKED: VacuumActivity.DOCKED,
    RobotActivity.READY: VacuumActivity.IDLE,
}

_EMOTES = {
    "nod": UserCommand.EMOTE_NOD,
    "shake": UserCommand.EMOTE_SHAKE,
    "pirouette": UserCommand.EMOTE_PIROUETTE,
    "snap": UserCommand.EMOTE_SNAP,
}

# Commands 0.5.4 accepted without warning: they work until 0.7, and each
# logs once per robot which action replaces it.
_DEPRECATED_COMMANDS = {
    "start": "matic_robot.clean",
    "clean_all": "matic_robot.clean",
    "clean_rooms": "matic_robot.clean with rooms",
    "clean_segments": "matic_robot.clean with rooms",
    "pause": "vacuum.pause",
    "stop": "vacuum.stop",
    "dock": "vacuum.return_to_base",
    "return_home": "vacuum.return_to_base",
}
_deprecation_logged: set[tuple[str, str]] = set()


async def async_setup_entry(
    hass: HomeAssistant,
    entry: MaticConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up the Matic vacuum entity."""
    async_add_entities([MaticVacuum(entry)])


class MaticVacuum(MaticEntity, StateVacuumEntity):
    """Authenticated local Matic vacuum controls."""

    _attr_supported_features = SUPPORTED_FEATURES
    _unrecorded_attributes = frozenset(
        {
            "matic_entry_id",
            "rooms",
            "previous_area",
        }
    )

    def __init__(self, entry: MaticConfigEntry) -> None:
        super().__init__(entry)
        self._attr_unique_id = f"{self.session.info.serial_number}_vacuum"
        self._plans = entry.runtime_data.cleaning_plans

    @property
    def _segment_catalog(self) -> FloorSegmentCatalog:
        return self._config_entry.runtime_data.room_catalog

    async def async_added_to_hass(self) -> None:
        """Auto-link unconfigured robot rooms to matching Home Assistant Areas."""
        await super().async_added_to_hass()
        self._sync_segments()

    async def async_will_remove_from_hass(self) -> None:
        """Take back the room mapping Repair.

        Core clears that Repair only from the entity that raised it. The next
        load raises it again if a mapped room is still gone.
        """
        if self.registry_entry is not None:
            self._segment_catalog.withdraw_report(self.hass, self.registry_entry.id)
        await super().async_will_remove_from_hass()

    def _stores(self) -> Iterable[Store[Any]]:
        return (
            self.session.state,
            self.session.floor,
            self.session.visit.destination,
            self.session.heartbeat.ground,
            self._config_entry.runtime_data.photo_tours.active,
        )

    @callback
    def _handle_store_update(self) -> None:
        self._sync_segments()
        super()._handle_store_update()

    def _sync_segments(self) -> None:
        """Detect room changes and retry safe exact-name auto-mapping."""
        floor_plan = self.session.floor.value
        self._segment_catalog.reconcile(
            self.hass, self.entity_id, floor_plan, self.async_create_segments_issue
        )
        self._segment_catalog.auto_map(self.hass, self.entity_id, floor_plan)

    @property
    def activity(self) -> VacuumActivity:
        """Return the verified high-level robot activity."""
        state = self.session.state.value.operational
        if state.activity is RobotActivity.WAITING_FOR_REFILL and not state.cleaning:
            return VacuumActivity.IDLE
        return ACTIVITY_MAP[state.activity]

    @property
    def capability_attributes(self) -> dict[str, Any]:
        """Name the entry here: Home Assistant drops other attributes offline."""
        return {"matic_entry_id": self._config_entry.entry_id}

    @property
    def extra_state_attributes(self) -> dict[str, object]:
        """Expose compact verified status for automations and templates."""
        state = self.session.state.value.operational
        floor_plan = self.session.floor.value
        visit = self.session.visit
        photo_trip = self._config_entry.runtime_data.photo_tours.running
        return {
            "recharge_and_resume": state.recharge_and_resume,
            "water_refill": state.activity.value if state.refill_trip else None,
            "going_to": "photo" if photo_trip else visit.going_to,
            "returning_from": None if photo_trip else visit.returning_from,
            "previous_area": state.previous_area,
            "mapping": mapping_stage(state, self.session.heartbeat.ground.value),
            "rooms": (
                {room.id: room.name for room in floor_plan.rooms}
                if floor_plan is not None
                else {}
            ),
        }

    @property
    def _commands(self) -> RobotControls:
        """The commands and checks this vacuum shares with plan runs and actions."""
        return RobotControls(self.hass, self._config_entry, self.entity_id)

    async def async_start(self, **kwargs: object) -> None:
        """Resume a paused task or start a full-floor clean."""
        self._config_entry.runtime_data.photo_tours.stop()
        operational = self.session.state.value.operational
        start = self._plans.control.actor(
            self.session.info.serial_number
        ).start_confirmation
        if operational.paused or (start is not None and start.paused):
            await self._commands.async_send_user_command(UserCommand.RESUME)
            return
        if operational.refill_trip:
            # The robot carries on by itself once refilled. Start would
            # replace the clean it is holding with a whole-floor one.
            raise validation_error(
                "The robot is getting a water refill and carries on afterwards",
                "water_refill_in_progress",
            )
        if operational.held_by_lid:
            raise validation_error(
                "The robot's lid is open and it carries on once that is closed",
                "lid_open_during_clean",
            )
        await self._commands.async_clean_rooms(list(self._commands.floor_plan().rooms))

    async def async_pause(self, **kwargs: object) -> None:
        """Pause the current task."""
        self._config_entry.runtime_data.photo_tours.stop()
        await self._commands.async_send_user_command(UserCommand.PAUSE)

    async def async_stop(self, **kwargs: object) -> None:
        """Stop now or finish the active room according to the plan policy."""
        self._config_entry.runtime_data.photo_tours.stop()
        serial_number = self.session.info.serial_number
        control = self._plans.control
        async with admit_stop(self._plans, serial_number) as admitted:
            if admitted is None or admitted.behavior == "after_room":
                return
            with control.managed_stop_dispatch(serial_number):
                removed = control.replace_managed_motion(serial_number)
                generation = control.motion_generation(serial_number)
            try:
                self._commands.require_motion_generation(serial_number, generation)
                self._commands.require_stop_request_generation(
                    serial_number, admitted.stop_generation
                )
                self.session.heartbeat.async_discard_current_room()
                await async_send_stop(
                    self._config_entry,
                    self._plans,
                    serial_number,
                    admitted.run_id,
                    on_transmitted=lambda: schedule_dock_after_stop(
                        self.hass,
                        self._config_entry,
                        self._plans,
                        serial_number,
                        self.entity_id,
                        run_id=admitted.run_id,
                    ),
                )
            finally:
                await control.async_persist_reconciliation_removal(
                    serial_number, removed
                )
        await admitted.async_saved()

    async def async_return_to_base(self, **kwargs: object) -> None:
        """Send the robot to its dock and end any task driving it."""
        self._config_entry.runtime_data.photo_tours.stop()
        serial_number = self.session.info.serial_number
        dispatch_run_id = self._plans.control.managed_stop_dispatch_run_id(
            serial_number
        )
        run_id = dispatch_run_id or self._plans.ledger.active_run_id(serial_number)
        operational = self.session.state.value.operational
        start = self._plans.control.actor(serial_number).start_confirmation
        # Display activity gives charging precedence; native task flags still
        # require STOP so DOCK cannot resume retained cleaning or paused work.
        working = (
            dispatch_run_id is not None
            or (start is not None and start.transmitted)
            or self._plans.control.has_managed_task(serial_number)
            or operational.cleaning
            or operational.paused
            or operational.returning
            or (operational.low_charge and operational.is_charging)
        )
        # An error where the robot stands: only the robot knows whether a clean
        # is left that Dock would resume.
        in_doubt = (
            not working
            and not operational.is_charging
            and bool(operational.blocking_error_codes)
        )
        stopping = self._plans.control.stop_pending(serial_number)
        stop_before_dock = working or stopping or in_doubt
        expected_generations = self._plans.control.managed_stop_dispatch_generations(
            serial_number
        )
        if expected_generations is None:
            self._plans.control.require_command_admission(serial_number)
            self._plans.control.interrupt_confirmations(serial_number)
        expected_generation = (
            expected_generations[0]
            if expected_generations is not None
            else self._plans.control.motion_generation(serial_number)
        )
        stop_request_generation = (
            expected_generations[1]
            if expected_generations is not None
            else self._plans.control.stop_request_generation(serial_number)
        )
        held: ServiceValidationError | None = None
        deferred: list[bool] = []
        try:
            async with self._plans.control.external_motion(
                serial_number,
                expected_generation=expected_generation,
                expected_stop_generation=stop_request_generation,
                defer_persistence=deferred.append if stop_before_dock else None,
            ) as generation:
                if generation is None:
                    if expected_generations is None:
                        self._commands.require_stop_request_generation(
                            serial_number, stop_request_generation
                        )
                        self._commands.require_motion_generation(
                            serial_number, expected_generation
                        )
                    return
                self._commands.require_motion_generation(serial_number, generation)
                self._commands.require_stop_request_generation(
                    serial_number, stop_request_generation
                )
                if in_doubt and expected_generations is None:
                    settled = await async_settled_state(self.session.client)
                    held = dock_held(operational, settled)
                    stop_before_dock = stopping or settled not in DOCKABLE_STATES
                if stop_before_dock:
                    # STOP is the OEM final-return command, and DOCK sent while the
                    # task still runs is reinterpreted as recharge-and-resume, so
                    # STOP owns the end of the task.  A watcher then docks the robot
                    # as soon as that task actually settles instead of waiting out
                    # firmware's ten-minute countdown.
                    self.session.heartbeat.async_discard_current_room()
                    await async_send_stop(
                        self._config_entry,
                        self._plans,
                        serial_number,
                        run_id,
                        on_transmitted=lambda: schedule_dock_after_stop(
                            self.hass,
                            self._config_entry,
                            self._plans,
                            serial_number,
                            self.entity_id,
                            run_id=run_id,
                        ),
                    )
                else:
                    await self.session.client.async_send_user_command(
                        UserCommand.DOCK, on_transmitted=mark_stop_transmitted
                    )
                    self.session.visit.end()
                    await self.session.heartbeat.async_request_refresh()
        finally:
            if deferred:
                await self._plans.control.async_persist_reconciliation_removal(
                    serial_number, deferred[0]
                )
        if held is not None:
            raise held

    async def async_redo_last_clean(
        self, *, expected_session_id: str | None = None, recent: bool = False
    ) -> None:
        """Replay a reviewed session, or the latest clean for existing scripts."""
        serial_number = self.session.info.serial_number
        if self._plans.cadence.has_any_daily_limit(serial_number):
            raise validation_error(
                "Use a managed room sequence to respect room daily limits",
                "daily_room_limit_requires_managed",
            )
        commands = self._commands
        fence = await commands.async_admit_motion()
        if commands.holds_task():
            raise validation_error(
                "The robot is busy; clean again starts only from the dock or idle",
                "redo_robot_busy",
            )
        try:
            records = await self.session.client.async_get_cleaning_session_records()
        except MaticError as err:
            raise HomeAssistantError(
                "The robot's cleaning history could not be read",
                translation_domain=DOMAIN,
                translation_key="robot_command_failed",
            ) from err
        last, cleans, partial = self._plans.history.repeat_cleans(
            serial_number, records
        )
        chosen = last
        if recent or expected_session_id is not None:
            chosen = next(
                (
                    clean
                    for clean in (cleans if recent else [last])
                    if clean is not None and clean.target["id"] == expected_session_id
                ),
                None,
            )
            if chosen is None:
                raise validation_error(
                    "That clean changed. Review recent cleans before trying again."
                    if recent
                    else "The last clean changed. Check the rooms before trying again.",
                    "redo_session_changed",
                )
        if chosen is not None and chosen.rooms:
            # Matic's record names only a part of this clean, so ask for its rooms.
            # The action admits the run before it waits, so nothing fits between.
            commands.require_fence(fence)
            if commands.holds_task():
                raise validation_error(
                    "The robot started a task before clean again was sent",
                    "redo_robot_busy",
                )
            await self.hass.services.async_call(
                DOMAIN,
                SERVICE_CLEAN_ROOM_SEQUENCE,
                {ATTR_ENTITY_ID: self.entity_id, "rooms": list(chosen.rooms)},
                blocking=True,
                context=self._context,
            )
            return
        if chosen is None and partial:
            raise validation_error(
                "The robot's record lacks rooms of the last clean, so it can't be "
                "repeated whole",
                "redo_incomplete_record",
            )
        # A record with no end time is a clean still open on the robot.
        ended = ended_sessions(records)
        if chosen is None and not ended:
            raise validation_error(
                "The robot has no finished clean to repeat", "redo_no_previous_clean"
            )
        key = chosen.key if chosen is not None else ended[0].key
        # Like any direct clean, the new clean takes ownership from a plan.
        async with commands.motion_lease(fence):
            if commands.holds_task():
                raise validation_error(
                    "The robot started a task before clean again was sent",
                    "redo_robot_busy",
                )
            if self._plans.cadence.has_any_daily_limit(serial_number):
                raise validation_error(
                    "Use a managed room sequence to respect room daily limits",
                    "daily_room_limit_requires_managed",
                )
            try:
                await self.session.client.async_redo_clean(key)
            except (MaticError, ValueError) as err:
                raise HomeAssistantError(
                    "The robot could not clean again",
                    translation_domain=DOMAIN,
                    translation_key="robot_command_failed",
                ) from err
            await self.session.heartbeat.async_request_refresh()

    async def async_get_segments(self) -> list[Segment]:
        """Return native Home Assistant cleaning areas for every named room."""
        return self._current_segments()

    def _current_segments(self) -> list[Segment]:
        """Return the currently available local room segments."""
        floor_plan = self.session.floor.value
        if floor_plan is None:
            return []
        return [
            Segment(room.id, room.name, "Current floor") for room in floor_plan.rooms
        ]

    async def async_clean_segments(self, segment_ids: list[str], **kwargs: Any) -> None:
        """Clean the selected native Home Assistant room segments."""
        rooms = self._commands.resolve_rooms(segment_ids)
        await self._commands.async_clean_rooms(rooms)

    async def async_send_command(
        self,
        command: str,
        params: dict[str, Any] | list[Any] | None = None,
        **kwargs: Any,
    ) -> None:
        """Run one of the documented Matic commands for scripts and dashboards."""
        normalized = command.strip().lower().replace("-", "_").replace(" ", "_")
        if normalized == "redo_recent_clean":
            token = (
                params.get("expected_session_id") if isinstance(params, dict) else None
            )
            await self.async_redo_last_clean(
                expected_session_id=token if isinstance(token, str) else "", recent=True
            )
            return
        if normalized == "redo_last_clean":
            if isinstance(params, dict) and "expected_session_id" in params:
                expected = params["expected_session_id"]
                await self.async_redo_last_clean(
                    expected_session_id=expected if isinstance(expected, str) else ""
                )
            else:
                # Existing scripts explicitly request the latest clean.
                await self.async_redo_last_clean()
            return
        if normalized == "sink_summon":
            await self._commands.async_sink_summon()
            return
        if normalized == "go_to_room":
            room = params.get("room") if isinstance(params, dict) else None
            if not isinstance(room, str) or not room.strip():
                raise validation_error(
                    "go_to_room requires params.room as one room name or ID",
                    "go_to_room_room_required",
                )
            await self._commands.async_go_to_room(room)
            return
        if normalized == "emote":
            kind = params.get("kind") if isinstance(params, dict) else None
            emote = _EMOTES.get(kind.strip().lower()) if isinstance(kind, str) else None
            if emote is None:
                raise validation_error(
                    "emote requires params.kind as nod, shake, pirouette, or snap",
                    "emote_kind_required",
                )
            if emote is UserCommand.EMOTE_SNAP:
                await self._commands.async_take_photo()
                return
            await self._commands.async_send_user_command(emote)
            return
        if normalized in QUEUE_COMMANDS:
            room = params.get("room") if isinstance(params, dict) else None
            if (
                not isinstance(params, dict)
                or not isinstance(room, str)
                or not room.strip()
            ):
                raise validation_error(
                    f"{normalized} requires params.room as one room name or ID",
                    "queue_room_required",
                    {"command": normalized},
                )
            options = (
                queue_options(params)
                if QUEUE_COMMANDS[normalized] is QueueAction.CLEAN_AGAIN
                else {}
            )
            await self._commands.async_change_queue(
                QUEUE_COMMANDS[normalized], room, **options
            )
            return
        simple_commands = {
            "resume": UserCommand.RESUME,
            "stay_put": UserCommand.STAY_PUT,
        }
        if normalized in simple_commands:
            await self._commands.async_send_user_command(simple_commands[normalized])
            return
        if normalized in _DEPRECATED_COMMANDS:
            await self._async_deprecated_command(normalized, params)
            return
        raise validation_error(
            "Unsupported robot command. Use resume, stay_put, sink_summon, "
            "go_to_room, redo_last_clean, redo_recent_clean, skip_room, "
            "clean_room_next, "
            "clean_room_again or emote",
            "unsupported_command",
        )

    async def _async_deprecated_command(
        self, command: str, params: dict[str, Any] | list[Any] | None
    ) -> None:
        """Run a command 0.7 removes as its replacement does."""
        if (self._config_entry.entry_id, command) not in _deprecation_logged:
            _deprecation_logged.add((self._config_entry.entry_id, command))
            _LOGGER.warning(
                "vacuum.send_command %s is deprecated and stops working in "
                "Matic 0.7; use %s",
                command,
                _DEPRECATED_COMMANDS[command],
            )
        if command == "stop":
            await self.async_stop()
            return
        if command in {"dock", "return_home"}:
            await self.async_return_to_base()
            return
        if command == "pause":
            await self._commands.async_send_user_command(UserCommand.PAUSE)
            return
        # Plan runs no longer send their private keys here.
        if isinstance(params, dict) and any(
            isinstance(key, str) and key.startswith("_matic_plan") for key in params
        ):
            raise validation_error(
                "A plan's room command is not a send_command", "unsupported_command"
            )
        if command in {"clean_all", "start"}:
            await self._commands.async_clean_rooms(
                list(self._commands.floor_plan().rooms),
                **self._commands.clean_options(params),
            )
            return
        identifiers = (
            params
            if isinstance(params, list)
            else (params or {}).get("rooms", (params or {}).get("segments", []))
        )
        if not isinstance(identifiers, list) or not all(
            isinstance(value, str) for value in identifiers
        ):
            raise ServiceValidationError(
                "clean_rooms requires params.rooms as a list of room names or IDs",
                translation_domain=DOMAIN,
                translation_key="rooms_must_be_list",
            )
        options = self._commands.clean_options(params)
        await self._commands.async_clean_rooms(
            self._commands.resolve_rooms(identifiers), **options
        )
