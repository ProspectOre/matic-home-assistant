"""Photo tours: send the robot to rooms and viewpoints and photograph each."""

from __future__ import annotations

import asyncio
import logging
import math
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from time import monotonic
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from homeassistant.components.vacuum.const import DOMAIN as VACUUM_DOMAIN
from homeassistant.components.vacuum.const import SERVICE_RETURN_TO_BASE
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.core import Context, HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util import dt as dt_util

from .camera_ai import async_answer_about_photo, validate_ai_task_entity
from .client import (
    MaticError,
    RobotOperationalState,
    RobotPose,
    room_at,
)
from .const import (
    CONF_PHOTO_ALLOW_UNATTENDED,
    CONF_PHOTO_COOLDOWN_SECONDS,
    CONF_PHOTO_NO_PHOTO_ROOMS,
    DOMAIN,
)
from .media_source import PhotoAttachmentUnavailable, photo_attachment_source
from .native_schedules import schedule_occurrences
from .photo_check_result import (
    MissedStop,
    PhotoCheck,
    PhotoCheckFailed,
    finished_event,
)
from .photo_library import CheckShot
from .photo_links import photo_map_url, photo_preview_url, photo_url
from .photo_tour_state import arrived_at, free, left_parked, never_left, parked
from .plan_model import resolve_room_reference
from .robot_controls import RobotControls
from .slam_view_data import map_session_key
from .stores import Store
from .viewpoints import Viewpoint, near_no_go_zone, readable_zones

if TYPE_CHECKING:
    from . import MaticConfigEntry
    from .photo_library import PhotoRecord

POLL_SECONDS = 2.0
# From one room to the next the robot is already parked, so arrival is only
# known once it has left. A robot that never seems to leave was sent where it
# already is.
LEAVE_TIMEOUT_SECONDS = 20.0
ARRIVAL_TIMEOUT_SECONDS = 180.0
# The robot has reached a viewpoint once it parks this close to the spot,
# facing within this angle of the heading when it reports one.
ARRIVAL_DISTANCE_METERS = 0.4
ARRIVAL_HEADING_RADIANS = math.radians(20)
# Let the robot settle after it parks so the photo is not blurred.
SETTLE_SECONDS = 2.0
# A tour needs enough charge to reach every stop and get back.
MIN_BATTERY_PERCENT = 20
# The snap countdown is about 9 s and the photo lands about 6 s after it.
PHOTO_TIMEOUT_SECONDS = 40.0
MAX_TOUR_SECONDS = 15 * 60
CLEANUP_RESERVE_SECONDS = 60
SCHEDULE_GUARD_BEFORE = timedelta(minutes=30)
DEFAULT_COOLDOWN_SECONDS = 15 * 60
PHOTO_TAKEN_EVENT = f"{DOMAIN}_photo_taken"
PHOTO_CHECK_FINISHED_EVENT = f"{DOMAIN}_photo_check_finished"
# These concern one stop: the check goes on to the next one when the robot is
# still where the check left it.
_STOP_FAILURES = frozenset({"photo_tour_no_arrival", "photo_tour_no_photo"})

# When each robot's last tour started. It outlives a reload, so reloading
# does not lift the cooldown.
_last_tour_started: dict[str, float] = {}
_LOGGER = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class TourStop:
    """One stop: a room, where the robot picks the spot, or a viewpoint.

    At a viewpoint the robot takes ``look_around`` photos, turning in place
    by an equal share of a full turn from the saved heading between them.
    """

    room: str | None = None
    viewpoint: str | None = None
    look_around: int = 1
    pose: dict[str, Any] | None = None


@dataclass(frozen=True, slots=True)
class _Shot:
    """Where one photo is taken, and how the robot is sent and known to be there."""

    stop: TourStop
    room: str
    viewpoint: Viewpoint | None = None
    heading: float | None = None
    # The stop's place in the check, which look-around photos share.
    index: int = 0


