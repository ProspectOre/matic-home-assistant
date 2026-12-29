"""The robot's direct commands besides clean starts, for every caller.

The vacuum and the integration's own actions, Assist tools and buttons send
user commands, navigation, queue changes and the photo snap through here,
under the same leases and checks.
"""

from __future__ import annotations

import asyncio
import math
from collections.abc import Awaitable, Callable
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError

from .client import (
    CleaningMode,
    CoverageGuardError,
    CoverageSetting,
    FloorPlan,
    MaticError,
    QueueAction,
    QueueChangeError,
    QueueChangeUnconfirmed,
    Room,
    SinkLocationUnavailableError,
    StainKind,
    StartConfirmation,
    UserCommand,
    encode_posture,
    queue_session_tag,
    resolve_current_queue_room,
    room_at,
)
from .const import CONF_PHOTO_NO_PHOTO_ROOMS, DOMAIN
from .managed_run import coverage_guard_message, validation_error
from .observed_rooms import finished_room_recorder
from .photo_library import MANUAL_ALBUM
from .plan_model import (
    AmbiguousRoomError,
    plan_floor_token,
    resolve_room_reference,
)
from .queue_edit import QueueTarget, resolve_queue_target, saved_area_names
from .queue_revision import queue_revision
from .robot_commands import MotionFence, RobotCommands, enum_option
from .run_control import ManagedMotionReplacedError
from .slam_view_data import map_session_key
from .start_pause import ManagedStart
from .viewpoints import NO_GO_MARGIN_METERS, near_no_go_zone, readable_zones

if TYPE_CHECKING:
    from . import MaticConfigEntry
    from .viewpoints import Viewpoint

# Sends one resolved navigation command for the floor current at send time.
type _Navigation = Callable[[FloorPlan], Awaitable[None]]


class _ConfirmationEnded(Exception):
    """The command being confirmed gave its lease back before this one was sent."""


