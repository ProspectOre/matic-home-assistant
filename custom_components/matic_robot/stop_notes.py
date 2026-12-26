"""A small file that remembers a sent Stop until the plan file is saved.

A Stop goes to the robot while the plan file, which can take seconds to write,
is still being saved. Home Assistant can go down in between. This file is
written as soon as the Stop is sent, so the next start still knows that the
run was stopped and does not carry it on.
"""

from __future__ import annotations

import logging
from datetime import timedelta
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util import dt as dt_util

from . import plan_storage
from .const import DOMAIN
from .native_history import OEM_STOP_FENCE_SECONDS
from .plan_records import stored_last_run
from .raising_store import RaisingStore

_LOGGER = logging.getLogger(__name__)


class StopNotes:
    """The latest Stop sent to a run, by robot."""

    def __init__(self, hass: HomeAssistant) -> None:
        self._store = RaisingStore(
            hass, 1, f"{DOMAIN}.stops", private=True, atomic_writes=True
        )
        self._notes: dict[str, Any] = {}

    async def async_load(self) -> None:
        """Read the notes the last session left."""
        self._notes = await self._store.async_load() or {}

    async def async_note(self, serial_number: str, run_id: str) -> None:
        """Remember that a Stop was sent to this run."""
        self._notes[serial_number] = {
            "run_id": run_id,
            "sent_at": dt_util.utcnow().isoformat(),
        }
        await self._async_save()

    async def async_remove(self, serial_number: str) -> None:
        """Forget a removed robot."""
        if self._notes.pop(serial_number, None) is not None:
            await self._async_save()

    async def _async_save(self) -> None:
        try:
            await self._store.async_save(self._notes)
        except HomeAssistantError:
            # The plan file holds the Stop too, and its save reports a failure.
            _LOGGER.debug("Could not save the note of a sent Stop")

    def restore(self, serial_number: str, robot: dict[str, Any]) -> bool:
        """Mark a loaded run as stopped if only the note says so."""
        note = self._notes.get(serial_number)
        run = stored_last_run(robot)
        if (
            not isinstance(note, dict)
            or run is None
            or not run.running
            or run.checkpoint is None
            or run.run_id != note.get("run_id")
            or run.checkpoint.stop_intent == "immediate"
            or (sent := dt_util.parse_datetime(str(note.get("sent_at")))) is None
        ):
            return False
        stored = robot["last_run"]
        stored["stop_intent"] = "immediate"
        stored["recovery_checkpoint"]["stop_intent"] = "immediate"
        stored.pop("smart_stop_target", None)
        robot[plan_storage.STOP_FENCE_EXPIRES_AT] = (
            sent + timedelta(seconds=OEM_STOP_FENCE_SECONDS)
        ).isoformat()
        robot[plan_storage.STOP_FENCE_RUN_ID] = run.run_id
        return True