class PhotoTours:
    """The entry's photo tour: one at a time, ended by another command or unload.

    Another command stops a tour: cancelled before it finishes up, or kept
    from docking while it does. Unload cancels it either way, waits, and
    refuses any tour after it until a failed unload reopens the runner.
    """

    def __init__(self) -> None:
        self._closed = False
        self._active_tour: _Tour | None = None
        self._task: asyncio.Task[Any] | None = None
        self._finishing = False
        self._stop_requested = False
        self._cancelled = False
        # Whether a tour owns this runner, including its return trip.
        self.active = Store(False)

    @property
    def running(self) -> bool:
        return self.active.value

    @property
    def progress(self) -> dict[str, Any] | None:
        """Expose only confirmed saves and display labels for this active tour."""
        tour = self._active_tour
        if tour is None:
            return None
        return {
            "id": tour.album,
            "phase": tour.phase,
            "saved": tour.saved,
            "total": len(tour.shots),
            "current": tour.current,
            "next": tour.upcoming,
            "route": tour.route,
            "stops": tour.stop_states(),
        }

    def stop(self) -> None:
        """End the robot's tour before another command is sent.

        A tour already finishing up is not interrupted, but it no longer
        sends the robot to the dock.
        """
        task = self._task
        if task is None:
            return
        self._stop_requested = True
        if not self._finishing:
            self._cancelled = True
            task.cancel()

    async def async_shutdown(self) -> None:
        """End the running tour, sending the robot nothing, and wait for it."""
        self._closed = True
        task = self._task
        if task is None:
            return
        self._stop_requested = self._cancelled = True
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)

    def reopen(self) -> None:
        """Accept tours again after the entry failed to unload."""
        self._closed = False

    async def async_run(
        self,
        hass: HomeAssistant,
        entry: MaticConfigEntry,
        entity_id: str,
        stops: list[TourStop],
        *,
        full_resolution: bool = False,
        skip_cooldown: bool = False,
        question: str | None = None,
        ai_task_entity_id: str | None = None,
        route: str | None = None,
        route_id: str | None = None,
        context: Context | None = None,
    ) -> PhotoCheck:
        """Visit each stop in turn, photograph it, then dock.

        A ``matic_robot_photo_taken`` event is fired for each photo as soon as
        the robot has saved it, and one ``matic_robot_photo_check_finished``
        event ends every check that set off. A stop the robot can't reach or
        photograph is missed and the check goes on. The robot is sent to the
        dock after the last photo and after a failure when ownership is still
        confirmed. A check that ends early raises ``PhotoCheckFailed`` with the
        photos it took. ``route`` and ``route_id`` say which saved route the
        stops came from.
        """
        if self._closed:
            raise _error("photo_tour_stopped")
        if self._task is not None:
            raise _error("photo_tour_running")
        tour_question = _tour_question(hass, entry, question, ai_task_entity_id)
        task = asyncio.current_task()
        assert task is not None
        self._task = task
        self.active.set(True)
        try:
            tour = _Tour(
                hass,
                entry,
                entity_id,
                context,
                tour_question,
                full_resolution,
                self,
                _check_tour_start(entry, stops, skip_cooldown=skip_cooldown),
                deadline=monotonic() + MAX_TOUR_SECONDS,
                route=route,
                route_id=route_id,
            )
            self._active_tour = tour
            try:
                await tour.async_run()
            except asyncio.CancelledError:
                stopped = tour.ended(_error("photo_tour_stopped"))
                if self._cancelled and task.uncancel() == 0:
                    raise stopped from None
                raise
            except HomeAssistantError as err:
                raise tour.ended(err) from err
            except Exception:
                tour.announce_finished(_error("photo_tour_stopped"))
                raise
            tour.announce_finished()
            return tour.result
        finally:
            self._active_tour = None
            self._task = None
            self._finishing = self._stop_requested = self._cancelled = False
            self.active.set(False)

    def begin_finishing(self) -> None:
        """Keep the tour running from here on when another command stops it."""
        self._finishing = True

    @property
    def stop_requested(self) -> bool:
        """Return whether a command or unload has stopped the tour."""
        return self._stop_requested


async def async_run_photo_tour(
    hass: HomeAssistant,
    entry: MaticConfigEntry,
    entity_id: str,
    stops: list[TourStop],
    **options: Any,
) -> PhotoCheck:
    """Run a tour on the entry's runner, which unload stops."""
    return await entry.runtime_data.photo_tours.async_run(
        hass, entry, entity_id, stops, **options
    )


@dataclass(frozen=True, slots=True)
class _TourQuestion:
    """The question an AI task answers about each photo of a tour."""

    text: str
    ai_task_entity_id: str
    attachment_generation: int


@dataclass(slots=True)
class _Seen:
    """What the check has seen on its way that decides whether it goes on."""

    # When each snap that has no photo yet was sent.
    unanswered: list[datetime] = field(default_factory=list)
    # It was off its dock, so one that charges again was sent home.
    set_out: bool = False