class RobotControls(RobotCommands):
    """User commands, navigation, queue changes and the photo snap."""

    async def async_take_photo(
        self, album: str = MANUAL_ALBUM, *, verified_area: str | None = None
    ) -> None:
        """Snap a photo into ``album`` unless the robot's room is a no-photo room."""
        observed_area = self._session.state.value.operational.current_area

        def require_current() -> None:
            current_area = self._session.state.value.operational.current_area
            # A direct read can be newer than the state watch. Once the watch
            # changes, its new area must also pass the privacy check.
            area = verified_area if current_area == observed_area else None
            ensure_current_room_allows_photo(self._entry, verified_area=area)

        require_current()
        withdraw = self._entry.runtime_data.photos.async_expect_photo(album)
        try:
            await self.async_send_user_command(
                UserCommand.EMOTE_SNAP,
                require_current=require_current,
            )
        except BaseException:
            withdraw()
            raise

    def _require_no_pending_stop_dispatch(self, serial_number: str) -> None:
        """Keep RESUME out of the gap between Stop acceptance and dispatch."""
        if self._plans.control.stop_dispatch_pending(serial_number):
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="robot_stop_pending",
            )

    async def async_send_user_command(
        self, command: UserCommand, *, require_current: Callable[[], None] | None = None
    ) -> None:
        """Serialize a user command and immediately refresh state."""
        if command is UserCommand.STOP:
            # STOP needs admission, its fence and the dock watcher.
            raise ValueError("Send STOP through admit_stop and async_send_stop")
        serial_number = self._session.info.serial_number
        if command is UserCommand.PAUSE:
            self._plans.control.interrupt_confirmations(serial_number, pausing=True)
        if command is UserCommand.RESUME:
            self._require_no_pending_stop_dispatch(serial_number)
        fence = await self.async_admit_motion()
        if command in (UserCommand.PAUSE, UserCommand.RESUME):
            if await self._async_control_unconfirmed(command, fence):
                await self._session.heartbeat.async_request_refresh()
                return
        async with self.motion_lease(fence, take_motion=False):
            if command is UserCommand.RESUME:
                self._require_no_pending_stop_dispatch(serial_number)
            if require_current is None:
                await self._session.client.async_send_user_command(command)
            else:
                require_current()

                async def before_send() -> None:
                    require_current()

                await self._session.client.async_send_user_command(
                    command, before_send=before_send
                )
            await self._session.heartbeat.async_request_refresh()

    async def _async_control_unconfirmed(
        self, command: UserCommand, fence: MotionFence
    ) -> bool:
        """Send Pause or Resume while a sent start or queue edit holds the lease."""
        actor = self._plans.control.actor(fence.serial_number)
        edit = actor.queue_confirmation
        if edit is not None and command is UserCommand.PAUSE:
            async with edit.wire:
                if not edit.transmitted:
                    # An edit still in its checks must not follow the Pause.
                    edit.set()
        signal = actor.start_confirmation or actor.queue_confirmation
        if signal is None or (signal is edit and not edit.transmitted):
            return False
        try:
            return await self._async_control_start(command, fence, signal)
        except _ConfirmationEnded:
            return False

    async def _async_control_start(
        self, command: UserCommand, fence: MotionFence, start: StartConfirmation
    ) -> bool:
        """Send Pause or Resume during readback without taking the start's lease."""
        serial = fence.serial_number
        control = self._plans.control
        epoch = control.command_admission_epoch(serial)
        pausing = command is UserCommand.PAUSE
        written = False

        def require_current() -> None:
            self.require_fence(fence)
            control.require_command_admission(serial, expected_epoch=epoch)
            if not pausing:
                self._require_no_pending_stop_dispatch(serial)
            if start.is_set():
                raise ManagedMotionReplacedError("The start was superseded")
            actor = control.actor(serial)
            if start not in (actor.start_confirmation, actor.queue_confirmation):
                raise _ConfirmationEnded

        async def before_send() -> None:
            require_current()
            start.control_idle.clear()

        def transmitted() -> None:
            nonlocal written
            start.control_idle.set()
            written = True
            if not pausing:
                start.resume()
            # A slow acknowledgement must not hold the next command back.
            start.wire.release()

        await start.wire.acquire()
        try:
            require_current()
            if not start.transmitted:
                if not isinstance(start, ManagedStart):
                    # A direct request has no plan to hold for Resume.
                    if pausing:
                        start.set()
                    return False
                if not pausing:
                    # There is no native mission to resume yet.
                    start.resume()
                    return True
            already_paused = start.paused
            if pausing:
                start.pause()
            try:
                await self._session.client.async_send_user_command(
                    command, before_send=before_send, on_transmitted=transmitted
                )
            except BaseException:
                if pausing and not written and not already_paused:
                    start.resume()
                raise
        finally:
            if not written:
                start.control_idle.set()
                start.wire.release()
        return True

    def holds_task(self) -> bool:
        """Return whether the robot holds a task a sink summon would join."""
        operational = self._session.state.value.operational
        return operational.cleaning or operational.paused or operational.returning

    async def async_sink_summon(self) -> None:
        """Send the robot to its saved sink location to await a refill."""

        async def resolve(floor_plan: FloorPlan) -> _Navigation:
            try:
                posture = await self._session.client.async_get_sink_posture(floor_plan)
            except SinkLocationUnavailableError as err:
                raise validation_error(
                    "No sink location is saved for this floor",
                    "sink_location_unavailable",
                ) from err
            except (MaticError, ValueError) as err:
                raise _navigation_failed("sink") from err
            return lambda current: self._session.client.async_go_to_posture(
                current, posture, await_refill=True
            )

        await self._async_navigate(
            resolve, destination="sink", task_changed=_sink_task_changed
        )

    async def async_go_to_room(self, room: str) -> None:
        """Send the robot to one named room on this floor without cleaning it."""

        async def resolve(floor_plan: FloorPlan) -> _Navigation:
            target = _resolve_one_room(room, floor_plan)
            return lambda current: self._session.client.async_go_to_room(
                current, target
            )

        await self._async_navigate(
            resolve, destination="room", task_changed=_room_task_changed
        )

    async def async_go_to_spot(
        self, room: str, spot: tuple[float, float], map_key: str
    ) -> None:
        """Send the robot to a spot tapped on the map, facing the way it came."""

        async def resolve(floor_plan: FloorPlan) -> _Navigation:
            self.require_open_spot(floor_plan, room, spot, map_key)

            async def send(current: FloorPlan) -> None:
                self.require_open_spot(current, room, spot, map_key)

                async def before_send() -> None:
                    self.require_open_spot(
                        self.current_floor_plan(plan_floor_token(current)),
                        room,
                        spot,
                        map_key,
                    )

                await self._session.client.async_go_to_posture(
                    current,
                    self.posture_at(current, spot),
                    before_send=before_send,
                )

            return send

        await self._async_navigate(
            resolve, destination="spot", task_changed=_spot_task_changed
        )

    def posture_at(self, floor_plan: FloorPlan, spot: tuple[float, float]) -> bytes:
        """Return the posture at a spot that faces the way the robot comes."""
        pose = self._session.poses.value.get(floor_plan.mission_id)
        x, y = spot
        heading = math.atan2(y - pose.y, x - pose.x) if pose else 0.0
        return encode_posture(x=x, y=y, heading=heading)

    def require_open_spot(
        self, floor_plan: FloorPlan, room: str, spot: tuple[float, float], map_key: str
    ) -> None:
        """Refuse a tapped spot the robot can't be sent to on this map."""
        if self._require_spot(floor_plan, room, spot, map_key)[1]:
            raise validation_error(
                "The spot is in or next to a no-go zone or stairs",
                "viewpoint_in_no_go_zone",
            )

    def _require_spot(
        self,
        floor_plan: FloorPlan,
        room: str,
        spot: tuple[float, float],
        map_key: str,
        reach: float = NO_GO_MARGIN_METERS,
    ) -> tuple[Room, bool]:
        """Return a tapped spot's room, and whether a no-go zone is in reach.

        Refuses a spot from a replaced map or outside its room, and any spot
        while the robot's zones can't be read.
        """
        if map_session_key(self._runtime) != map_key:
            raise validation_error(
                "The robot's map changed since the spot was chosen",
                "spot_map_changed",
            )
        target = _resolve_one_room(room, floor_plan)
        place = room_at(floor_plan, spot)
        if place is None or place.id != target.id:
            raise validation_error(
                f"The spot is no longer in {target.name}",
                "spot_outside_room",
                {"room": target.name},
            )
        zones = readable_zones(self._entry)
        if zones is None:
            raise validation_error(
                "The robot's no-go zones can't be read",
                "viewpoint_zones_unavailable",
            )
        return target, near_no_go_zone(zones, floor_plan.mission_id, spot, reach)

    async def async_clean_stain(
        self,
        room: str,
        circle: tuple[float, float, float],
        kind: StainKind,
        map_key: str,
    ) -> None:
        """Clean one circle tapped on the map as a dry or wet stain.

        Unlike a room clean, this never replaces a running clean or plan.
        """
        serial_number = self._session.info.serial_number
        x, y, radius = circle

        def require_clear(floor_plan: FloorPlan) -> None:
            target, blocked = self._require_spot(
                floor_plan, room, (x, y), map_key, max(radius, NO_GO_MARGIN_METERS)
            )
            if blocked:
                raise validation_error(
                    "The stain's circle reaches a no-go zone or stairs",
                    "stain_in_no_go_zone",
                )
            # Spot cleans are not counted, so a limit only blocks once reached.
            self.require_daily_room_dispatch(floor_plan, [target], tracked=True)

        fence = await self.async_admit_motion()
        floor_plan = self.current_floor_plan()
        floor_token = plan_floor_token(floor_plan)
        require_clear(floor_plan)
        operational = self._session.state.value.operational
        if (
            operational.cleaning
            or operational.paused
            or self._plans.ledger.active_run_id(serial_number) is not None
        ):
            raise validation_error(
                "The robot is already cleaning", "coverage_native_session_active"
            )
        async with self.motion_lease(fence) as fence:

            def require_current() -> None:
                self.require_fence(fence)
                require_clear(self.current_floor_plan(floor_token))

            session_id = uuid4()
            await self._plans.ledger.async_claim_native_session(
                serial_number, str(session_id)
            )
            try:
                await self._session.client.async_start_stain_clean(
                    self.current_floor_plan(floor_token),
                    circle,
                    kind,
                    session_id=session_id,
                    require_current=require_current,
                )
            except CoverageGuardError as err:
                raise validation_error(
                    coverage_guard_message(err), err.reason_code
                ) from err
            except (MaticError, ValueError) as err:
                raise HomeAssistantError(
                    "The robot could not start the stain clean",
                    translation_domain=DOMAIN,
                    translation_key="robot_command_failed",
                ) from err
            await self._session.heartbeat.async_request_refresh()

    async def async_go_to_viewpoint(
        self, viewpoint: Viewpoint, *, heading: float | None = None
    ) -> None:
        """Send the robot to a viewpoint, facing its heading or ``heading``."""

        async def resolve(floor_plan: FloorPlan) -> _Navigation:
            if floor_plan.mission_id != viewpoint.mission_id:
                raise validation_error(
                    f"{viewpoint.name} is on another floor",
                    "viewpoint_other_floor",
                    {"viewpoint": viewpoint.name},
                )
            facing = viewpoint.heading if heading is None else heading
            return lambda current: self._session.client.async_go_to_posture(
                current, encode_posture(x=viewpoint.x, y=viewpoint.y, heading=facing)
            )

        await self._async_navigate(
            resolve, destination="viewpoint", task_changed=_viewpoint_task_changed
        )

    async def async_change_queue(
        self,
        action: QueueAction,
        room: str,
        *,
        cleaning_mode: CleaningMode | None = None,
        coverage_setting: CoverageSetting | None = None,
        revision: str | None = None,
    ) -> None:
        """Skip, bring forward or repeat a room or area in the running clean.

        A room in the robot's queue changes there. A custom area, or a room in
        a later leg of a plan run, changes the run's waiting legs instead.
        """
        serial_number = self._session.info.serial_number
        confirmation_cancel = self._plans.control.confirmation_signal(serial_number)
        floor_plan = self.current_floor_plan()
        actor = self._plans.control.actor(serial_number)
        editor = actor.queue_editor
        expected = None
        tag = ""

        def revision_current() -> bool:
            run = self._plans.ledger.active_run_id(serial_number)
            if actor.queue_editor is not editor or (
                editor and editor.run.run_id != run
            ):
                return False
            checkpoint = editor.run.progress.checkpoint if editor else None
            return revision == queue_revision(
                serial_number, self.current_floor_plan(), run, tag, checkpoint
            )

        if revision is not None:
            if revision.startswith("r"):
                expected = (
                    await self._session.client.async_get_cleaning_session_identity()
                )
                if not expected:
                    raise _queue_error("no_clean_running", room)
            tag = queue_session_tag(expected) if expected else ""
            if not revision_current():
                raise _queue_error("no_clean_running", room)
        target = resolve_queue_target(
            room,
            {room.id: room.name for room in floor_plan.rooms},
            editor.area_names() if editor is not None else {},
            saved_area_names(self._plans.repository.robot(serial_number)),
        )
        if target.kind == "room" and (
            editor is None or not editor.waits_for_room(target.id)
        ):
            if revision is not None and expected is None:
                raise _queue_error("room_not_queued", room)
            await self._async_change_robot_queue(
                action,
                next(room for room in floor_plan.rooms if room.id == target.id),
                floor_plan,
                expected=expected,
                revision_current=revision_current if revision is not None else None,
                cleaning_mode=cleaning_mode,
                coverage_setting=coverage_setting,
                confirmation_cancel=confirmation_cancel,
            )
            return
        if editor is None:
            raise _queue_error(
                "area_not_queued"
                if self._session.state.value.operational.cleaning
                else "no_clean_running",
                target.name,
            )
        async with self._plans.control.external_command(serial_number):
            if confirmation_cancel.is_set():
                raise validation_error(
                    "The command was superseded before it could run",
                    "command_superseded",
                )
            try:
                await editor.async_edit(
                    action,
                    target,
                    revision_current=lambda: (
                        not confirmation_cancel.is_set()
                        and (revision is None or revision_current())
                    ),
                    cleaning_mode=cleaning_mode,
                    coverage_setting=coverage_setting,
                )
            except QueueChangeError as err:
                raise _queue_error(err.reason, target.name) from err
        self._fire_queue_changed(action, target, editor.run.run_id)

    async def _async_change_robot_queue(
        self,
        action: QueueAction,
        target: Room,
        floor_plan: FloorPlan,
        *,
        cleaning_mode: CleaningMode | None,
        coverage_setting: CoverageSetting | None,
        expected: bytes | None,
        revision_current: Callable[[], bool] | None,
        confirmation_cancel: asyncio.Event,
    ) -> None:
        """Change a room in the robot's own queue of the running clean."""
        serial_number = self._session.info.serial_number
        if not self._session.state.value.operational.cleaning:
            raise _queue_error("no_clean_running", target.name)
        control = self._plans.control
        # The robot keeps the task, so the plan run driving it keeps ownership.
        async with control.external_command(serial_number):
            if confirmation_cancel.is_set():
                raise validation_error(
                    "The command was superseded before it could run",
                    "command_superseded",
                )
            if not self._session.state.value.operational.cleaning or (
                revision_current is not None and not revision_current()
            ):
                raise _queue_error("no_clean_running", target.name)
            if action is not QueueAction.SKIP:
                editor = self._plans.control.actor(serial_number).queue_editor
                if (
                    editor is not None
                    and editor.run.progress.checkpoint is not None
                    and editor.run.progress.checkpoint.data
                    and editor.run.progress.checkpoint.data.get("tiptoe_rooms")
                ):
                    # Appending a room to this native mission would bypass its
                    # own Tiptoe boundary. Waiting legs use the editor above.
                    raise _queue_error("room_not_queued", target.name)
                self.require_daily_room_dispatch(
                    self.current_floor_plan(plan_floor_token(floor_plan)),
                    [target],
                    tracked=False,
                )
            run_id = self._plans.ledger.active_run_id(serial_number)
            try:
                async with control.confirming_queue_edit(serial_number) as confirmation:
                    await self._session.client.async_change_queue(
                        self.current_floor_plan(plan_floor_token(floor_plan)),
                        action,
                        target,
                        **({"expected": expected} if expected else {}),
                        cleaning_mode=cleaning_mode,
                        coverage_setting=coverage_setting,
                        confirmation_cancel=confirmation,
                        on_finished=finished_room_recorder(
                            self._plans.repository, serial_number
                        ),
                    )
            except QueueChangeError as err:
                raise _queue_error(err.reason, target.name) from err
            except QueueChangeUnconfirmed as err:
                self._fire_queue_changed(
                    action,
                    QueueTarget("room", target.id, target.name),
                    run_id,
                    confirmed=False,
                )
                raise HomeAssistantError(
                    f"The robot did not confirm the skip of {target.name}",
                    translation_domain=DOMAIN,
                    translation_key="queue_change_unconfirmed",
                    translation_placeholders={"room": target.name},
                ) from err
            except (MaticError, ValueError) as err:
                raise HomeAssistantError(
                    f"The robot did not take the change to {target.name}",
                    translation_domain=DOMAIN,
                    translation_key="queue_change_failed",
                    translation_placeholders={"room": target.name},
                ) from err
        if run_id is not None:
            await self._plans.ledger.async_note_queue_change(
                serial_number, run_id, target.id, skipped=action is QueueAction.SKIP
            )
        self._fire_queue_changed(
            action, QueueTarget("room", target.id, target.name), run_id
        )
        await self._session.heartbeat.async_request_refresh()

    def _fire_queue_changed(
        self,
        action: QueueAction,
        target: QueueTarget,
        run_id: str | None,
        *,
        confirmed: bool | None = None,
    ) -> None:
        """Announce a queue change with the room or area it changed."""
        self._hass.bus.async_fire(
            f"{DOMAIN}_queue_changed",
            {
                ATTR_ENTITY_ID: self._entity_id,
                "action": action.value,
                f"{target.kind}_id": target.id,
                target.kind: target.name,
                "run_id": run_id,
                **({"confirmed": confirmed} if confirmed is not None else {}),
            },
        )

    async def _async_navigate(
        self,
        resolve: Callable[[FloorPlan], Awaitable[_Navigation]],
        *,
        destination: str,
        task_changed: Callable[[], HomeAssistantError],
    ) -> None:
        """Send one navigation command under the sink summon's ownership rules."""
        fence = await self.async_admit_motion()
        # Resolve the destination before taking any lease, so a floor without a
        # sink, an unknown room or a stale map never replaces the ownership of a
        # docked plan.
        floor_plan = self.current_floor_plan()
        floor_token = plan_floor_token(floor_plan)
        send = await resolve(floor_plan)
        # The robot keeps a task it holds, and so the plan driving it, through
        # the visit and resumes it on Resume. Only navigation without a task
        # starts new motion, which takes ownership like any other direct clean.
        joins_task = self.holds_task()
        async with self.motion_lease(fence, take_motion=not joins_task):
            floor_plan = self.current_floor_plan(floor_token)
            if joins_task and not self.holds_task():
                # The task ended while this command waited, so only the motion
                # lease could own what it would start now.
                raise task_changed()
            try:
                await send(floor_plan)
            except (MaticError, ValueError) as err:
                raise _navigation_failed(destination) from err
            self._session.visit.begin(destination)
            await self._session.heartbeat.async_request_refresh()


