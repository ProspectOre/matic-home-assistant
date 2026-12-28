"""Add, change, switch and remove the schedules the robot keeps itself.

The robot names a schedule in an edit by the key its stored entry already has,
so the entry's own key bytes are sent.
"""

from __future__ import annotations

import asyncio
import hashlib
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from time import time
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from google.protobuf.message import DecodeError

from .cleaning_goals import CleaningGoals, decode_cleaning_goals
from .cleaning_schedule import decode_schedule
from .exceptions import EndpointUnsupportedError, MaticError
from .models import CleaningSchedule
from .readback import async_confirm_readback
from .schedule_messages import (
    RefillSchedule,
    ScheduleKind,
    decode_refill_schedule,
    decode_refill_timing,
    schedule_kind,
    with_refill_enabled,
    with_suggestion_used,
)
from .telemetry_fields import decode_text_field, telemetry_bytes
from .wire_encoding import bytes_field

if TYPE_CHECKING:
    from .hermes_commands import HermesCommands

# Matic Map waits 20 seconds for the whole edit.
_READBACK_TIMEOUT_SECONDS = 12.0
_READBACK_INTERVAL_SECONDS = 0.5
# A quiet stream does not prove a snapshot is complete, so a schedule counts
# as removed only once this many reads in a row leave it out.
_REMOVED_READS = 2
# The on/off command for a cleaning schedule flips whatever is set. While one
# may still be waiting to take effect, a second would undo it.
_UNCONFIRMED_HOLD_SECONDS = 120.0


class ScheduleChangedError(MaticError):
    """The schedule is gone or no longer the one the person was shown."""


class ScheduleAppOnlyError(MaticError):
    """The schedule holds something this version doesn't know, so it stays."""


class ScheduleArrivedError(MaticError):
    """An earlier add the robot had not shown is there now, and is another one."""


class ScheduleUnconfirmedError(MaticError):
    """An edit was sent, but the robot has not shown its result."""


@dataclass(frozen=True, slots=True)
class StoredSchedule:
    """One schedule with what an edit needs to name it."""

    key: bytes
    # Changes with any change to the schedule the robot stores.
    revision: str
    # None for a refill holding something this version doesn't know.
    schedule: CleaningSchedule | RefillSchedule | None
    # None unless every room and setting of a cleaning schedule is known.
    cleaning: CleaningGoals | None = None
    # Timing may be usable even when the full refill cannot safely be edited.
    refill_timing: RefillSchedule | None = None

    @property
    def enabled(self) -> bool | None:
        """Whether the schedule is on, or None when that can't be told."""
        return self.schedule.enabled if self.schedule else None

    @property
    def suggested(self) -> bool:
        """Whether this is only a proposal, which runs once someone uses it."""
        return isinstance(self.schedule, CleaningSchedule) and self.schedule.suggested

    @property
    def editable(self) -> bool:
        """Whether an edit can name this schedule and knows what it holds."""
        return self.enabled is not None and any(
            kind.owns(self.key) for kind in ScheduleKind
        )