@dataclass(slots=True)
class _Tour:
    """One running tour: where it is allowed to go and where it has been."""

    hass: HomeAssistant
    entry: MaticConfigEntry
    entity_id: str
    context: Context | None
    question: _TourQuestion | None
    full_resolution: bool
    runner: PhotoTours
    shots: list[_Shot]
    deadline: float
    route: str | None = None
    route_id: str | None = None
    album: str = field(default_factory=lambda: uuid4().hex)
    # The area the robot reported when the check set off.
    origin: str | None = None
    # The area the robot reported at each stop it reached.
    arrivals: list[str] = field(default_factory=list)
    seen: _Seen = field(default_factory=_Seen)
    photos: list[dict[str, Any]] = field(default_factory=list)
    # By the stop's index.
    missed: dict[int, MissedStop] = field(default_factory=dict)
    taken: dict[int, list[str]] = field(default_factory=dict)

    phase: str = "preparing"
    started: bool = False
    saved: int = 0
    # The shot being taken; every one before it is saved or missed.
    position: int = 0
    current: str | None = None
    upcoming: str | None = None

    def _label(self, shot: _Shot) -> str:
        if shot.viewpoint is not None:
            return shot.viewpoint.name
        return _room_area_name(self.entry, shot.room)

    @property
    def result(self) -> PhotoCheck:
        return PhotoCheck(self.photos, list(self.missed.values()))

    def stop_states(self) -> list[dict[str, Any]]:
        """Name each stop and say whether its photos are saved, for Matic Map."""
        labels = {shot.index: self._label(shot) for shot in self.shots}
        left = [shot.index for shot in self.shots[self.position :]]
        now = left[0] if left and self.phase in {"visiting", "analyzing"} else None

        def state(index: int) -> str:
            if index in self.missed:
                return "missed"
            if index == now:
                return "now"
            return "waiting" if index in left else "saved"

        return [
            {
                "name": name,
                "state": state(index),
                "photos": list(self.taken.get(index, ())),
            }
            for index, name in labels.items()
        ]

    def ended(self, err: HomeAssistantError) -> PhotoCheckFailed:
        """Announce that the check ended early and return the error to raise."""
        self.announce_finished(err)
        return PhotoCheckFailed(err, self.result)

    def announce_finished(self, err: HomeAssistantError | None = None) -> None:
        """Tell automations what a check that set off brought back."""
        if not self.started:
            return
        self.hass.bus.async_fire(
            PHOTO_CHECK_FINISHED_EVENT,
            finished_event(self.entity_id, self.route, self.result, err),
            context=self.context,
        )

    async def async_visit(self, shot: _Shot) -> None:
        """Send the robot to one stop, photograph it and announce the photo."""
        entry = self.entry
        _assert_photos_allowed(entry, [shot.room])
        try:
            async with self.operation_timeout():
                await _async_check_schedule(entry)
                photo = await _async_photograph(
                    self.hass,
                    entry,
                    self.entity_id,
                    shot,
                    self.arrivals,
                    self.album,
                    self.seen,
                )
                self.saved += 1
                await self._async_file(shot, photo)
                result = self._announce(shot, photo)
                if self.question is not None:
                    self.phase = "analyzing"
                    await self._async_answer(result, shot, self.question)
        except TimeoutError as err:
            raise _error("photo_tour_timeout") from err

    async def _async_file(self, shot: _Shot, photo: PhotoRecord) -> None:
        """Keep which stop of which route the photo shows."""
        taken = self.taken.setdefault(shot.index, [])
        check = CheckShot(
            self._label(shot), shot.index, len(taken), self.route, self.route_id
        )
        taken.append(photo.photo_id)
        await self.entry.runtime_data.photos.async_file_check(photo.photo_id, check)

    def _announce(self, shot: _Shot, photo: PhotoRecord) -> dict[str, Any]:
        """Keep a saved photo for the caller and fire its event."""
        entry_id = self.entry.entry_id
        result: dict[str, Any] = {
            **_stop_fields(self.entry, shot),
            "photo_id": photo.photo_id,
            "captured_at": photo.captured_at.isoformat(),
            "url": (
                photo_url(entry_id, photo.photo_id)
                if self.full_resolution
                else photo_preview_url(entry_id, photo.photo_id)
            ),
            "preview_url": photo_preview_url(entry_id, photo.photo_id),
            "map_url": photo_map_url(entry_id, photo.photo_id),
        }
        self.photos.append(result)
        self.hass.bus.async_fire(
            PHOTO_TAKEN_EVENT,
            {ATTR_ENTITY_ID: self.entity_id, **result},
            context=self.context,
        )
        return result

    async def _async_answer(
        self, result: dict[str, Any], shot: _Shot, question: _TourQuestion
    ) -> None:
        """Add the AI task's answer to a photo, or why there is none.

        The photo is already saved, so a failed answer doesn't end the check.
        """
        photo_id = result["photo_id"]
        try:
            result["analysis"] = await async_answer_about_photo(
                self.hass,
                self.entry,
                photo_id,
                await _async_image(self.entry, photo_id, self._label(shot)),
                question.text,
                question.ai_task_entity_id,
                self.context,
                attachment_generation=question.attachment_generation,
            )
        except HomeAssistantError as err:
            result["analysis_error"] = err.translation_key

    async def async_finish(self, *, failed: bool) -> None:
        """Dock the robot when the tour still owns it where it last parked.

        A command that stopped the tour decides where the robot goes. A dock
        that fails is reported only when nothing else failed first.
        """
        self.phase = "finishing"
        self.current = self.upcoming = None
        self.runner.begin_finishing()
        if not self.arrivals or self.runner.stop_requested:
            return
        can_dock = False
        try:
            async with asyncio.timeout(self._remaining("ownership check")):
                can_dock = await _async_still_parked(self.entry, self.arrivals[-1])
        except Exception:
            _LOGGER.exception("Could not verify Matic photo tour ownership")
        # A command can arrive while the ownership read is under way.
        if not can_dock or self.runner.stop_requested:
            return
        try:
            async with asyncio.timeout(self._remaining("docking")):
                self.phase = "requesting_dock"
                await self.hass.services.async_call(
                    VACUUM_DOMAIN,
                    SERVICE_RETURN_TO_BASE,
                    {ATTR_ENTITY_ID: self.entity_id},
                    blocking=True,
                    context=self.context,
                )
        except Exception as err:
            _LOGGER.exception("Could not safely finish Matic photo tour")
            if not failed:
                raise _error("photo_tour_dock_timeout") from err

    async def async_run(self) -> None:
        """Visit every shot, then finish up."""
        try:
            async with self.operation_timeout():
                await _async_check_schedule(self.entry)
        except TimeoutError as err:
            raise _error("photo_tour_timeout") from err
        _last_tour_started[self.entry.entry_id] = monotonic()
        self.started = True
        operational = self.entry.runtime_data.session.state.value.operational
        self.origin = operational.current_area
        try:
            for position, shot in enumerate(self.shots):
                self.position = position
                # The rest of a look-around can't be taken either.
                if shot.index in self.missed:
                    continue
                self.phase = "visiting"
                self.current = self._label(shot)
                following = self._following(shot)
                self.upcoming = self._label(following) if following else None
                try:
                    await self.async_visit(shot)
                except HomeAssistantError as err:
                    if err.translation_key not in _STOP_FAILURES:
                        raise
                    self.missed[shot.index] = MissedStop(
                        _stop_fields(self.entry, shot), err
                    )
                    # Asked after the last stop too: a robot parked in its room
                    # is the check's to dock.
                    if not await self._async_can_go_on(shot) and following:
                        raise
            self.position = len(self.shots)
            if self.missed and not self.photos:
                raise next(iter(self.missed.values())).error
        except BaseException:
            await self.async_finish(failed=True)
            raise
        await self.async_finish(failed=False)

    def _following(self, shot: _Shot) -> _Shot | None:
        """Return the first shot of the stop after this one."""
        return next((item for item in self.shots if item.index > shot.index), None)

    async def _async_can_go_on(self, missed: _Shot) -> bool:
        """Return whether the robot is still the check's to send after a miss.

        One that is still travelling, or parked anywhere the check didn't send
        it, may have been given another task.
        """
        try:
            state = await _async_state(self.entry.runtime_data.client)
        except HomeAssistantError:
            return False
        if arrived_at(state, _room_area_name(self.entry, missed.room)):
            # Parked in the room but off the viewpoint. An arrival names a room.
            assert state.current_area is not None
            self.arrivals.append(state.current_area)
            return True
        if not self.arrivals:
            gone_home = self.seen.set_out and state.is_charging
            return not gone_home and never_left(state, self.origin)
        return left_parked(state, self.arrivals[-1])

    def operation_timeout(self) -> asyncio.Timeout:
        """Bound a step so the tour keeps its reserve for docking."""
        return asyncio.timeout(
            max(0, self.deadline - CLEANUP_RESERVE_SECONDS - monotonic())
        )

    def _remaining(self, step: str) -> float:
        remaining = max(0, self.deadline - monotonic())
        if remaining == 0:
            raise TimeoutError(f"tour deadline exhausted before {step}")
        return remaining