def _navigation_failed(destination: str) -> HomeAssistantError:
    """Create the error for a navigation command the robot could not take."""
    return HomeAssistantError(
        f"The robot could not be sent to the {destination}",
        translation_domain=DOMAIN,
        translation_key="robot_command_failed",
    )


def _sink_task_changed() -> HomeAssistantError:
    """Create the error for a task that ended while a sink summon waited."""
    return HomeAssistantError(
        "The robot's task ended before the sink summon was sent",
        translation_domain=DOMAIN,
        translation_key="robot_task_changed",
    )


def _room_task_changed() -> HomeAssistantError:
    """Create the error for a task that ended while go to room waited."""
    return HomeAssistantError(
        "The robot's task ended before it was sent to the room",
        translation_domain=DOMAIN,
        translation_key="go_to_room_task_changed",
    )


def _spot_task_changed() -> HomeAssistantError:
    """Create the error for a task that ended while go to spot waited."""
    return HomeAssistantError(
        "The robot's task ended before it was sent to the spot",
        translation_domain=DOMAIN,
        translation_key="spot_task_changed",
    )


def _viewpoint_task_changed() -> HomeAssistantError:
    """Create the error for a task that ended while go to viewpoint waited."""
    return HomeAssistantError(
        "The robot's task ended before it was sent to the viewpoint",
        translation_domain=DOMAIN,
        translation_key="viewpoint_task_changed",
    )


