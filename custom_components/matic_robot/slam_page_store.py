"""Private persistence of the active map: a binary page log and a JSON index.

Home Assistant's JSON ``Store`` holds only the index. Page bytes go to an
append-only log beside it, so a save writes the pages that changed and a load
reads one page at a time. The 0.5 format, every page as base64 inside one JSON
file, is read once and migrated; restoring a backup is the way back to 0.5.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable, Iterator, Mapping, Sequence
from functools import partial
from pathlib import Path
from typing import Any, override

from homeassistant.const import EVENT_HOMEASSISTANT_FINAL_WRITE
from homeassistant.core import CALLBACK_TYPE, Event, HassJob, HomeAssistant, callback
from homeassistant.helpers.event import async_call_later
from homeassistant.helpers.storage import Store
from homeassistant.util.file import WriteError
from homeassistant.util.json import SerializationError

from .client import HermesCollectionEntry
from .const import DOMAIN
from .slam_page_log import FILE_HEADER, PageRef, append_pages, log_path, read_pages
from .slam_snapshot import (
    LoadedSnapshot,
    SnapshotLimits,
    SnapshotMetadata,
    StoredPageIndex,
    StoredSnapshot,
    decode_page_index,
    decode_snapshot,
    encode_metadata,
)

_LOGGER = logging.getLogger(__name__)

INDEX_VERSION = 1
LEGACY_VERSION = 1
# A log is rewritten into a new generation once its dead bytes pass this, or
# pass its live bytes.
COMPACT_DEAD_BYTES = 32 * 1024 * 1024

Page = tuple[bool, HermesCollectionEntry]
Capture = Callable[[], tuple[tuple[Page, ...], SnapshotMetadata]]


class _IndexStore(Store[StoredPageIndex]):
    """The page index, whose failed write fails the save that asked for it."""

    @override
    async def _async_write_data(self, data: dict[str, Any]) -> None:
        try:
            await super()._async_write_data(data)
        except SerializationError, WriteError:
            # Store otherwise logs these and returns: the save would then
            # advance past an index that never reached the disk and delete
            # the log the stored index still names.
            raise OSError("The map index could not be written") from None


class SlamPageStore:
    """Load, save and erase one config entry's map pages."""

    def __init__(self, hass: HomeAssistant, entry_id: str, capture: Capture) -> None:
        self._hass = hass
        self._capture = capture
        self._stem = f"{DOMAIN}.slam_pages.{entry_id}"
        self._directory = Path(hass.config.path(".storage"))
        self._index = _IndexStore(
            hass,
            INDEX_VERSION,
            self._stem,
            private=True,
            atomic_writes=True,
            serialize_in_event_loop=False,
        )
        # The 0.5 file. Read to migrate, then removed.
        self._legacy = Store[StoredSnapshot](
            hass,
            LEGACY_VERSION,
            f"{DOMAIN}.slam_map.{entry_id}",
            private=True,
            atomic_writes=True,
            serialize_in_event_loop=False,
        )
        self._generation = 0
        self._length = 0
        # The entry each committed record holds, by layer and key.
        self._committed: dict[tuple[bool, bytes], tuple[HermesCollectionEntry, PageRef]]
        self._committed = {}
        self._legacy_pending = False
        self._rewrite = False
        self._pending: CALLBACK_TYPE | None = None
        self._saving: asyncio.Task[None] | None = None
        self._lock = asyncio.Lock()
        self._final_write: CALLBACK_TYPE | None = None
        self._closed = False

    async def async_load(self, limits: SnapshotLimits) -> LoadedSnapshot:
        """Read the stored pages, migrating a 0.5 file when one is present."""
        self._closed = False
        if self._final_write is None:
            self._final_write = self._hass.bus.async_listen_once(
                EVENT_HOMEASSISTANT_FINAL_WRITE, self._async_final_write
            )
        index: object = await self._index.async_load()
        legacy: object = await self._legacy.async_load()
        if isinstance(index, Mapping):
            self._generation, self._length = _position(index)
        self._committed = {}
        if legacy is not None:
            # A 0.5 file is either the first upgrade or one an older build
            # wrote after a downgrade. Either way it is newer than any index.
            self._legacy_pending = True
            self._rewrite = True
            loaded = await self._hass.async_add_executor_job(
                decode_snapshot, legacy, limits
            )
            self.schedule_save(0)
            return loaded
        if not isinstance(index, Mapping):
            return await self._hass.async_add_executor_job(decode_snapshot, {}, limits)
        located: dict[tuple[bool, bytes], tuple[HermesCollectionEntry, PageRef]] = {}
        loaded = await self._hass.async_add_executor_job(
            decode_page_index,
            index,
            partial(self._read, located, limits.max_tile_entry_bytes),
            limits,
        )
        for structural, collection in (
            (False, loaded.entries),
            (True, loaded.structure_entries),
        ):
            for entry in collection.values():
                found = located.get((structural, entry.key))
                if found is not None and found[0] is entry:
                    self._committed[structural, entry.key] = found
        if loaded.dirty or loaded.invalid_tiles:
            self.schedule_save(0)
        return loaded

    def _read(
        self,
        located: dict[tuple[bool, bytes], tuple[HermesCollectionEntry, PageRef]],
        max_entry_bytes: int,
        structural: bool,
        refs: Sequence[PageRef],
    ) -> Iterator[HermesCollectionEntry | None]:
        pages = read_pages(
            log_path(self._directory, self._stem, self._generation),
            structural,
            refs,
            self._length,
            max_entry_bytes,
        )
        for ref, entry in zip(refs, pages, strict=True):
            if entry is not None:
                located[structural, entry.key] = (entry, ref)
            yield entry

    @callback
    def schedule_save(self, delay: float) -> None:
        """Save the captured pages after ``delay``, once per burst of changes."""
        if self._closed or self._pending is not None:
            return
        self._pending = async_call_later(
            self._hass,
            delay,
            HassJob(self._async_save_later, cancel_on_shutdown=True),
        )

    @callback
    def _async_save_later(self, _now: object) -> None:
        self._pending = None
        self._saving = self._hass.async_create_task(
            self._async_save(), f"{self._stem} save", eager_start=True
        )

    async def _async_final_write(self, _event: Event) -> None:
        self._final_write = None
        if self._pending is not None:
            self._pending()
            self._pending = None
            await self._async_save(final=True)

    async def async_flush(self) -> None:
        """Write any pending change and stop saving, before unload."""
        self._closed = True
        self._stop()
        if self._saving is not None:
            await self._saving
        await self._async_save(final=True)

    async def async_remove(self) -> None:
        """Erase the index, every log generation and any 0.5 file."""
        self._closed = True
        self._stop()
        async with self._lock:
            await self._index.async_remove()
            await self._legacy.async_remove()
            await self._hass.async_add_executor_job(
                _remove_logs, self._directory, self._stem
            )
            self._generation = 0
            self._length = 0
            self._committed = {}
            self._legacy_pending = False

    def _stop(self) -> None:
        if self._pending is not None:
            self._pending()
            self._pending = None
        if self._final_write is not None:
            self._final_write()
            self._final_write = None

    async def _async_save(self, *, final: bool = False) -> None:
        async with self._lock:
            if self._closed and not final:
                return
            pages, health = self._capture()
            try:
                await self._async_commit(pages, health)
            except OSError as err:
                # The index still names the last committed log, which a
                # later save appends to after dropping these bytes.
                _LOGGER.warning("Could not save the Matic map cache: %s", err)

    async def _async_commit(
        self, pages: tuple[Page, ...], health: SnapshotMetadata
    ) -> None:
        kept: dict[tuple[bool, bytes], PageRef] = {}
        changed: list[Page] = []
        for structural, entry in pages:
            committed = self._committed.get((structural, entry.key))
            if committed is not None and committed[0] is entry:
                kept[structural, entry.key] = committed[1]
            else:
                changed.append((structural, entry))
        live = sum(ref.length for ref in kept.values())
        dead = self._length - len(FILE_HEADER) - live
        rewrite = (
            self._rewrite
            or not self._length
            or dead > COMPACT_DEAD_BYTES
            or dead > live + sum(len(e.key) + len(e.value) for _, e in changed)
        )
        previous = self._generation
        generation = previous + 1 if rewrite else previous
        written = list(pages) if rewrite else changed
        refs, length = await self._hass.async_add_executor_job(
            append_pages,
            log_path(self._directory, self._stem, generation),
            0 if rewrite else self._length,
            written,
        )
        located = {} if rewrite else kept
        located.update(
            {
                (structural, entry.key): ref
                for (structural, entry), ref in zip(written, refs, strict=True)
            }
        )
        index: StoredPageIndex = {
            **encode_metadata(health),
            "generation": generation,
            "length": length,
            "tiles": [located[False, e.key] for s, e in pages if not s],
            "structure_tiles": [located[True, e.key] for s, e in pages if s],
        }
        # The index is the commit point: until it is saved, the last one
        # still names the previous log and length.
        await self._index.async_save(index)
        self._generation, self._length = generation, length
        self._committed = {
            (structural, entry.key): (entry, located[structural, entry.key])
            for structural, entry in pages
        }
        self._rewrite = False
        if generation != previous:
            await self._hass.async_add_executor_job(
                _remove_log, log_path(self._directory, self._stem, previous)
            )
        if self._legacy_pending:
            await self._legacy.async_remove()
            self._legacy_pending = False


def _position(index: Mapping[str, object]) -> tuple[int, int]:
    """Return the committed generation and length a stored index names."""
    generation = index.get("generation")
    length = index.get("length")
    if (
        isinstance(generation, int)
        and not isinstance(generation, bool)
        and isinstance(length, int)
        and not isinstance(length, bool)
        and generation >= 0
        and length >= 0
    ):
        return generation, length
    return 0, 0


def _remove_log(path: Path) -> None:
    path.unlink(missing_ok=True)


def _remove_logs(directory: Path, stem: str) -> None:
    for path in directory.glob(f"{stem}.*.bin"):
        path.unlink(missing_ok=True)