def _tour_question(
    hass: HomeAssistant,
    entry: MaticConfigEntry,
    question: str | None,
    ai_task_entity_id: str | None,
) -> _TourQuestion | None:
    """Validate the optional AI question before the robot moves."""
    if question is None and ai_task_entity_id is None:
        return None
    if question is None or ai_task_entity_id is None:
        raise _error("photo_tour_ai_question_required")
    if not question.strip() or len(question) > 500:
        raise _error("photo_tour_ai_question_invalid")
    try:
        validate_ai_task_entity(hass, ai_task_entity_id)
    except HomeAssistantError:
        raise _error("photo_tour_ai_unavailable") from None
    try:
        generation = photo_attachment_source(hass).capture_entry_generation(
            entry.entry_id
        )
    except PhotoAttachmentUnavailable:
        raise _error("photo_tour_ai_unavailable") from None
    return _TourQuestion(question, ai_task_entity_id, generation)


def _check_tour_start(
    entry: MaticConfigEntry, stops: list[TourStop], *, skip_cooldown: bool
) -> list[_Shot]:
    """Return the tour's shots once privacy, the robot and the cooldown allow it."""
    check_photo_tour(entry, stops)
    shots = tour_shots(entry, stops)
    rooms = list(dict.fromkeys(shot.room for shot in shots))
    _assert_photos_allowed(entry, rooms)
    room_ids = _resolve_rooms(entry, rooms)
    if room_ids is None:
        raise _error("photo_tour_rooms_unavailable")
    forbidden = set(entry.options.get(CONF_PHOTO_NO_PHOTO_ROOMS, ()))
    current_ids = _current_room_ids(entry)
    if current_ids is None or not forbidden <= current_ids:
        raise _error("photo_tour_rooms_unavailable")
    if forbidden.intersection(room_ids):
        raise _error("photo_tour_room_blocked")
    operational = entry.runtime_data.session.state.value.operational
    if operational.cleaning or operational.paused or operational.returning:
        raise _error("photo_tour_robot_busy")
    battery = operational.battery_percentage
    if battery is not None and battery < MIN_BATTERY_PERCENT:
        raise _error("photo_tour_low_battery", battery=str(battery))
    wait = tour_wait_seconds(entry)
    if wait and not skip_cooldown:
        raise _error("photo_tour_cooldown", seconds=str(wait))
    return shots