QUEUE_COMMANDS = {
    "skip_room": QueueAction.SKIP,
    "clean_room_next": QueueAction.CLEAN_NEXT,
    "clean_room_again": QueueAction.CLEAN_AGAIN,
}


def _queue_error(reason: str, name: str) -> ServiceValidationError:
    """Create the error for a queue change the running clean cannot take."""
    return _QUEUE_ERRORS[reason]({"room": name})


_QUEUE_ERRORS: dict[str, Callable[[dict[str, str]], ServiceValidationError]] = {
    "no_clean_running": lambda room: validation_error(
        "A room can only be changed while the robot is cleaning",
        "queue_no_clean_running",
        room,
    ),
    "current_room_unknown": lambda room: validation_error(
        "The robot is between rooms", "queue_current_room_unknown", room
    ),
    "plan_unreadable": lambda room: validation_error(
        "The running clean's plan can't be read", "queue_plan_unreadable", room
    ),
    "room_not_queued": lambda room: validation_error(
        "The room isn't waiting in this clean", "queue_room_not_queued", room
    ),
    "last_room": lambda room: validation_error(
        "The room is the only one left", "queue_last_room", room
    ),
    "room_settings_unknown": lambda room: validation_error(
        "The room's settings in this clean are unknown",
        "queue_room_settings_unknown",
        room,
    ),
    "already_next": lambda room: validation_error(
        "The room is already current or next", "queue_already_next", room
    ),
    "room_already_queued": lambda room: validation_error(
        "The room is already waiting in this clean", "queue_room_already_queued", room
    ),
    "area_not_queued": lambda room: validation_error(
        "The area isn't waiting in this clean", "queue_area_not_queued", room
    ),
    "area_already_queued": lambda room: validation_error(
        "The area is already waiting in this clean",
        "queue_area_already_queued",
        room,
    ),
    "area_running": lambda room: validation_error(
        "The area is being cleaned", "queue_area_running", room
    ),
    "area_starting": lambda room: validation_error(
        "The area is starting", "queue_area_starting", room
    ),
    "last_area": lambda room: validation_error(
        "The area is the only one left; stop the clean instead",
        "queue_last_area",
        room,
    ),
}