class ScheduleEditor:
    """Edit one robot's schedules, one edit at a time."""

    def __init__(self, client: HermesCommands) -> None:
        self._client = client
        self._lock = asyncio.Lock()
        # The state each unconfirmed flip asked for, and until when it may still land.
        self._unconfirmed: dict[bytes, tuple[bool, float]] = {}
        self._new_keys: dict[ScheduleKind, tuple[int, bytes]] = {}
        self._save: Callable[[dict[str, Any]], Awaitable[None]] | None = None
        self._saved: dict[str, Any] = {}

    def restore(
        self,
        saved: dict[str, Any] | None,
        save: Callable[[dict[str, Any]], Awaitable[None]],
    ) -> None:
        """Take over the edits an earlier run left unconfirmed; keep new ones.

        Without them, trying an edit again after a reload would add a second
        schedule, or flip one back that the first try is still about to flip.
        """
        self._save = save
        self._saved = saved or {}
        for name, (mission_id, key) in self._saved.get("new", {}).items():
            self._new_keys[ScheduleKind[name]] = (mission_id, bytes.fromhex(key))
        for key, (enabled, until) in self._saved.get("flips", {}).items():
            self._unconfirmed[bytes.fromhex(key)] = (enabled, until)

    async def _async_remember(self) -> None:
        """Save what a retry has to know, before the robot can get the edit."""
        pending = {
            "new": {
                kind.name: [mission_id, key.hex()]
                for kind, (mission_id, key) in self._new_keys.items()
            },
            "flips": {
                key.hex(): [enabled, until]
                for key, (enabled, until) in self._unconfirmed.items()
            },
        }
        if self._save is not None and pending != self._saved:
            self._saved = pending
            await self._save(pending)

    async def _async_entries(self, kind: ScheduleKind) -> dict[bytes, bytes]:
        entries = await self._client.async_get_tracked_collection_entries(
            kind.collection
        )
        # A key can repeat when it changes during the read; the last value holds.
        stored = {entry.key: entry.value for entry in entries}
        if kind in self._new_keys and self._new_keys[kind][1] in stored:
            del self._new_keys[kind]
            await self._async_remember()
        return stored

    async def async_read(self, kind: ScheduleKind) -> tuple[StoredSchedule, ...]:
        """Read the schedules of one kind the robot has now."""
        return tuple(
            stored
            for key, value in (await self._async_entries(kind)).items()
            if (stored := _stored(kind, key, value)) is not None
        )

    async def async_home_zone(self) -> bytes | None:
        """Read the home's time zone message, which the app puts in a schedule."""
        try:
            zone = telemetry_bytes(
                await self._client.async_get_property("time_zone"), 1
            )
        except DecodeError, EndpointUnsupportedError:
            return None
        return zone if decode_text_field(zone, 2) else None

    def new_key(self, kind: ScheduleKind, mission_id: int) -> bytes:
        """Return the key the next schedule added on this floor will have.

        It stays the same until the robot shows that schedule, so adding again
        after a lost reply replaces the first instead of making a second.
        """
        held = self._new_keys.get(kind)
        if held is None or held[0] != mission_id:
            held = (mission_id, kind.encode_key(mission_id, uuid4()))
            self._new_keys[kind] = held
        return held[1]

    async def async_add(
        self, kind: ScheduleKind, mission_id: int, event: bytes
    ) -> None:
        """Add a schedule, unless an earlier try to add it did arrive."""
        async with self._lock:
            retried = kind in self._new_keys
            key = self.new_key(kind, mission_id)
            wanted = _stored(kind, key, event)
            assert wanted is not None

            def arrived(entries: dict[bytes, bytes]) -> bool:
                stored = _stored(kind, key, entries.get(key, b""))
                if stored is None:
                    return False
                if stored.schedule != wanted.schedule or (
                    stored.cleaning not in (None, wanted.cleaning)
                ):
                    raise ScheduleArrivedError("An earlier schedule was added")
                return True

            if not (retried and arrived(await self._async_entries(kind))):
                await self._async_remember()
                await self._async_save(kind, key, event, arrived, new=True)
            await self._async_remember()

    async def async_set_enabled(self, key: bytes, revision: str, enabled: bool) -> None:
        """Turn the schedule on or off if it is still the one at ``revision``."""
        if schedule_kind(key) is ScheduleKind.CLEANING:
            await self._async_toggle(key, revision, enabled)
        else:
            await self.async_change(
                key, revision, lambda event: with_refill_enabled(event, enabled)
            )

    async def async_remove(self, key: bytes, revision: str) -> None:
        """Remove the schedule if it is still the one at ``revision``."""
        kind = schedule_kind(key)
        unchanged = _Unchanged(key, revision)
        absent = 0
        others = False

        async def shown() -> bool:
            nonlocal absent
            entries = await self._async_entries(kind)
            # A stalled read looks empty, so it proves nothing while others are left.
            if entries.get(key) or (others and not entries):
                absent = 0
            else:
                if not others:
                    # A silent collection also looks empty. Confirm the link
                    # answers another read before accepting the last removal.
                    await self._client.async_get_state()
                absent += 1
            return absent >= _REMOVED_READS

        def check(entries: dict[bytes, bytes]) -> None:
            nonlocal others
            unchanged.require(kind, entries)
            others = len(entries) > 1

        async with self._lock:
            await self._async_edit(kind, bytes_field(kind.remove, key), shown, check)

    async def async_change(
        self, key: bytes, revision: str, change: Callable[[bytes], bytes]
    ) -> None:
        """Send the stored event back as ``change`` returns it.

        Changing a suggestion also uses it.
        """
        kind = schedule_kind(key)
        unchanged = _Unchanged(key, revision)
        async with self._lock:
            entries = await self._async_entries(kind)
            current = unchanged.require(kind, entries)
            await self._async_require_settled(current)
            if not current.editable:
                raise ScheduleChangedError("The schedule can't be read in full")
            stored = entries[key]
            try:
                event = change(
                    with_suggestion_used(stored) if current.suggested else stored
                )
            except DecodeError as err:
                raise ScheduleAppOnlyError("Change it in the Matic app") from err
            if event != stored:
                await self._async_save(
                    kind, key, event, lambda now: unchanged.require(kind, now)
                )

    async def _async_save(
        self,
        kind: ScheduleKind,
        key: bytes,
        event: bytes,
        check: Callable[[dict[bytes, bytes]], object],
        *,
        new: bool = False,
    ) -> None:
        wanted = _stored(kind, key, event)
        assert wanted is not None and wanted.schedule is not None

        async def shown() -> bool:
            stored = _stored(kind, key, (await self._async_entries(kind)).get(key, b""))
            if stored is None or stored.schedule != wanted.schedule:
                return False
            # A new schedule shows by being there. Its coverage isn't compared,
            # because a robot can store that in another form.
            return new or stored.cleaning == wanted.cleaning

        await self._async_edit(kind, kind.encode_save(key, event), shown, check)

    async def _async_require_settled(self, current: StoredSchedule) -> None:
        """Refuse an edit while an earlier flip of this schedule may still land."""
        held = self._unconfirmed.get(current.key)
        if held is None:
            return
        wanted, until = held
        # A clock set back since then can't hold the schedule for longer.
        left = until - time()
        if current.enabled is not wanted and 0 < left <= _UNCONFIRMED_HOLD_SECONDS:
            raise ScheduleUnconfirmedError(
                "An earlier change to this schedule is not confirmed yet"
            )
        del self._unconfirmed[current.key]
        await self._async_remember()

    async def _async_toggle(self, key: bytes, revision: str, enabled: bool) -> None:
        kind = ScheduleKind.CLEANING
        assert kind.toggle is not None
        unchanged = _Unchanged(key, revision)

        async def shown() -> bool:
            stored = _stored(kind, key, (await self._async_entries(kind)).get(key, b""))
            return stored is not None and stored.enabled is enabled

        may_have_been_sent = False

        def check(entries: dict[bytes, bytes]) -> None:
            nonlocal may_have_been_sent
            unchanged.require(kind, entries)
            may_have_been_sent = True

        async with self._lock:
            current = unchanged.require(kind, await self._async_entries(kind))
            await self._async_require_settled(current)
            if current.enabled is enabled:
                return
            if not current.editable:
                raise ScheduleChangedError("The schedule's state is unknown")
            # Held from before the send, so a cancelled request holds it too.
            self._unconfirmed[key] = (enabled, time() + _UNCONFIRMED_HOLD_SECONDS)
            await self._async_remember()
            try:
                await self._async_edit(
                    kind, bytes_field(kind.toggle, key), shown, check
                )
            except BaseException:
                if not may_have_been_sent:
                    del self._unconfirmed[key]
                    await self._async_remember()
                raise
            del self._unconfirmed[key]
            await self._async_remember()

    async def _async_edit(
        self,
        kind: ScheduleKind,
        payload: bytes,
        shown: Callable[[], Awaitable[bool]],
        check: Callable[[dict[bytes, bytes]], object],
    ) -> None:
        """Send one edit at most once, then wait for the robot to show it."""
        may_have_been_sent = False

        async def before_send() -> None:
            nonlocal may_have_been_sent
            check(await self._async_entries(kind))
            may_have_been_sent = True

        try:
            await self._client._connection._async_send_channel_payload(
                kind.channel, payload, before_send=before_send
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


@dataclass(frozen=True, slots=True)
class _Unchanged:
    """The schedule the person was shown, which an edit must still find."""

    key: bytes
    revision: str

    def require(
        self, kind: ScheduleKind, entries: dict[bytes, bytes]
    ) -> StoredSchedule:
        """Return the stored schedule if it is still that one."""
        current = _stored(kind, self.key, entries.get(self.key, b""))
        if current is None or current.revision != self.revision:
            raise ScheduleChangedError("The schedule changed before the edit")
        return current


def _stored(kind: ScheduleKind, key: bytes, value: bytes) -> StoredSchedule | None:
    """Read one stored entry; None when there is none to show."""
    if not value:
        return None
    revision = hashlib.sha256(value).hexdigest()
    if kind is ScheduleKind.REFILL:
        refill = decode_refill_schedule(value)
        return StoredSchedule(
            key,
            revision,
            refill,
            refill_timing=decode_refill_timing(value) if refill is None else None,
        )
    if (schedule := decode_schedule(value)) is None:
        return None
    return StoredSchedule(key, revision, schedule, decode_cleaning_goals(value))