def tour_wait_seconds(entry: MaticConfigEntry) -> int:
    """Remaining delay for a normal tour, shared with the Photos panel."""
    cooldown = max(
        0, int(entry.options.get(CONF_PHOTO_COOLDOWN_SECONDS, DEFAULT_COOLDOWN_SECONDS))
    )
    elapsed = monotonic() - _last_tour_started.get(entry.entry_id, -float("inf"))
    return max(1, int(cooldown - elapsed)) if elapsed < cooldown else 0


async def _async_photograph(
    hass: HomeAssistant,
    entry: MaticConfigEntry,
    entity_id: str,
    shot: _Shot,
    arrivals: list[str],
    album: str,
    seen: _Seen,
) -> PhotoRecord:
    client = entry.runtime_data.client
    robot = RobotControls(hass, entry, entity_id)
    photos = entry.runtime_data.photos
    state = await _async_state(client)
    _assert_photos_allowed(entry, [shot.room])
    if shot.stop.pose is not None:
        tour_shots(entry, [shot.stop])
    battery = state.battery_percentage
    if battery is None:
        raise _error("photo_tour_battery_unknown")
    if battery < MIN_BATTERY_PERCENT:
        raise _error("photo_tour_low_battery", battery=str(battery))
    # Between stops the tour leaves the robot parked where it took the last
    # photo. A robot that has moved since was given something else to do.
    if not free(state, arrivals):
        raise _error("photo_tour_robot_busy")
    # A parked robot shows it has set off only by leaving the parked state,
    # unless it is away from the viewpoint's spot or heading before it is sent.
    must_leave = parked(state) and (
        shot.viewpoint is None or _at_viewpoint(_pose(entry, shot.viewpoint), shot)
    )
    if robot.reachable:
        if shot.viewpoint is None:
            await robot.async_go_to_room(shot.room)
        else:
            await robot.async_go_to_viewpoint(shot.viewpoint, heading=shot.heading)
    room_area = _room_area_name(entry, shot.room)
    label = shot.viewpoint.name if shot.viewpoint is not None else room_area

    async def at_stop(candidate: RobotOperationalState) -> bool:
        seen.set_out |= not (parked(candidate) or candidate.is_charging)
        if not arrived_at(candidate, room_area):
            return False
        return shot.viewpoint is None or _at_viewpoint(
            _pose(entry, shot.viewpoint), shot
        )

    async def left(candidate: RobotOperationalState) -> bool:
        return not parked(candidate)

    if must_leave:
        await _async_wait_for(client, left, None, within=LEAVE_TIMEOUT_SECONDS)
    arrived = await _async_wait_for(
        client,
        at_stop,
        _error("photo_tour_no_arrival", room=label),
        within=ARRIVAL_TIMEOUT_SECONDS,
    )
    # _async_wait_for returns only after a known, matching room is reported.
    assert arrived is not None and arrived.current_area is not None
    arrivals.append(arrived.current_area)
    if shot.viewpoint is not None:
        await asyncio.sleep(SETTLE_SECONDS)
    # Read the collection first so an older photo the store hasn't seen yet
    # can't pass for the new one.
    try:
        await photos.async_read()
    except MaticError as err:
        raise _error("photo_tour_unreachable") from err
    _assert_photos_allowed(entry, [shot.room])
    await _async_check_schedule(entry)
    # The collection read and schedule refresh can both take long enough for
    # another command to move the robot or for its battery to fall.
    current = await _async_state(client)
    _assert_photos_allowed(entry, [shot.room])
    if shot.stop.pose is not None:
        tour_shots(entry, [shot.stop])
        if shot.viewpoint is None or not _at_viewpoint(
            _pose(entry, shot.viewpoint), shot
        ):
            raise _error("photo_tour_no_arrival", room=label)
    if current.battery_percentage is None:
        raise _error("photo_tour_battery_unknown")
    if current.battery_percentage < MIN_BATTERY_PERCENT:
        raise _error("photo_tour_low_battery", battery=str(current.battery_percentage))
    if not left_parked(current, arrivals[-1]):
        raise _error("photo_tour_robot_busy")
    before = {photo.photo_id for photo in photos.album(album)}
    seen.unanswered.append(dt_util.utcnow())
    if robot.reachable:
        # State read here can be newer than the state watch used for manual snaps.
        await robot.async_take_photo(album, verified_area=current.current_area)
    deadline = monotonic() + PHOTO_TIMEOUT_SECONDS
    while monotonic() < deadline:
        await asyncio.sleep(POLL_SECONDS)
        await photos.async_refresh()
        if shots := [
            photo
            for photo in photos.album(album)
            if photo.photo_id not in before and not _is_late(photo, seen.unanswered)
        ]:
            # The robot can be redirected while its photo is being saved.
            # Check the room again before returning a label for that image.
            if not left_parked(await _async_state(client), arrivals[-1]):
                raise _error("photo_tour_robot_busy")
            seen.unanswered.clear()
            return shots[-1]
    raise _error("photo_tour_no_photo", room=label)