def _resolve_one_room(identifier: str, floor_plan: FloorPlan) -> Room:
    """Resolve one room by ID or name, refusing an ambiguous name."""
    rooms_by_id = {room.id: room for room in floor_plan.rooms}
    try:
        room_id, _room_name = resolve_room_reference(
            identifier, {room.id: room.name for room in floor_plan.rooms}
        )
    except AmbiguousRoomError as err:
        raise validation_error(
            f"More than one room matches {identifier}",
            "ambiguous_room",
            {"room": identifier},
        ) from err
    except ValueError as err:
        raise validation_error(
            f"Unknown room(s): {identifier}",
            "unknown_rooms",
            {"rooms": identifier},
        ) from err
    return rooms_by_id[room_id]


def queue_options(params: dict[str, Any]) -> dict[str, Any]:
    """Read clean again's optional mode and coverage, keeping the room's own."""
    try:
        return {
            "cleaning_mode": enum_option(CleaningMode, params["cleaning_mode"])
            if params.get("cleaning_mode") is not None
            else None,
            "coverage_setting": enum_option(CoverageSetting, params["coverage"])
            if params.get("coverage") is not None
            else None,
        }
    except ValueError as err:
        raise validation_error(
            str(err), "invalid_cleaning_option", {"error": str(err)}
        ) from err


