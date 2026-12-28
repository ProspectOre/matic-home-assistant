"""Software updates, a restart, holiday music and the brush roll check.

The commands and fields are the ones the Matic app builds and reads. None has
been sent to a robot from here yet. Shutting the robot down stays in the app,
because only its button turns it on again.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from enum import StrEnum
from typing import TYPE_CHECKING, Final

from google.protobuf.message import DecodeError

from .models import BrushRollPrompt
from .send_once import RobotBusyError, async_require_idle, async_send_once
from .telemetry_fields import (
    TELEMETRY_NESTED_MAX_BYTES,
    TELEMETRY_NESTED_MAX_FIELDS,
    bounded_fields,
    decode_text_from_fields,
    telemetry_fields,
    telemetry_varint,
)
from .wire import WireField, field_bytes
from .wire_encoding import varint_field

if TYPE_CHECKING:
    from .hermes_commands import HermesCommands

JUKEBOX_COLLECTION: Final = "jukebox_state"
_UPDATE_PROPERTY = "update_state"
_INSTALL_UPDATE = b"\x0a\x00"
_RESTART = b"\x0a\x00"
_STOP_MUSIC = b""
_RESTARTING = 116
_UPDATE_STATES = {1: "idle", 2: "busy", 3: "progress", 4: "error", 5: "complete"}
# States that leave an update to install: one waits, or the last try failed.
INSTALLABLE_UPDATE_STATES: Final = frozenset({"available", "error"})
_PROMPT_FIELD = 16
_SPECIAL_EVENT_FIELD = 27
_CHRISTMAS = 1


class BrushRollAnswer(StrEnum):
    """An answer to one of the robot's brush roll questions."""

    CLEANED = "cleaned"
    JUST_RIGHT = "just_right"
    TOO_LATE = "too_late"
    TOO_SOON = "too_soon"


_BRUSH_ROLL_ANSWERS = {
    BrushRollAnswer.CLEANED: b"\x0a\x00",
    BrushRollAnswer.JUST_RIGHT: b"\x12\x02\x0a\x00",
    BrushRollAnswer.TOO_LATE: b"\x12\x02\x12\x00",
    BrushRollAnswer.TOO_SOON: b"\x12\x02\x1a\x00",
}


class HolidaySong(StrEnum):
    """A song the robot plays while its holiday season runs."""

    OH_HANUKKAH = "oh_hanukkah"
    DECK_THE_HALLS = "deck_the_halls"
    JINGLE_BELLS = "jingle_bells"


# The robot numbers its songs from 0, in this order.
_SONGS = tuple(HolidaySong)


@dataclass(frozen=True, slots=True)
class UpdateStatus:
    """Where the robot's software update is."""

    state: str
    # The waiting release, when the robot names it.
    release: str | None = None
    # How much of the update has arrived, when the robot counts it.
    percentage: int | None = None


def decode_update_status(payload: object) -> UpdateStatus | None:
    """Decode the robot's updater state.

    The robot also uses its availability message to say that it is checking,
    or can't check, for an update. Neither means that one waits.
    """
    if not isinstance(payload, bytes):
        return None
    try:
        field = telemetry_fields(payload)[0]
        if not isinstance(field.value, bytes):
            return None
        if field.number != 6:
            state = _UPDATE_STATES.get(field.number)
            if state is None:
                return None
            return UpdateStatus(
                state,
                percentage=_percentage(field.value) if state == "progress" else None,
            )
        waiting = field_bytes(telemetry_fields(field.value), 2)
        if not waiting:
            return UpdateStatus("not_available")
        release = decode_text_from_fields(telemetry_fields(waiting[0]), 1)
        return UpdateStatus("available", release=release)
    except DecodeError, IndexError:
        return None