def _is_late(photo: PhotoRecord, unanswered: list[datetime]) -> bool:
    """Return whether a photo answers an earlier stop's snap, not the last one.

    Halfway between the two snaps leaves the most room for the robot's clock.
    """
    if len(unanswered) < 2:
        return False
    earlier, latest = unanswered[-2:]
    return photo.captured_at < earlier + (latest - earlier) / 2


async def _async_image(entry: MaticConfigEntry, photo_id: str, room: str) -> bytes:
    image = await entry.runtime_data.photos.async_image(photo_id)
    if image is None:
        raise _error("photo_tour_no_photo", room=room)
    return image


async def _async_wait_for(
    client: Any,
    condition: Callable[[RobotOperationalState], Awaitable[bool]],
    timeout_error: HomeAssistantError | None,
    *,
    within: float,
) -> RobotOperationalState | None:
    """Poll the robot until ``condition`` holds and return that state.

    Without ``timeout_error`` a timeout is accepted silently.
    """
    deadline = monotonic() + within
    while monotonic() < deadline:
        await asyncio.sleep(POLL_SECONDS)
        state = await _async_state(client)
        if await condition(state):
            return state
    if timeout_error is not None:
        raise timeout_error
    return None


def check_photo_tour(entry: MaticConfigEntry, stops: list[TourStop]) -> None:
    """Refuse stops this robot cannot photograph, before any robot moves."""
    # Opt-in and privacy come before any viewpoint or zone check.
    _assert_photos_allowed(entry, [])
    tour_shots(entry, stops)