def ensure_current_room_allows_photo(
    entry: MaticConfigEntry, *, verified_area: str | None = None
) -> None:
    """Refuse snaps when the reported room is blocked or unverifiable."""
    forbidden = set(entry.options.get(CONF_PHOTO_NO_PHOTO_ROOMS, ()))
    if not forbidden:
        return
    floor_plan = entry.runtime_data.session.floor.value
    if floor_plan is None or not entry.runtime_data.slam_map.floor_plan_is_current(
        floor_plan
    ):
        raise _photo_error("photo_tour_rooms_unavailable")
    if not forbidden <= {room.id for room in floor_plan.rooms}:
        raise _photo_error("photo_tour_rooms_unavailable")
    area = verified_area
    if area is None:
        area = entry.runtime_data.session.state.value.operational.current_area
    if not isinstance(area, str) or not area.strip():
        raise _photo_error("photo_tour_rooms_unavailable")
    room = resolve_current_queue_room(floor_plan.rooms, area)
    if room is None:
        raise _photo_error("photo_tour_rooms_unavailable")
    if room.id in forbidden:
        raise _photo_error("photo_tour_room_blocked")


def _photo_error(key: str) -> HomeAssistantError:
    return HomeAssistantError(key, translation_domain=DOMAIN, translation_key=key)