def _percentage(payload: bytes) -> int | None:
    """Return the share of the update's bytes that has arrived."""
    counts = {
        field.number: field.value
        for field in telemetry_fields(payload)
        if isinstance(field.value, int)
    }
    total = counts.get(1, 0)
    return min(100, counts.get(2, 0) * 100 // total) if total else None


def decode_song(payload: bytes) -> HolidaySong | None:
    """Return the song the robot plays, or None while it plays none."""
    if len(payload) == 16:
        # The robot's mark for a value that was removed.
        return None
    try:
        return _SONGS[telemetry_varint(payload, 1)]
    except DecodeError, IndexError:
        return None


def decode_care_state(
    output_fields: tuple[WireField, ...],
) -> tuple[BrushRollPrompt | None, bool]:
    """Read the brush roll question, and whether the holiday songs are offered."""
    prompt: BrushRollPrompt | None = None
    holiday = False
    for payload in field_bytes(output_fields, 18):
        for item in bounded_fields(
            payload,
            max_bytes=TELEMETRY_NESTED_MAX_BYTES,
            max_fields=TELEMETRY_NESTED_MAX_FIELDS,
        ):
            if not isinstance(item.value, bytes):
                continue
            if item.number == _PROMPT_FIELD:
                numbers = {field.number for field in telemetry_fields(item.value)}
                if 1 in numbers:
                    prompt = BrushRollPrompt.CLEAN
                elif 2 in numbers:
                    prompt = BrushRollPrompt.FEEDBACK
            elif item.number == _SPECIAL_EVENT_FIELD:
                holiday |= any(
                    field.number == 1 and field.value == _CHRISTMAS
                    for field in telemetry_fields(item.value)
                )
    return prompt, holiday


class RobotCare:
    """Look after one robot; each command is sent once and read back."""

    def __init__(self, client: HermesCommands) -> None:
        self._client = client

    async def async_get_update(self) -> UpdateStatus | None:
        """Read where the robot's software update is."""
        return decode_update_status(
            await self._client.async_get_property(_UPDATE_PROPERTY)
        )

    async def async_install_update(self, require_current: Callable[[], None]) -> None:
        """Install the waiting update, unless the robot is busy."""

        async def check() -> None:
            await async_require_idle(self._client)
            require_current()

        async def shown() -> bool:
            status = await self.async_get_update()
            return status is not None and status.state not in INSTALLABLE_UPDATE_STATES

        await async_send_once(
            self._client,
            "update_command",
            _INSTALL_UPDATE,
            shown,
            "The robot did not start the update",
            check,
        )

    async def async_restart(self, require_current: Callable[[], None]) -> None:
        """Restart the robot, unless it is busy or updating."""

        async def check() -> None:
            await async_require_idle(self._client)
            status = await self.async_get_update()
            # What the updater does while busy is not known, so it is left alone.
            if status is not None and status.state in ("busy", "progress"):
                raise RobotBusyError("The robot is installing an update")
            require_current()

        async def shown() -> bool:
            state = await self._client.async_get_state()
            return _RESTARTING in state.state_codes

        await async_send_once(
            self._client,
            "reboot_command",
            _RESTART,
            shown,
            "The robot did not restart",
            check,
            ends_answers=True,
        )

    async def async_play(self, song: HolidaySong | None) -> None:
        """Play a holiday song, or stop the music."""
        payload = _STOP_MUSIC if song is None else varint_field(1, _SONGS.index(song))

        async def shown() -> bool:
            entries = await self._client.async_get_collection_entries(
                JUKEBOX_COLLECTION, limit=1
            )
            return (decode_song(entries[0].value) if entries else None) is song

        await async_send_once(
            self._client,
            "jukebox_command",
            payload,
            shown,
            "The robot did not change the music",
        )

    async def async_answer_brush_roll(self, answer: BrushRollAnswer) -> None:
        """Answer the robot's brush roll question and wait until it is gone."""
        asked = (
            BrushRollPrompt.CLEAN
            if answer is BrushRollAnswer.CLEANED
            else BrushRollPrompt.FEEDBACK
        )

        async def shown() -> bool:
            return (await self._client.async_get_state()).brush_roll is not asked

        # Nothing to answer once the robot stopped asking, as after an answer
        # in the app.
        if not await shown():
            await async_send_once(
                self._client,
                "sweeper_maintenance_command",
                _BRUSH_ROLL_ANSWERS[answer],
                shown,
                "The robot did not take the answer",
            )
