"""Read the latest native pose when an active robot's pose stream goes quiet."""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta
from time import monotonic
from typing import TYPE_CHECKING

from homeassistant.core import CALLBACK_TYPE
from homeassistant.helpers.event import async_track_time_interval

from .client import (
    MaticError,
    pose_observation_age_seconds,
    resolve_robot_map_position,
)

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from .client import FloorPlan, RobotPose
    from .session import RobotSession

# Probe only after the live stream has not supplied a recent usable observation.
# An unchanged robot observation cannot reset the map's existing five-second age.
_PROBE_INTERVAL = timedelta(seconds=2)
_PROBE_TIMEOUT = 2
_RECENT_SECONDS = 2.5
_RETRY_SECONDS = 6


class PoseRecovery:
    """Keep the pose stream primary and bound reads while the robot is moving."""

    def __init__(
        self,
        session: RobotSession,
        on_pose: Callable[[RobotPose], Awaitable[None]],
    ) -> None:
        self._session = session
        self._on_pose = on_pose
        self._cancel: CALLBACK_TYPE | None = None
        self._running = False
        self._retry_after = 0.0

    def start(self) -> None:
        """Watch the age of the current floor's observation."""
        self._cancel = async_track_time_interval(
            self._session.hass, self._async_probe, _PROBE_INTERVAL
        )

    def stop(self) -> None:
        """Stop new reads and reject any reply still in flight."""
        if self._cancel is not None:
            self._cancel()
            self._cancel = None

    def _active_floor(self) -> FloorPlan | None:
        s = self._session
        op = s.state.value.operational
        if (
            self._cancel is None
            or s.error.value is not None
            or not s.client.connected
            or op.paused
            or not (op.cleaning or op.returning)
        ):
            return None
        return s.floor.value

    async def _async_probe(self, _now: datetime) -> None:
        if self._running or (floor := self._active_floor()) is None:
            return
        previous = self._session.pose_on(floor)
        age = pose_observation_age_seconds(previous)
        if (
            age is not None
            and age < _RECENT_SECONDS
            and resolve_robot_map_position(floor, previous, None) is not None
        ):
            self._retry_after = 0.0
            return
        if monotonic() < self._retry_after:
            return
        self._running = True
        fresh = False
        try:
            async with asyncio.timeout(_PROBE_TIMEOUT):
                pose = await self._session.client.async_get_latest_pose(
                    floor.mission_id
                )
            # A push or a floor/state transition can land while the read is in flight.
            if (
                self._active_floor() == floor
                and pose is not None
                and resolve_robot_map_position(floor, pose, None) is not None
            ):
                fresh = age is None or (pose.observed_at or 0) > (
                    previous.observed_at or 0 if previous is not None else 0
                )
                if fresh:
                    await self._on_pose(pose)
        except TimeoutError, MaticError:
            # A pose read cannot change robot reachability or command ownership.
            pass
        finally:
            self._running = False
            self._retry_after = 0.0 if fresh else monotonic() + _RETRY_SECONDS
