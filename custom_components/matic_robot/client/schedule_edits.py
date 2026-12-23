"""Turn the robot's own cleaning schedules on or off, or remove them.

The robot names a schedule in ``edit_schedule`` by the key its
``schedule_events`` entry already has, so the entry's own key bytes are sent.
"""

from __future__ import annotations

import asyncio
import hashlib
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from time import monotonic
from typing import TYPE_CHECKING

from .cleaning_schedule import decode_schedule
from .commands import ScheduleEdit, encode_schedule_edit, is_schedule_key
from .exceptions import MaticError
from .models import CleaningSchedule
from .readback import async_confirm_readback

if TYPE_CHECKING:
    from .hermes_commands import HermesCommands

_CHANNEL = "edit_schedule"
# Matic Map waits 20 seconds for the whole edit.
_READBACK_TIMEOUT_SECONDS = 12.0
_READBACK_INTERVAL_SECONDS = 0.5
# A quiet stream does not prove a snapshot is complete, so a schedule counts
# as removed only once this many reads in a row leave it out.
_REMOVED_READS = 2
# The robot's on/off command flips whatever is set. While one may still be
# waiting to take effect, a second would undo it.
_UNCONFIRMED_HOLD_SECONDS = 120.0


class ScheduleChangedError(MaticError):
    """The schedule is gone or no longer the one the person was shown."""


class ScheduleUnconfirmedError(MaticError):
    """An edit was sent, but the robot has not shown its result."""


@dataclass(frozen=True, slots=True)
class StoredSchedule:
    """One cleaning schedule with what an edit needs to name it."""

    key: bytes
    # Changes with any change to the schedule the robot stores.
    revision: str
    schedule: CleaningSchedule

    @property
    def editable(self) -> bool:
        """Whether an edit can name this schedule and knows if it is on."""
        return is_schedule_key(self.key) and self.schedule.enabled is not None


class ScheduleEditor:
    """Edit one robot's cleaning schedules, one edit at a time."""

    def __init__(self, client: HermesCommands) -> None:
        self._client = client
        self._lock = asyncio.Lock()
        self._unconfirmed: dict[bytes, tuple[str, float]] = {}

    async def _async_entries(self) -> dict[bytes, bytes]:
        entries = await self._client.async_get_tracked_collection_entries(
            "schedule_events"
        )
        # A key can repeat when it changes during the read; the last value holds.
        return {entry.key: entry.value for entry in entries}

    async def async_read(self) -> tuple[StoredSchedule, ...]:
        """Read the schedules the robot has now."""
        return tuple(
            stored
            for key, value in (await self._async_entries()).items()
            if (stored := _stored(key, value)) is not None
        )

    async def async_set_enabled(self, key: bytes, revision: str, enabled: bool) -> None:
        """Turn the schedule on or off if it is still the one at ``revision``."""

        async def shown() -> bool:
            stored = _stored(key, (await self._async_entries()).get(key, b""))
            return stored is not None and stored.schedule.enabled is enabled

        def hold(_entries: dict[bytes, bytes]) -> None:
            # Held from before the send, so a cancelled request holds it too.
            self._unconfirmed[key] = (
                revision,
                monotonic() + _UNCONFIRMED_HOLD_SECONDS,
            )

        async with self._lock:
            held = self._unconfirmed.get(key)
            if held is not None and held[0] == revision and monotonic() < held[1]:
                raise ScheduleUnconfirmedError(
                    "An earlier change to this schedule is not confirmed yet"
                )
            current = _require(key, await self._async_entries(), revision)
            if current.schedule.enabled is enabled:
                return
            if not current.editable:
                raise ScheduleChangedError("The schedule's state is unknown")
            await self._async_edit(ScheduleEdit.TOGGLE, key, revision, shown, hold)
            self._unconfirmed.pop(key, None)

    async def async_remove(self, key: bytes, revision: str) -> None:
        """Remove the schedule if it is still the one at ``revision``."""
        absent = 0
        others = False

        async def shown() -> bool:
            nonlocal absent
            entries = await self._async_entries()
            # A stalled read looks empty, so it proves nothing while others are left.
            if entries.get(key) or (others and not entries):
                absent = 0
            else:
                absent += 1
            return absent >= _REMOVED_READS

        def note_others(entries: dict[bytes, bytes]) -> None:
            nonlocal others
            others = len(entries) > 1

        async with self._lock:
            await self._async_edit(
                ScheduleEdit.REMOVE, key, revision, shown, note_others
            )

    async def _async_edit(
        self,
        edit: ScheduleEdit,
        key: bytes,
        revision: str,
        shown: Callable[[], Awaitable[bool]],
        sending: Callable[[dict[bytes, bytes]], None],
    ) -> None:
        """Send one edit at most once, then wait for the robot to show it."""
        may_have_been_sent = False

        async def before_send() -> None:
            nonlocal may_have_been_sent
            entries = await self._async_entries()
            _require(key, entries, revision)
            sending(entries)
            may_have_been_sent = True

        try:
            await self._client._connection._async_send_channel_payload(
                _CHANNEL, encode_schedule_edit(edit, key), before_send=before_send
            )
        except MaticError:
            # A failure from here on leaves it open whether the robot got the
            # edit, and only its own data can tell.
            if not may_have_been_sent:
                raise
        try:
            await async_confirm_readback(
                shown,
                within=_READBACK_TIMEOUT_SECONDS,
                interval=_READBACK_INTERVAL_SECONDS,
                failure="The robot did not confirm the schedule change",
            )
        except MaticError as err:
            raise ScheduleUnconfirmedError(str(err)) from err


def _require(key: bytes, entries: dict[bytes, bytes], revision: str) -> StoredSchedule:
    current = _stored(key, entries.get(key, b""))
    if current is None or current.revision != revision:
        raise ScheduleChangedError("The schedule changed before the edit")
    return current


def _stored(key: bytes, value: bytes) -> StoredSchedule | None:
    if (schedule := decode_schedule(value)) is None:
        return None
    return StoredSchedule(key, hashlib.sha256(value).hexdigest(), schedule)
