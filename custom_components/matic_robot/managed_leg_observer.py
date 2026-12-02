"""Ordered, bounded observations for one native robot leg."""

from __future__ import annotations

import asyncio
from collections.abc import Sequence

from homeassistant.core import callback

from .client import RobotActivity, RobotOperationalState
from .managed_run import (
    PlanCancelledError,
    RoomInterruptedError,
    RoomRunOutcome,
    validation_error,
)
from .native_completion import native_room_key
from .plan_model import CleaningRoom
from .robot_port import RobotPort

HOME = frozenset({RobotActivity.DOCKED, RobotActivity.CHARGING})


def area_matches_room(value: object, room: CleaningRoom) -> bool:
    """Match decoded current/previous area text to the commanded room."""
    if not isinstance(value, str):
        return False
    normalized = native_room_key(value)
    return normalized in {native_room_key(room.room_id), native_room_key(room.name)}


class LegOutcomeObserver:
    """Own ordered, bounded observations for one native leg of one or more rooms."""

    def __init__(
        self,
        robot: RobotPort,
        rooms: Sequence[CleaningRoom],
        initial_room: CleaningRoom,
        *,
        initial_observed: bool,
        classify_current: bool = True,
        suppress_pause: bool = False,
        initial_suspended: bool = False,
    ) -> None:
        self._rooms = tuple(rooms)
        self._queue: asyncio.Queue[
            tuple[
                tuple[RoomRunOutcome, CleaningRoom | None] | BaseException,
                asyncio.Event | None,
            ]
        ] = asyncio.Queue(maxsize=max(4, len(self._rooms) * 2 + 2))
        self._active_room = initial_room
        self._observed_any = initial_observed
        self._terminal_pending = False
        self._suppress_pause = suppress_pause or initial_suspended
        self._pause_open = self._suppress_pause
        # One suspension write owns a native pause episode: a low-charge
        # RETURNING after PAUSED, before the room reports CLEANING, must not
        # enqueue a second outcome carrying the same resume event.
        self._pause_episode_handled = self._suppress_pause
        self.resume_event = asyncio.Event()
        self._active_pause_resume_event = (
            self.resume_event if self._pause_open else None
        )
        self._suppress_initial_suspend_state = initial_suspended
        self._overflowed = False
        self._fault: BaseException | None = None
        self._closed = False
        self._robot = robot
        self._remove_listener = robot.subscribe(self._state_changed)
        if classify_current:
            self._classify(robot.observed())

    @callback
    def _state_changed(self) -> None:
        self._classify(self._robot.observed())

    def _enqueue(
        self,
        outcome: tuple[RoomRunOutcome, CleaningRoom | None] | BaseException,
        resume_event: asyncio.Event | None = None,
    ) -> None:
        if self._closed or self._overflowed:
            return
        try:
            self._queue.put_nowait((outcome, resume_event))
        except asyncio.QueueFull:
            # Losing one of the finite physical room transitions would make
            # both the active-room display and Finish current room ambiguous.
            self._overflowed = True

    def _classify(self, state: RobotOperationalState | None) -> None:
        if self._closed or self._fault is not None or state is None:
            return
        activity = state.activity
        if activity in {RobotActivity.CLEANING, RobotActivity.PAUSED}:
            current_area = state.current_area
            matched = next(
                (room for room in self._rooms if area_matches_room(current_area, room)),
                None,
            )
            if matched is not None:
                self._observed_any = True
                if (
                    matched.room_id != self._active_room.room_id
                    and activity is RobotActivity.CLEANING
                ):
                    self._active_room = matched
                    self._enqueue((RoomRunOutcome.ROOM_CHANGED, matched))
        if activity is RobotActivity.CLEANING and matched is None:
            # Raw activity is not evidence that this leg resumed. Keep the
            # current pause episode open until a target-room state arrives.
            return
        if activity is RobotActivity.PAUSED:
            self._terminal_pending = False
            if not self._pause_open:
                self._pause_open = True
                self._active_pause_resume_event = asyncio.Event()
            if not self._suppress_pause and not self._pause_episode_handled:
                self._pause_episode_handled = True
                self._enqueue(
                    (RoomRunOutcome.PAUSED, None),
                    self._active_pause_resume_event,
                )
            return
        if activity is RobotActivity.CLEANING:
            self._terminal_pending = False
            if self._pause_open:
                if self._active_pause_resume_event is not None:
                    self._active_pause_resume_event.set()
                self._suppress_pause = False
                self._pause_open = False
            self._pause_episode_handled = False
            self._suppress_initial_suspend_state = False
            return
        if activity is RobotActivity.ERROR:
            self._terminal_pending = True
            self._fault = validation_error(
                "The selected Matic robot reported an error", "robot_error"
            )
            # A verified robot fault supersedes queued ordinary outcomes and
            # queue overflow. Preserve one authoritative first fault.
            while not self._queue.empty():
                self._queue.get_nowait()
            self._overflowed = False
            self._queue.put_nowait((self._fault, None))
        elif activity is RobotActivity.RETURNING:
            if not self._terminal_pending:
                self._terminal_pending = True
                low_charge = state.low_charge
                if self._suppress_initial_suspend_state:
                    self._suppress_initial_suspend_state = False
                    if low_charge:
                        return
                if low_charge:
                    if not self._pause_open:
                        self._pause_open = True
                        self._active_pause_resume_event = asyncio.Event()
                if not low_charge or not self._pause_episode_handled:
                    if low_charge:
                        self._pause_episode_handled = True
                    self._enqueue(
                        (
                            RoomRunOutcome.SUSPENDED
                            if low_charge
                            else (
                                RoomRunOutcome.HANDOFF_CANDIDATE
                                if self._observed_any
                                else RoomRunOutcome.INTERRUPTED
                            ),
                            None,
                        ),
                        self._active_pause_resume_event if low_charge else None,
                    )
        elif activity is RobotActivity.READY:
            if not self._terminal_pending:
                self._terminal_pending = True
                self._enqueue((RoomRunOutcome.STOPPED_IN_PLACE, None))
        elif activity in HOME and not self._terminal_pending:
            self._terminal_pending = True
            if self._suppress_initial_suspend_state:
                self._suppress_initial_suspend_state = False
                return
            self._enqueue(
                (
                    RoomRunOutcome.HANDOFF_CANDIDATE
                    if self._observed_any
                    else RoomRunOutcome.INTERRUPTED,
                    None,
                )
            )

    def resume_after_initial_pause(self) -> None:
        self._suppress_pause = False

    async def next(
        self, cancel_event: asyncio.Event | None = None
    ) -> tuple[RoomRunOutcome, CleaningRoom | None]:
        if cancel_event is not None and cancel_event.is_set():
            raise PlanCancelledError
        item: tuple[
            tuple[RoomRunOutcome, CleaningRoom | None] | BaseException,
            asyncio.Event | None,
        ]
        if self._fault is not None:
            raise self._fault
        if self._overflowed:
            raise RoomInterruptedError(
                "Room observations exceeded the bounded leg queue"
            )
        if cancel_event is None:
            item = await self._queue.get()
        else:
            observation = asyncio.create_task(self._queue.get())
            cancelled = asyncio.create_task(cancel_event.wait())
            try:
                done, _pending = await asyncio.wait(
                    {observation, cancelled},
                    return_when=asyncio.FIRST_COMPLETED,
                )
                if cancelled in done and cancelled.result():
                    raise PlanCancelledError
                item = observation.result()
            finally:
                observation.cancel()
                cancelled.cancel()
                await asyncio.gather(observation, cancelled, return_exceptions=True)
            if cancel_event.is_set():
                raise PlanCancelledError
        if self._fault is not None:
            item = (self._fault, None)
        outcome, resume_event = item
        if isinstance(outcome, BaseException):
            raise outcome
        if (
            outcome[0] in {RoomRunOutcome.PAUSED, RoomRunOutcome.SUSPENDED}
            and resume_event is not None
        ):
            self.resume_event = resume_event
        return outcome

    def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        self._remove_listener()