def tour_shots(entry: MaticConfigEntry, stops: list[TourStop]) -> list[_Shot]:
    """Expand stops into photos, refusing unknown or other-floor viewpoints."""
    floor_plan = entry.runtime_data.session.floor.value
    shots: list[_Shot] = []
    for index, stop in enumerate(stops):
        if stop.pose is not None:
            pose = stop.pose
            if (
                not stop.room
                or floor_plan is None
                or map_session_key(entry.runtime_data) != pose["map_session_key"]
                or not all(math.isfinite(pose[k]) for k in ("x", "y", "heading"))
            ):
                raise _error("photo_tour_rooms_unavailable")
            room = room_at(floor_plan, (pose["x"], pose["y"]))
            if room is None or room.id != stop.room:
                raise _error(
                    "photo_tour_viewpoint_room_gone",
                    viewpoint=_room_area_name(entry, stop.room),
                )
            viewpoint = Viewpoint(
                "",
                room.name,
                floor_plan.mission_id,
                pose["x"],
                pose["y"],
                pose["heading"],
                room.id,
            )
        elif stop.viewpoint is None:
            assert stop.room is not None
            shots.append(_Shot(stop, stop.room, index=index))
            continue
        else:
            viewpoint = entry.runtime_data.viewpoints.find(stop.viewpoint)
        if floor_plan is None or floor_plan.mission_id != viewpoint.mission_id:
            raise _error("viewpoint_other_floor", viewpoint=viewpoint.name)
        # Rooms can be redrawn or removed after a viewpoint is saved.
        room = room_at(floor_plan, (viewpoint.x, viewpoint.y))
        if room is None or room.id != viewpoint.room_id:
            raise _error("photo_tour_viewpoint_room_gone", viewpoint=viewpoint.name)
        # A no-go zone drawn in the app since the viewpoint was saved counts.
        zones = readable_zones(entry)
        if zones is None:
            raise _error("photo_tour_zones_unavailable")
        if near_no_go_zone(zones, viewpoint.mission_id, (viewpoint.x, viewpoint.y)):
            raise _error("photo_tour_viewpoint_in_no_go_zone", viewpoint=viewpoint.name)
        shots.extend(
            _Shot(
                stop,
                viewpoint.room_id,
                viewpoint,
                math.remainder(
                    viewpoint.heading + turn * math.tau / stop.look_around, math.tau
                ),
                index,
            )
            for turn in range(stop.look_around)
        )
    return shots


def _stop_fields(entry: MaticConfigEntry, shot: _Shot) -> dict[str, Any]:
    if shot.viewpoint is None or shot.heading is None:
        return {"room": _room_area_name(entry, shot.room)}
    return {
        "viewpoint": shot.viewpoint.name,
        "room": _room_area_name(entry, shot.room),
        "heading": round(math.degrees(shot.heading), 1),
    }


def _pose(entry: MaticConfigEntry, viewpoint: Viewpoint) -> RobotPose | None:
    """Return the newest pose the robot pushed on the viewpoint's map."""
    return entry.runtime_data.session.poses.value.get(viewpoint.mission_id)


def _at_viewpoint(pose: RobotPose | None, shot: _Shot) -> bool:
    """Return whether the robot stands on the viewpoint, facing the shot's way.

    A pose without a heading still counts: the robot reports no rotation
    while it is on the dock or its rotation is ambiguous.
    """
    viewpoint = shot.viewpoint
    if pose is None or viewpoint is None or shot.heading is None:
        return False
    if math.hypot(pose.x - viewpoint.x, pose.y - viewpoint.y) > (
        ARRIVAL_DISTANCE_METERS
    ):
        return False
    return (
        pose.heading is None
        or abs(math.remainder(pose.heading - shot.heading, math.tau))
        <= ARRIVAL_HEADING_RADIANS
    )


