"""Photograph a plan's rooms before its clean and again after it.

Both are ordinary photo trips, outside the clean itself: one ends before the
robot gets the plan's first command, the other starts once the robot is back
on its dock. The photo library is the only record of which clean a photo was
taken for, so a restart in between loses nothing.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable, Iterable
from datetime import timedelta
from typing import TYPE_CHECKING, Any, Protocol
from uuid import uuid4

from homeassistant.components.vacuum.const import DOMAIN as VACUUM_DOMAIN
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.core import Context, HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.util import dt as dt_util

from .client import MaticError, RobotActivity
from .const import CONF_PHOTO_NO_PHOTO_ROOMS, DOMAIN
from .managed_run import SIGNAL_RUN_ENDED, validation_error
from .occupancy import entry_vacuum_entity_id
from .photo_check_result import PhotoCheckFailed
from .photo_tour_state import at_origin, busy, left_parked, parked
from .photo_tours import (
    MIN_BATTERY_PERCENT,
    CleanTrip,
    TourStop,
    async_run_photo_tour,
    tour_shots,
)
from .run_history import run_history
from .service_names import SERVICE_RETURN_TO_BASE
from .service_schemas import MAX_TOUR_PHOTOS
from .slam_view_data import map_session_key

if TYPE_CHECKING:
    from . import MaticConfigEntry
    from .photo_records import PhotoRecord
    from .plans import CleaningPlanManager

_LOGGER = logging.getLogger(__name__)

# The robot has this long after a clean to be docked, charged and free.
AFTER_WINDOW = timedelta(hours=1)
CHECK_SECONDS = 15.0
# A trip refused before it set off is asked for again after this long.
RETRY_SECONDS = 60.0
# Someone else has the robot now, so the clean must not take it back.
_TAKEN_OVER = frozenset({"photo_tour_stopped", "photo_tour_robot_busy"})


class RunStart(Protocol):
    """Start a plan run under a given run ID."""

    def __call__(
        self, on_started: Callable[[str], None], *, run_id: str
    ) -> Awaitable[str]: ...


class BeforeAfterPhotos:
    """The photo trips around one robot's cleans."""

    def __init__(self, hass: HomeAssistant, entry: MaticConfigEntry) -> None:
        self._hass = hass
        self._entry = entry
        # A trip is under way whose clean has not started yet.
        self.holding_start = False
        self._waiting: asyncio.Task[None] | None = None

    @callback
    def async_start(self) -> None:
        """Follow finished runs, and the last one if a restart cut it short."""
        self._entry.async_on_unload(
            async_dispatcher_connect(self._hass, SIGNAL_RUN_ENDED, self._plan_finished)
        )
        last = self._plans.repository.last_run(self._serial)
        if last is not None and not last.running:
            self._follow(last.run_id)

    def require_no_start_held(self) -> None:
        """Refuse a clean while another one waits for its photos."""
        if self.holding_start:
            raise validation_error(
                "A managed cleaning plan is already running", "plan_already_running"
            )

    async def async_run(
        self,
        entity_id: str,
        room_ids: Iterable[str],
        context: Context,
        run: RunStart,
        on_started: Callable[[str], None],
    ) -> str:
        """Photograph the rooms, then start the clean.

        The photos are an extra: a trip that is refused or falls short does not
        keep the clean from starting. One that ended because someone else took
        the robot does.
        """
        self.require_no_start_held()
        run_id = uuid4().hex
        self.holding_start = True
        try:
            area = await self._async_before(entity_id, room_ids, run_id, context)
        finally:
            self.holding_start = False
        started = False

        def note_start(started_run_id: str) -> None:
            nonlocal started
            started = True
            on_started(started_run_id)

        try:
            return await run(note_start, run_id=run_id)
        except ServiceValidationError:
            # Refused before anything was sent, so no clean will take it home.
            if area is not None and not started:
                await self._async_dock(entity_id, area, context)
            raise

    async def _async_before(
        self, entity_id: str, room_ids: Iterable[str], run_id: str, context: Context
    ) -> str | None:
        """Take the first photos; return the area the robot is left parked in."""
        control = self._plans.control
        if self._occupied() or not (stops := self._before_stops(room_ids)):
            # The run itself refuses, or waits for, what holds the robot.
            return None
        try:
            check = await async_run_photo_tour(
                self._hass,
                self._entry,
                entity_id,
                stops,
                skip_cooldown=True,
                clean=CleanTrip(run_id, "before"),
                context=context,
            )
        except PhotoCheckFailed as err:
            check = err.check
            if err.translation_key in _TAKEN_OVER:
                raise _taken_over() from err
            _LOGGER.debug("Photos before a clean ended early: %s", err.translation_key)
        except HomeAssistantError as err:
            _LOGGER.debug("No photos before a clean: %s", err.translation_key)
            return None
        # A stop it never reached can also mean that someone sent it elsewhere,
        # and a command can arrive while the robot answers.
        generation = control.motion_generation(self._serial)
        try:
            state = await self._entry.runtime_data.client.async_get_state()
        except MaticError:
            return None
        if check.area is not None and (not check.missed_arrival or parked(state)):
            retained = left_parked(state, check.area)
        elif check.set_out:
            # After an unreachable stop the robot can be idle between
            # rooms. An earlier photo does not put it back in that room.
            retained = not (busy(state) or parked(state) or state.is_charging)
        else:
            retained = at_origin(state, check.start)
        if not retained or control.motion_generation(self._serial) != generation:
            raise _taken_over()
        return check.area if parked(state) else None

    async def _async_dock(self, entity_id: str, area: str, context: Context) -> None:
        """Send the robot home if it still waits where the photos left it."""
        control = self._plans.control
        generation = control.motion_generation(self._serial)
        try:
            state = await self._entry.runtime_data.client.async_get_state()
            if (
                left_parked(state, area)
                and not self._occupied()
                and control.motion_generation(self._serial) == generation
            ):
                await self._hass.services.async_call(
                    VACUUM_DOMAIN,
                    SERVICE_RETURN_TO_BASE,
                    {ATTR_ENTITY_ID: entity_id},
                    blocking=True,
                    context=context,
                )
        except (MaticError, HomeAssistantError) as err:
            # It docks by itself after its ten-minute countdown.
            _LOGGER.debug("Could not dock after a refused clean: %s", err)

    @property
    def _plans(self) -> CleaningPlanManager:
        return self._entry.runtime_data.cleaning_plans

    @property
    def _serial(self) -> str:
        return self._entry.runtime_data.session.info.serial_number

    def _occupied(self) -> bool:
        """Return whether a run, a stop or another photo trip has the robot."""
        control = self._plans.control
        return (
            control.has_managed_task(self._serial)
            or control.stop_pending(self._serial)
            or self._entry.runtime_data.photo_tours.running
        )

    def _photo_rooms(self) -> dict[str, str]:
        """Name the current floor's rooms that photos are allowed in."""
        floor_plan = self._entry.runtime_data.session.floor.value
        blocked = self._entry.options.get(CONF_PHOTO_NO_PHOTO_ROOMS, ())
        return {
            room.id: room.name
            for room in (floor_plan.rooms if floor_plan is not None else ())
            if room.id not in blocked
        }

    def _before_stops(self, room_ids: Iterable[str]) -> list[TourStop]:
        """Stop once in each room, at its first saved viewpoint if it has one."""
        rooms = self._photo_rooms()
        viewpoints = self._entry.runtime_data.viewpoints.all
        return [
            self._first_usable(
                *(
                    TourStop(viewpoint=viewpoint.viewpoint_id)
                    for viewpoint in viewpoints
                    if viewpoint.room_id == room_id
                ),
                TourStop(room=room_id),
            )
            for room_id in dict.fromkeys(room_ids)
            if room_id in rooms
        ][:MAX_TOUR_PHOTOS]

    def _first_usable(self, *stops: TourStop) -> TourStop:
        """Return the first stop the robot can be sent to now, or the last one."""
        for stop in stops[:-1]:
            try:
                tour_shots(self._entry, [stop])
            except HomeAssistantError:
                continue
            return stop
        return stops[-1]

    @callback
    def _plan_finished(self, serial_number: str, run_id: str) -> None:
        if serial_number == self._serial:
            self._follow(run_id)

    @callback
    def _follow(self, run_id: str) -> None:
        """Wait for the robot if this run's rooms are to be photographed again."""
        if not self._due(run_id):
            return
        if self._waiting is not None:
            self._waiting.cancel()
        self._waiting = self._entry.async_create_background_task(
            self._hass, self._async_after(run_id), f"{DOMAIN} photos after a clean"
        )

    def _photos(self, run_id: str, moment: str) -> list[tuple[str, PhotoRecord]]:
        """Return a clean's photos by room ID, in the order they were taken."""
        photos = self._entry.runtime_data.photos.records
        return [
            (photo.clean.room_id, photo)
            for photo in sorted(photos, key=lambda photo: photo.captured_at)
            if photo.clean is not None
            and photo.clean.run_id == run_id
            and photo.clean.moment == moment
        ]

    def _record(self, run_id: str) -> dict[str, Any]:
        history = run_history(self._plans.repository.robot(self._serial))
        return next((item for item in history if item["run_id"] == run_id), {})

    def _due(self, run_id: str) -> bool:
        """Return whether the last run still waits for its second photos.

        A run someone stopped has none: they wanted the robot to be still.
        """
        last = self._plans.repository.last_run(self._serial)
        record = self._record(run_id)
        ended = dt_util.parse_datetime(str(record.get("ended_at")))
        return (
            last is not None
            and last.run_id == run_id
            and record.get("outcome") == "completed"
            and ended is not None
            and dt_util.utcnow() < ended + AFTER_WINDOW
            and bool(self._photos(run_id, "before"))
            and not self._photos(run_id, "after")
        )

    def _after_stops(self, run_id: str) -> list[TourStop]:
        """Return to each photo from before whose room this run cleaned."""
        rooms = self._photo_rooms()
        record = self._record(run_id)
        results = {"completed"}
        if record.get("completed_room_count") == record.get("room_count"):
            # The robot confirmed a room that nobody saw it start.
            results.add("not_started")
        cleaned = {
            room.get("name")
            for room in record.get("rooms", ())
            if room.get("result") in results
        }
        return [
            self._same_view(room_id, photo)
            for room_id, photo in self._photos(run_id, "before")
            if rooms.get(room_id) in cleaned
        ]

    async def _async_after(self, run_id: str) -> None:
        while await self._async_refused_after(run_id):
            await asyncio.sleep(RETRY_SECONDS)
            if not self._due(run_id):
                return

    async def _async_refused_after(self, run_id: str) -> bool:
        """Take the second photos; return whether to ask for the trip again.

        Only a trip that never set off is worth it: one that did has sent the
        robot around once already.
        """
        while not self._rested():
            await asyncio.sleep(CHECK_SECONDS)
            if not self._due(run_id):
                return False
        stops = self._after_stops(run_id)
        entity_id = entry_vacuum_entity_id(self._hass, self._entry.entry_id)
        if not stops or entity_id is None:
            return False
        try:
            await async_run_photo_tour(
                self._hass,
                self._entry,
                entity_id,
                stops,
                skip_cooldown=True,
                clean=CleanTrip(run_id, "after"),
            )
        except HomeAssistantError as err:
            _LOGGER.debug("Photos after a clean ended early: %s", err.translation_key)
            set_off = isinstance(err, PhotoCheckFailed) and err.set_off
            return not set_off and err.translation_key != "photo_tour_stopped"
        return False

    def _rested(self) -> bool:
        """Return whether the robot is on its dock, charged and free.

        Waiting for the dock also gives a mopped floor its first minutes to dry.
        """
        session = self._entry.runtime_data.session
        state = session.state.value.operational
        return (
            session.error.value is None
            and session.floor.value is not None
            and state.activity in (RobotActivity.DOCKED, RobotActivity.CHARGING)
            and state.battery_percentage is not None
            and state.battery_percentage >= MIN_BATTERY_PERCENT
            and not self._occupied()
        )

    def _same_view(self, room_id: str, photo: PhotoRecord) -> TourStop:
        """Stand where the photo from before was taken, or let the robot choose."""
        place = photo.place
        anywhere = TourStop(room=room_id)
        floor_plan = self._entry.runtime_data.session.floor.value
        if (
            place.x is None
            or place.y is None
            or place.heading is None
            or floor_plan is None
            or place.mission_id != floor_plan.mission_id
        ):
            return anywhere
        pose = {
            "map_session_key": map_session_key(self._entry.runtime_data),
            "x": place.x,
            "y": place.y,
            "heading": place.heading,
        }
        return self._first_usable(TourStop(room=room_id, pose=pose), anywhere)


def _taken_over() -> HomeAssistantError:
    return HomeAssistantError(
        "The photo check ended before the clean could start",
        translation_domain=DOMAIN,
        translation_key="photos_before_clean_ended",
    )
