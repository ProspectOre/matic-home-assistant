"""Bind temporary quiet hours to one validated motion handoff."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import AsyncExitStack, asynccontextmanager
from dataclasses import replace
from typing import TYPE_CHECKING

from .client import MaticError
from .managed_run import validation_error
from .plan_model import PlanLeg

if TYPE_CHECKING:
    from .managed_executor import PlanRun


@asynccontextmanager
async def tiptoe_leg(run: PlanRun, leg: PlanLeg) -> AsyncIterator[None]:
    """Enter after the native boundary checks and restore before the next leg."""
    if not isinstance(leg, list) or not any(
        room.room_id in run.tiptoe_rooms() for room in leg
    ):
        yield
        return
    port = run.robot
    schedule = port.tiptoe
    if schedule is None or len(leg) != 1:
        raise validation_error("Tiptoe is unavailable", "tiptoe_unavailable")
    stack = AsyncExitStack()

    def guard() -> None:
        run.raise_if_cancelled()
        if run.floor_is_current and not run.floor_is_current():
            raise validation_error("Check the robot's floor", "tiptoe_unavailable")

    async def prepare(identity: bytes, *, recovering: bool = False) -> None:
        async def verify() -> None:
            guard()
            # Recovery can resume an owned active task. Only a new leg needs
            # an idle robot at every temporary schedule write.
            if recovering:
                if await port.session_identity() != identity:
                    raise MaticError("The robot's mission changed")
            elif not await port.still_idle(identity):
                raise MaticError("The robot is not confirmed idle")
            guard()

        try:
            # A refused start on the return leg can re-enter after docking.
            # Finish the prior override before acquiring the same lock again.
            await stack.aclose()
            await verify()
            await stack.enter_async_context(
                schedule.room(
                    port.time_zone,
                    guard,
                    verify,
                    budget=run.call.data["start_timeout"]
                    + run.call.data["completion_timeout"],
                )
            )
        except MaticError as err:
            raise validation_error(
                "Check Tiptoe in Robot settings", "tiptoe_unavailable"
            ) from err

    try:
        run.robot = replace(port, before_room=prepare)
        async with stack:
            if run.recovered_dispatch is not None:
                owned = run.recovered_dispatch.native_identity
                if not owned:
                    raise validation_error(
                        "Cannot verify the current mission", "tiptoe_unavailable"
                    )
                await prepare(owned, recovering=True)
            yield
    finally:
        run.robot = port
