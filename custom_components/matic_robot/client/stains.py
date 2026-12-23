"""Stain cleans: one drawn circle, cleaned as a dry or wet stain."""

from __future__ import annotations

from collections.abc import Callable
from uuid import UUID

from .commands import StainKind, encode_stain_command
from .hermes_commands import HermesCommands
from .models import FloorPlan


class StainCleans(HermesCommands):
    """The stain clean of one robot session."""

    async def async_start_stain_clean(
        self,
        floor_plan: FloorPlan,
        circle: tuple[float, float, float],
        kind: StainKind,
        *,
        session_id: UUID,
        require_current: Callable[[], None],
    ) -> None:
        """Start a stain clean once the robot is seen to hold no other task."""
        payload = encode_stain_command(
            mission_id=floor_plan.mission_id,
            circle=circle,
            kind=kind,
            session_id=session_id,
        )
        await self._async_require_idle_native_session()
        require_current()
        await self._connection._async_send_user_payload(
            payload, command_name="START_STAIN_CLEAN"
        )