async def _async_state(client: Any) -> RobotOperationalState:
    try:
        state: RobotOperationalState = await client.async_get_state()
    except MaticError as err:
        raise _error("photo_tour_unreachable") from err
    return state


def _room_area_name(entry: MaticConfigEntry, identifier: str) -> str:
    """Resolve a room ID to the mapped name that robot state reports."""
    floor_plan = entry.runtime_data.session.floor.value
    if floor_plan is None or not entry.runtime_data.slam_map.floor_plan_is_current(
        floor_plan
    ):
        return identifier
    try:
        _room_id, name = resolve_room_reference(
            identifier, {room.id: room.name for room in floor_plan.rooms}
        )
    except ValueError:
        # Let go_to_room return its established unknown/ambiguous-room error.
        return identifier
    return name


def _resolve_rooms(entry: MaticConfigEntry, rooms: list[str]) -> set[str] | None:
    """Resolve requested rooms using the current coherent floor plan."""
    floor_plan = entry.runtime_data.session.floor.value
    if floor_plan is None or not entry.runtime_data.slam_map.floor_plan_is_current(
        floor_plan
    ):
        return None
    room_names = {room.id: room.name for room in floor_plan.rooms}
    resolved: set[str] = set()
    for room in rooms:
        try:
            room_id, _name = resolve_room_reference(room, room_names)
        except ValueError as err:
            raise _error("photo_tour_room_unknown", room=room) from err
        resolved.add(room_id)
    return resolved


def _current_room_ids(entry: MaticConfigEntry) -> set[str] | None:
    """Return IDs from the coherent active map, or None when it is stale."""
    floor_plan = entry.runtime_data.session.floor.value
    if floor_plan is None or not entry.runtime_data.slam_map.floor_plan_is_current(
        floor_plan
    ):
        return None
    return {room.id for room in floor_plan.rooms}


def _assert_photos_allowed(entry: MaticConfigEntry, rooms: list[str]) -> None:
    """Recheck opt-in and room privacy before dispatch and before each snap."""
    if not entry.options.get(CONF_PHOTO_ALLOW_UNATTENDED, False):
        raise _error("photo_tour_not_opted_in")
    current_ids = _current_room_ids(entry)
    if current_ids is None:
        raise _error("photo_tour_rooms_unavailable")
    forbidden = set(entry.options.get(CONF_PHOTO_NO_PHOTO_ROOMS, ()))
    if not forbidden <= current_ids:
        raise _error("photo_tour_rooms_unavailable")
    if rooms:
        room_ids = _resolve_rooms(entry, rooms)
        if room_ids is None:
            raise _error("photo_tour_rooms_unavailable")
        if forbidden.intersection(room_ids):
            raise _error("photo_tour_room_blocked")


async def _async_check_schedule(entry: MaticConfigEntry) -> None:
    """Refresh native schedules before each leg and refuse stale schedule data."""
    session = entry.runtime_data.session
    try:
        async with asyncio.timeout(30):
            await session.heartbeat.async_request_refresh()
    except Exception as err:
        raise _error("photo_tour_schedule_conflict") from err
    if session.error.value is not None:
        raise _error("photo_tour_schedule_conflict")
    if _schedule_conflict(entry, dt_util.now()):
        raise _error("photo_tour_schedule_conflict")


def _schedule_conflict(entry: MaticConfigEntry, now: Any) -> bool:
    """Block a tour whose bounded run overlaps an enabled native schedule."""
    session = entry.runtime_data.session
    begin = now - SCHEDULE_GUARD_BEFORE
    end = now + timedelta(seconds=MAX_TOUR_SECONDS) + SCHEDULE_GUARD_BEFORE
    return bool(
        schedule_occurrences(session.telemetry.value, session.floor.value, begin, end)
    )


async def _async_still_parked(entry: MaticConfigEntry, area: str) -> bool:
    """Return whether the robot is still where the tour left it.

    Only then is docking safe: a robot that moved, or can't be read, may have
    started something that docking would stop. A robot left parked docks on
    its own after its ten-minute countdown.
    """
    try:
        state: RobotOperationalState = await entry.runtime_data.client.async_get_state()
    except MaticError:
        return False
    return left_parked(state, area)


def _error(key: str, **placeholders: str) -> HomeAssistantError:
    return HomeAssistantError(
        key,
        translation_domain=DOMAIN,
        translation_key=key,
        translation_placeholders=placeholders or None,
    )
