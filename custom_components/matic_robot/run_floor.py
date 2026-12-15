"""Keep native cleaning independent of brief gaps in HA's map streams."""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Sequence
from contextlib import ExitStack
from dataclasses import dataclass
from typing import TYPE_CHECKING

from .client import FloorPlan, RobotActivity
from .managed_run import async_unless_cancelled, validation_error
from .plan_model import CleaningRoom, plan_floor_token
from .robot_port import RobotPort
from .room_coherence import room_completion_names_are_current

if TYPE_CHECKING:
    from . import MaticConfigEntry

# Allow a full candidate classification and fresh snapshots. Never extend a
# running mission's timeout or retry a command while waiting for map evidence.
FLOOR_RECOVERY_SECONDS = 20.0


@dataclass(frozen=True, slots=True)
class RunFloor:
    """Bind completion and new dispatches to the original floor and rooms."""

    entry: MaticConfigEntry
    token: str
    rooms: Sequence[CleaningRoom]

    def _matching_floor(self) -> FloorPlan | None:
        floor: FloorPlan | None = self.entry.runtime_data.session.floor.value
        if (
            floor is None
            or plan_floor_token(floor) != self.token
            or not room_completion_names_are_current(floor, self.rooms)
        ):
            return None
        return floor

    def __call__(self) -> bool:
        floor = self._matching_floor()
        return (
            floor is not None
            and self.entry.runtime_data.slam_map.floor_plan_is_current(floor)
        )

    def awaiting_layers(self) -> bool:
        """Only wait when the original floor is still selected on both sides."""
        floor = self._matching_floor()
        store = self.entry.runtime_data.slam_map
        identity = store.mission_identity
        return (
            floor is not None
            and identity is not None
            and identity.matches_floor_plan(floor)
            and not store.live_session_verified
        )

    async def wait_for_layers(self, handoff: RobotPort | None) -> None:
        runtime = self.entry.runtime_data
        changed = asyncio.Event()
        with ExitStack() as listeners:
            listeners.callback(runtime.slam_map.async_add_listener(changed.set))
            listeners.callback(runtime.session.floor.subscribe(changed.set))
            if handoff is not None:
                listeners.callback(handoff.subscribe(changed.set))
            try:
                async with asyncio.timeout(FLOOR_RECOVERY_SECONDS):
                    while True:
                        changed.clear()
                        if handoff is not None:
                            state = handoff.observed()
                            if (
                                state is not None
                                and state.activity is RobotActivity.ERROR
                            ):
                                raise validation_error(
                                    "The selected Matic robot reported an error",
                                    "robot_error",
                                )
                        if not self.awaiting_layers():
                            return
                        await changed.wait()
            except TimeoutError:
                # The original synchronous guards still decide whether to credit.
                return


async def async_wait_for_run_floor(
    guard: Callable[[], bool] | None,
    cancel_event: asyncio.Event | None,
    *,
    handoff: RobotPort | None = None,
) -> None:
    """Allow map recovery only at a native boundary, never for a new run."""
    if not isinstance(guard, RunFloor) or guard():
        return
    if guard.awaiting_layers():
        await async_unless_cancelled(guard.wait_for_layers(handoff), cancel_event)
    if handoff is not None and not guard():
        raise validation_error(
            "The robot's room map is unavailable", "room_plan_unavailable"
        )
