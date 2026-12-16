"""Loan the robot's quiet hours to one plan room and restore owned changes."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from .client import MaticError, MaticHermesClient, Tiptoe, TiptoeField, decode_tiptoe
from .const import DOMAIN
from .repair_placeholders import repair_placeholders
from .time_zone import known_zone

_FIELDS: tuple[TiptoeField, ...] = ("start", "end", "enabled")


def _clock(seconds: int) -> str:
    """Robot-local time of day as Home Assistant's time entities show it."""
    return f"{seconds // 3600:02}:{seconds // 60 % 60:02}"


def _settings(state: Tiptoe) -> dict[str, int | bool]:
    return {key: getattr(state, key) for key in _FIELDS}


def _window(state: Tiptoe, now: datetime, budget: int) -> dict[str, int | bool]:
    """Cover the room budget in robot-local time, including a clock change."""
    # Allow five minutes for schedule readback and dispatch, then round up.
    seconds = budget + 5 * 60
    finish = (now.astimezone(UTC) + timedelta(seconds=seconds)).astimezone(now.tzinfo)
    shift = int((finish - now).total_seconds()) - seconds
    # On a backward jump the clock can revisit times before the current minute.
    at = now.hour * 3600 + now.minute * 60 + min(shift, 0)
    span = ((seconds + abs(shift) + now.second + 60) // 60) * 60
    if span >= 86400:
        raise MaticError("Room exceeds the Tiptoe schedule window")

    target = _settings(state)
    target["enabled"] = True
    elapsed = (at - state.start) % 86400
    remaining = (state.end - at) % 86400
    if elapsed + remaining < 86400 and remaining >= span:
        return target
    if elapsed + span >= 86400:
        target["start"] = at % 86400
        elapsed = 0
    if remaining < span or elapsed + remaining >= 86400:
        target["end"] = (at + span) % 86400
    return target


def _issue_id(entry_id: str) -> str:
    return f"tiptoe_restore_{entry_id}"


def tiptoe_store(hass: HomeAssistant, entry_id: str) -> Store[dict[str, Any]]:
    """Private recovery journal for one paired robot."""
    return Store[dict[str, Any]](
        hass, 1, f"matic_robot.tiptoe.{entry_id}", private=True, atomic_writes=True
    )


async def async_remove_tiptoe(hass: HomeAssistant, entry_id: str) -> None:
    """Erase a removed robot's journal and its restore Repair."""
    await tiptoe_store(hass, entry_id).async_remove()
    ir.async_delete_issue(hass, DOMAIN, _issue_id(entry_id))


class TiptoeSchedule:
    """One per robot. Journal each write before dispatch, including restoration."""

    def __init__(self, hass: HomeAssistant, entry_id: str, client: MaticHermesClient):
        self.hass = hass
        self.entry_id = entry_id
        self.client = client
        self.store = tiptoe_store(hass, entry_id)
        self.lock = asyncio.Lock()
        self.pending = False
        # A restore failed and keeps being retried. Set before its publication,
        # so entities that update on it can already say so.
        self.restore_failed = False
        # The household's own settings while a journal is open, for the Repair.
        self._original: dict[str, int | bool] | None = None
        self._settle_until = 0.0
        self.publish: Callable[[Tiptoe | None], None] = lambda _state: None

    async def read(self) -> Tiptoe:
        state = decode_tiptoe(await self.client.async_get_property("night_mode_state"))
        if state is None:
            raise MaticError("Tiptoe settings are unavailable")
        return state

    async def change(self, field: TiptoeField, value: int | bool) -> None:
        if self.lock.locked() or self.pending:
            raise MaticError("A room is using Tiptoe")
        async with self.lock:
            self.publish(await self.client.async_set_tiptoe(field, value))

    async def _restore(self) -> None:
        record = await self.store.async_load()
        if not record:
            self.pending = self.restore_failed = False
            self._report()
            return
        self.pending = True
        self._original = record["original"]
        self._settle_until = record.get("settle_until", 0.0)
        try:
            await self._restore_fields(record)
        finally:
            if self.pending:
                # An interrupted restore may already have changed the robot.
                self.restore_failed = True
                self.publish(None)

    async def _restore_fields(self, record: dict[str, Any]) -> None:
        current = None
        original, expected = record["original"], record["expected"]
        waiting = False
        for key in reversed(_FIELDS):
            if original[key] == expected[key]:
                continue
            # A failed write may never have arrived. Preserve any newer
            # preference that differs from the value this run requested.
            current = await self.read()
            if getattr(current, key) == expected[key]:
                current = await self.client.async_set_tiptoe(
                    key, original[key], expected=current
                )
            elif (
                record.get("sending") == key
                and getattr(current, key) == original[key]
                and dt_util.utcnow().timestamp() < record["settle_until"]
            ):
                # A late acknowledgement can race the first unchanged read.
                waiting = True
                continue
            expected[key] = original[key]
            await self.store.async_save(record)
        if waiting:
            raise MaticError("Waiting for Tiptoe readback")
        await self.store.async_remove()
        self.pending = self.restore_failed = False
        self._report()
        self.publish(current)

    async def recover_if_possible(self) -> None:
        try:
            await self.recover()
        except MaticError:
            logging.getLogger(__name__).warning(
                "Tiptoe schedule restoration is pending"
            )
            self._report()

    @callback
    def _report(self) -> None:
        """Name the household's hours in a Repair while a restore is failing."""
        original = self._original
        if not self.pending or original is None:
            ir.async_delete_issue(self.hass, DOMAIN, _issue_id(self.entry_id))
            return
        # A late acknowledgement may still settle the first restore attempt.
        if dt_util.utcnow().timestamp() < self._settle_until:
            return
        ir.async_create_issue(
            self.hass,
            DOMAIN,
            _issue_id(self.entry_id),
            is_fixable=False,
            is_persistent=False,
            severity=ir.IssueSeverity.WARNING,
            translation_key="tiptoe_restore_on"
            if original["enabled"]
            else "tiptoe_restore_off",
            translation_placeholders={
                **repair_placeholders(self.hass, self.entry_id),
                "start": _clock(int(original["start"])),
                "end": _clock(int(original["end"])),
            },
        )

    async def recover(self) -> None:
        """Reconcile an interrupted change after restart or reconnection."""
        if not self.lock.locked():
            async with self.lock:
                await self._restore()

    @asynccontextmanager
    async def room(
        self,
        zone: str | None,
        guard: Callable[[], None],
        verify: Callable[[], Awaitable[None]] | None = None,
        *,
        budget: int,
    ) -> AsyncIterator[None]:
        name = known_zone(zone)
        if not name:
            raise MaticError("Matic's local time zone is unavailable")
        async with self.lock:
            await self._restore()
            state = await self.read()
            original = _settings(state)
            expected = original.copy()
            target = _window(state, dt_util.utcnow().astimezone(ZoneInfo(name)), budget)
            completed = False
            try:
                for key in _FIELDS:
                    if target[key] == expected[key]:
                        continue
                    guard()
                    sending = False

                    async def before_send(
                        field: TiptoeField = key, prior: Tiptoe = state
                    ) -> None:
                        nonlocal sending
                        if verify:
                            await verify()
                        guard()
                        expected[field] = target[field]
                        self.pending = True
                        self._original = original
                        self._settle_until = 0.0
                        await self.store.async_save(
                            {
                                "original": original,
                                "expected": expected.copy(),
                                "sending": field,
                                "settle_until": dt_util.utcnow().timestamp() + 120,
                            }
                        )
                        if verify:
                            await verify()
                        if _settings(await self.read()) != _settings(prior):
                            raise MaticError("Tiptoe changed before transmission")
                        guard()
                        sending = True

                    try:
                        await self.client.async_set_tiptoe(
                            key, target[key], expected=state, before_send=before_send
                        )
                    finally:
                        if self.pending and not sending:
                            # The stream never reached send_message. Never undo
                            # a matching preference another operator just chose.
                            expected[key] = original[key]
                            await self.store.async_save(
                                {"original": original, "expected": expected.copy()}
                            )
                    if not sending:
                        raise MaticError("Tiptoe changed before transmission")
                    await self.store.async_save(
                        {"original": original, "expected": expected.copy()}
                    )
                    state = await self.read()
                    if _settings(state) != expected:
                        raise MaticError("Tiptoe settings changed during preparation")
                guard()
                if not state.active:
                    raise MaticError("Matic has not confirmed Tiptoe")
                self.publish(state)
                yield
                completed = True
            finally:
                if self.pending:
                    try:
                        await self._restore()
                    except MaticError:
                        self._report()
                        if completed:
                            raise
                        # Keep the original failure or Stop, and retry on reconnect.
                        logging.getLogger(__name__).warning(
                            "Tiptoe schedule restoration is pending"
                        )
