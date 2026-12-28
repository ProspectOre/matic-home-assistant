"""Keep every robot photo on Home Assistant's disk, grouped into albums.

Each photo is a full WebP and, when the robot sent one, its pixelated preview,
in a folder per robot outside ``www``, so nothing is served without a login.
The records (album, capture time, where the robot was) live in Home
Assistant's private storage. Bytes are read from disk on demand; only records
stay in memory.
"""

from __future__ import annotations

import asyncio
import errno
import hashlib
import logging
import os
import shutil
from collections import deque
from collections.abc import Callable, Iterable
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from functools import partial
from pathlib import Path
from typing import TYPE_CHECKING, Any
from uuid import UUID

from google.protobuf.message import DecodeError
from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.event import async_call_later, async_track_time_interval
from homeassistant.util import dt as dt_util

from .client import (
    PHOTO_COLLECTION,
    HermesCollectionEntry,
    MaticError,
    RobotPhoto,
    decode_instamatic_snap,
)
from .const import DOMAIN
from .photo_records import (
    CheckShot,
    CleanPhoto,
    PhotoPlace,
    PhotoRecord,
    PhotoSource,
    decode_record,
    encode_record,
)
from .raising_store import RaisingStore

if TYPE_CHECKING:
    from .client import MaticHermesClient

_LOGGER = logging.getLogger(__name__)

STORAGE_VERSION = 1
MAX_PHOTO_ENTRIES = 64
# The robot counts down for about 9 s and stores the photo about 6 s after
# the command, so the first read waits past both and a second read covers a
# slow save. Each delay follows the previous read: reads at +12 s and +20 s.
SNAP_READ_DELAYS_SECONDS = (12.0, 8.0)
MAX_LIBRARY_BYTES = 500 * 1024 * 1024
MAX_PHOTO_AGE = timedelta(days=30)
# Starred photos are kept past the age and size limits, so their number is
# bounded instead: about 44 MB at the robot's usual photo size.
MAX_STARRED_PHOTOS = 100
PRUNE_INTERVAL = timedelta(days=1)
# Allow five seconds for the observed difference between the two clocks.
# A wider window can assign an earlier app photo to a new request.
CLOCK_TOLERANCE = timedelta(seconds=5)
# A request nobody's photo answered expires; later photos are the app's.
EXPECTATION_LIFETIME = timedelta(minutes=2)
# The robot saves a photo about 6 s after taking it and stays put meanwhile. A
# photo check drives on from a stop about 30 s after a photo that never came.
PLACE_WINDOW = timedelta(seconds=30)
MANUAL_ALBUM = "manual"
STORAGE_ISSUE = "photo_storage_failed"
DELETE_ISSUE = "photo_delete_failed"


class StarLimitError(Exception):
    """``MAX_STARRED_PHOTOS`` photos are starred already."""


@dataclass(slots=True, eq=False)
class _Expectation:
    requested_at: datetime
    album: str


class PhotoLibrary:
    """Save the robot's photos to disk as they appear and keep them in bounds.

    Photos past ``MAX_PHOTO_AGE`` and, oldest first, photos past
    ``MAX_LIBRARY_BYTES`` are removed; a starred photo is kept. When a photo
    cannot be written it stays on the robot, is tried again on the next read,
    and a Repair says why.
    """

    def __init__(
        self,
        hass: HomeAssistant,
        entry_id: str,
        client: MaticHermesClient,
        place: Callable[[], PhotoPlace],
    ) -> None:
        self._hass = hass
        self._entry_id = entry_id
        self._client = client
        self._place = place
        self._folder = _folder(hass, entry_id)
        self._store = _store(hass, entry_id)
        self._records: dict[str, PhotoRecord] = {}
        self._expected: deque[_Expectation] = deque()
        self._listeners: set[Callable[[], None]] = set()
        self._lock = asyncio.Lock()
        # One deletion at a time: each is confirmed by the other photos staying.
        self._deleting = asyncio.Lock()
        self._clearing: asyncio.Task[Any] | None = None
        # A read that began before a deletion can still deliver the photo.
        self._deleted: set[str] = set()
        self._pending_unrecorded: set[str] = set()
        # Local retention never confirms deletion of the robot's copy.
        self._pending_prunes: set[str] = set()
        self._unverified: set[str] = set()
        self._unsaved = False
        self._deletion_dirty = False
        self._photo_written = False
        self._closing = False
        self._closed = False
        # Photos up to this capture time were removed to stay under the size
        # cap. The robot still holds them, so they are not read back in.
        self._evicted_through: datetime | None = None
        self._stop_pruning: CALLBACK_TYPE | None = None
        self._cancel_retry: CALLBACK_TYPE | None = None
        self._needs_read = False

    @property
    def latest(self) -> PhotoRecord | None:
        """Return the newest saved photo."""
        return max(
            self._records.values(), key=lambda record: record.captured_at, default=None
        )

    @property
    def photo_count(self) -> int:
        return len(self._records)

    @property
    def total_bytes(self) -> int:
        return sum(record.size for record in self._records.values())

    @property
    def records(self) -> tuple[PhotoRecord, ...]:
        return tuple(self._records.values())

    def photo(self, photo_id: str) -> PhotoRecord | None:
        return self._records.get(photo_id)

    def album(self, album: str) -> list[PhotoRecord]:
        """Return an album's photos, oldest first."""
        return sorted(
            (record for record in self._records.values() if record.album == album),
            key=lambda record: record.captured_at,
        )

    @callback
    def async_add_listener(self, listener: Callable[[], None]) -> CALLBACK_TYPE:
        """Call ``listener`` when a photo is saved or removed."""
        self._listeners.add(listener)
        return lambda: self._listeners.discard(listener)

    @callback
    def async_expect_photo(self, album: str = MANUAL_ALBUM) -> CALLBACK_TYPE:
        """File the next photo taken from now on in ``album``.

        Call this just before sending a snap, and the returned callback if the
        snap was not sent. A photo nobody asked for, such as one taken in the
        Matic app, goes to the manual album.
        """
        expectation = _Expectation(dt_util.utcnow(), album)
        self._expected.append(expectation)
        return partial(self._withdraw, expectation)

    async def async_load(self) -> None:
        """Load the records, drop expired photos, and keep doing so daily."""
        stored = await self._store.async_load() or {}
        photos = stored.get("photos")
        records = (
            (decode_record(item) for item in photos) if isinstance(photos, list) else ()
        )
        self._records = {record.photo_id: record for record in records if record}
        self._pending_unrecorded = _decode_pending(stored.get("pending_deletions"))
        self._pending_prunes = _decode_pending(stored.get("pending_prunes"))
        self._deleted.update(self._pending_deletions())
        self._evicted_through = _decode_time(stored.get("evicted_through"))
        # Without records, such as after a corrupt store was moved aside, the
        # files are all that is left of the library, so keep them.
        if stored:
            lost, updates, self._unverified = await self._hass.async_add_executor_job(
                self._sweep
            )
            for photo_id in lost:
                del self._records[photo_id]
            self._records.update(updates)
        await self._async_finish_deletions()
        if stored and self._data() != stored:
            await self._async_save_or_retry()
        await self.async_prune()
        self._stop_pruning = async_track_time_interval(
            self._hass, self._async_prune_daily, PRUNE_INTERVAL
        )

    async def async_shutdown(self) -> None:
        """Stop saving and pruning, and write any record not yet saved."""
        # Let an in-flight confirmation persist its pending removal before a
        # replacement library loads the same index. Admit no more deletions.
        self._closing = True
        if self._clearing is not None:
            # Nobody waits for this one, and the next check sends it again.
            self._clearing.cancel()
        async with self._deleting, self._lock:
            self._closed = True
            if self._cancel_retry is not None:
                self._cancel_retry()
                self._cancel_retry = None
            if self._stop_pruning is not None:
                self._stop_pruning()
                self._stop_pruning = None
            if self._unsaved:
                await self._async_save()

    async def async_prune(self) -> None:
        """Remove photos past the age and size limits."""
        async with self._lock:
            if not self._closed and await self._async_prune():
                await self._async_save_or_retry()

    async def async_set_starred(
        self, photo_id: str, starred: bool
    ) -> PhotoRecord | None:
        """Star a photo to keep it past the limits, or unstar it.

        Return the updated record, or None when there is no such photo. An
        unstarred photo past the limits goes at the next daily prune.
        """
        async with self._lock:
            record = self._records.get(photo_id)
            if record is None or self._closed:
                return None
            if record.starred == starred:
                return record
            if starred and (
                sum(item.starred for item in self._records.values())
                >= MAX_STARRED_PHOTOS
            ):
                raise StarLimitError
            updated = replace(record, starred=starred)
            self._records[photo_id] = updated
            try:
                await self._async_changed()
            except HomeAssistantError:
                self._records[photo_id] = record
                raise
            return updated

    async def async_delete(self, photo_id: str) -> bool:
        """Delete a photo from the robot and then from Home Assistant.

        The robot is asked even about a photo Home Assistant no longer keeps.
        Raises MaticError, and keeps the photo here, when the robot does not
        confirm the deletion. Return False when the library closed meanwhile,
        so its copy is still on disk.

        A caller that gives up, such as a closed browser tab, does not stop a
        deletion the robot may already have received.
        """
        return await asyncio.shield(
            self._hass.async_create_task(
                self._async_delete(photo_id), "Matic photo deletion"
            )
        )

    async def _async_delete(self, photo_id: str) -> bool:
        async with self._deleting:
            if self._closing:
                raise MaticError("The photo library is closing")
            saved = self._records.get(photo_id)
            if photo_id not in self._deleted and (saved is None or saved.robot_copy):
                try:
                    await self._client.async_delete_photo(photo_id)
                except OSError as err:
                    # A transport timeout is not evidence of a local file error.
                    raise MaticError("Photo deletion was not confirmed") from err
            async with self._lock:
                if self._closed:
                    return False
                record = self._records.get(photo_id)
                if (
                    photo_id in self._deleted
                    and record is None
                    and photo_id not in self._pending_unrecorded
                ):
                    if self._deletion_dirty:
                        await self._async_changed()
                    return True
                self._deleted.add(photo_id)
                if record is not None and not record.pending_delete:
                    self._records[photo_id] = replace(record, pending_delete=True)
                    self._deletion_dirty = True
                elif record is None and photo_id not in self._pending_unrecorded:
                    self._pending_unrecorded.add(photo_id)
                    self._deletion_dirty = True
                if self._deletion_dirty:
                    await self._async_save()
                if self._closing:
                    return False
                await self._async_remove_local(photo_id)
                await self._async_changed()
            return True

    async def async_clear_from_robot(
        self, photo_ids: Iterable[str], limit: int, allowed: Callable[[], bool]
    ) -> int:
        """Delete the robot's copies of saved photos and keep the ones here.

        Only a photo whose file still matches what the robot sent is deleted,
        and not one starred or removed here before the robot is told. At most
        ``limit`` go, and none once ``allowed`` says no.
        Return how many went, or raise MaticError when the robot doesn't confirm.
        """
        async with self._deleting:
            if self._closing:
                return 0
            async with self._lock:
                intact = await self._hass.async_add_executor_job(
                    self._intact,
                    [
                        self._records[item]
                        for item in photo_ids
                        if self._clearable(item)
                    ],
                    limit,
                )
            if not intact or self._closing:
                return 0
            self._clearing = asyncio.current_task()
            try:
                cleared = await self._client.async_delete_photos(
                    intact, wanted=lambda item: allowed() and self._clearable(item)
                )
            except OSError as err:
                raise MaticError("Photo deletion was not confirmed") from err
            finally:
                self._clearing = None
            async with self._lock:
                for photo_id in cleared:
                    if (record := self._records.get(photo_id)) is not None:
                        self._records[photo_id] = replace(record, robot_copy=False)
                await self._async_save_or_retry()
            return len(cleared)

    def _clearable(self, photo_id: str) -> bool:
        """Whether the robot's copy may go: one is saved here and not starred."""
        record = self._records.get(photo_id)
        return (
            record is not None
            and record.robot_copy
            and not (record.starred or record.pending_delete)
        )

    def _intact(self, records: list[PhotoRecord], limit: int) -> list[str]:
        """Return the first ``limit`` photos whose file is the one the robot sent."""
        intact: list[str] = []
        for record in records:
            if len(intact) == limit:
                break
            try:
                data = self._path(record.photo_id).read_bytes()
            except OSError:
                continue
            if hashlib.sha256(data).hexdigest() == record.sha256:
                intact.append(record.photo_id)
        return intact

    async def async_file_check(
        self, photo_id: str, check: CheckShot, clean: CleanPhoto | None = None
    ) -> None:
        """Note which stop of a check a saved photo shows, and for which clean."""
        async with self._lock:
            record = self._records.get(photo_id)
            if record is not None and not self._closed:
                self._records[photo_id] = replace(record, check=check, clean=clean)
                # The photo was already saved. Keep its tour metadata for the
                # background retry without interrupting the tour's result.
                await self._async_save_or_retry()

    async def async_image(
        self, photo_id: str, *, preview: bool = False
    ) -> bytes | None:
        """Read a photo, or its preview when it has one, from disk."""
        record = self._records.get(photo_id)
        if record is None:
            return None
        path = self._path(photo_id, preview=preview and record.has_preview)
        try:
            return await self._hass.async_add_executor_job(path.read_bytes)
        except OSError:
            return None

    async def async_refresh(self) -> bool:
        """Read the robot's photos once; return whether a newer one arrived."""
        try:
            return await self.async_read()
        except MaticError as err:
            _LOGGER.debug("Matic photos are unavailable: %s", err)
            if self._needs_read or self._unsaved:
                self._schedule_retry()
            return False

    async def async_read(self) -> bool:
        """Read the robot's photos once, raising when the robot can't be read."""
        # Finish local work before the collection read can stall or fail.
        # Persist the deletion intent before removing either file.
        async with self._lock:
            if self._closed:
                return False
            if self._unsaved:
                await self._async_save_or_retry()
            if not self._unsaved and await self._async_finish_deletions():
                await self._async_save_or_retry()
        entries = await self._client.async_get_tracked_collection_entries(
            PHOTO_COLLECTION, limit=MAX_PHOTO_ENTRIES
        )
        previous = self.latest
        self._needs_read = False
        await self._async_add_entries(entries)
        async with self._lock:
            if not self._closed and await self._async_recheck_unknown():
                await self._async_save_or_retry()
        if not self._needs_read and not self._unsaved:
            self._async_check_storage_recovery()
            if self._cancel_retry is not None and not self._pending_deletions():
                self._cancel_retry()
                self._cancel_retry = None
        return self.latest is not previous

    def _pending_deletions(self) -> set[str]:
        return self._pending_unrecorded | {
            record.photo_id
            for record in self._records.values()
            if record.pending_delete
        }

    async def _async_remove_local(self, photo_id: str) -> None:
        try:
            await self._hass.async_add_executor_job(self._delete_files_strict, photo_id)
        except OSError as err:
            _LOGGER.warning("Could not delete a Matic photo: %s", _error_name(err))
            self._async_delete_failed()
            self._schedule_retry()
            raise
        self._deleted.add(photo_id)
        self._records.pop(photo_id, None)
        self._pending_unrecorded.discard(photo_id)
        self._deletion_dirty = True

    async def _async_finish_deletions(self) -> bool:
        """Finish locally after a confirmed robot deletion."""
        changed = False
        for photo_id in self._pending_deletions():
            try:
                await self._async_remove_local(photo_id)
            except OSError:
                continue
            changed = True
        return changed

    async def async_refresh_after_snap(self) -> None:
        """Pick up the photo a snap command just asked for."""
        for delay in SNAP_READ_DELAYS_SECONDS:
            await asyncio.sleep(delay)
            if await self.async_refresh():
                return

    async def async_watch(self) -> None:
        """Follow the robot's photo collection, including photos from the app."""
        await self._client.async_watch(
            PHOTO_COLLECTION, lambda entry: self._async_add_entries((entry,))
        )

    async def _async_add_entries(
        self, entries: Iterable[HermesCollectionEntry]
    ) -> None:
        async with self._lock:
            if self._closed:
                return
            saved = False
            photos = [
                photo for entry in entries if (photo := _decode(entry)) is not None
            ]
            matches = self._matches(photos)
            for photo in photos:
                if photo.photo_id in self._records or photo.photo_id in self._deleted:
                    continue
                if dt_util.utcnow() - photo.captured_at > MAX_PHOTO_AGE or (
                    self._evicted_through is not None
                    and photo.captured_at <= self._evicted_through
                ):
                    continue
                expectation = matches.get(photo.photo_id)
                record = self._new_record(photo, expectation)
                try:
                    await self._hass.async_add_executor_job(self._write, photo)
                except OSError as err:
                    # The photo stays on the robot and its request stays open
                    # for the next read.
                    self._async_storage_failed(err)
                    self._needs_read = True
                    self._schedule_retry()
                    break
                # The request may have been withdrawn while the photo was written.
                if expectation is not None:
                    self._withdraw(expectation)
                self._records[record.photo_id] = record
                self._photo_written = True
                saved = True
            if saved:
                await self._async_prune()
                await self._async_save_or_retry()

    async def _async_save_or_retry(self) -> None:
        """A background change stays dirty until the scheduled retry succeeds."""
        try:
            await self._async_changed()
        except HomeAssistantError:
            pass  # _async_save scheduled another attempt.

    async def _async_prune_daily(self, _now: datetime) -> None:
        await self.async_prune()

    async def _async_changed(self) -> None:
        await self._async_save()
        for listener in tuple(self._listeners):
            listener()

    async def _async_save(self) -> None:
        self._unsaved = True
        try:
            await self._store.async_save(self._data())
        except HomeAssistantError:
            if self._deletion_dirty:
                self._async_delete_failed()
            self._schedule_retry()
            raise
        self._unsaved = False
        self._async_check_storage_recovery()
        if self._deletion_dirty:
            self._deletion_dirty = False
            if not self._pending_deletions():
                ir.async_delete_issue(
                    self._hass, DOMAIN, _delete_issue_id(self._entry_id)
                )

    @callback
    def _schedule_retry(self) -> None:
        if self._closed or self._cancel_retry is not None:
            return

        @callback
        def retry(_now: datetime) -> None:
            self._cancel_retry = None
            self._hass.async_create_task(self.async_refresh())

        self._cancel_retry = async_call_later(self._hass, 60, retry)

    def _withdraw(self, expectation: _Expectation) -> None:
        if expectation in self._expected:
            self._expected.remove(expectation)

    def _matches(self, photos: list[RobotPhoto]) -> dict[str, _Expectation]:
        """Assign each request its closest new photo within clock tolerance."""
        now = dt_util.utcnow()
        while self._expected and now - self._expected[0].requested_at > (
            EXPECTATION_LIFETIME
        ):
            self._expected.popleft()
        matches: dict[str, _Expectation] = {}
        candidates = [
            photo
            for photo in photos
            if photo.photo_id not in self._records
            and photo.photo_id not in self._deleted
            and now - photo.captured_at <= MAX_PHOTO_AGE
            and (
                self._evicted_through is None
                or photo.captured_at > self._evicted_through
            )
        ]
        for expectation in self._expected:
            closest = min(
                (
                    photo
                    for photo in candidates
                    if photo.captured_at >= expectation.requested_at - CLOCK_TOLERANCE
                ),
                key=lambda photo: abs(photo.captured_at - expectation.requested_at),
                default=None,
            )
            if closest is not None:
                matches[closest.photo_id] = expectation
                candidates.remove(closest)
        return matches

    def _new_record(
        self, photo: RobotPhoto, expectation: _Expectation | None
    ) -> PhotoRecord:
        now = dt_util.utcnow()
        album, source = MANUAL_ALBUM, PhotoSource.MATIC_APP
        if expectation is not None:
            album, source = expectation.album, PhotoSource.HOME_ASSISTANT
        # Where the robot is now says where a photo was taken only if it was
        # taken moments ago; an older one, such as from the app, has no place.
        place = (
            self._place()
            if now - photo.captured_at <= PLACE_WINDOW
            else PhotoPlace(None)
        )
        preview = photo.preview or b""
        return PhotoRecord(
            photo.photo_id,
            photo.captured_at,
            album,
            source,
            len(photo.image) + len(preview),
            hashlib.sha256(photo.image).hexdigest(),
            photo.preview is not None,
            place,
        )

    def _write(self, photo: RobotPhoto) -> None:
        """Write the image and preview, each to a temporary name then renamed.

        Like the private records, the folder and files are the owner's only.
        """
        self._folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        self._folder.chmod(0o700)
        files = [(self._path(photo.photo_id), photo.image)]
        if photo.preview is not None:
            files.append((self._path(photo.photo_id, preview=True), photo.preview))
        try:
            for path, data in files:
                unfinished = path.with_suffix(".part")
                descriptor = os.open(
                    unfinished, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600
                )
                with os.fdopen(descriptor, "wb") as file:
                    file.write(data)
                    file.flush()
                    os.fsync(file.fileno())
                if unfinished.read_bytes() != data:
                    raise OSError(
                        errno.EIO, "the saved photo does not match the robot's"
                    )
                unfinished.replace(path)
        except OSError:
            # Finished files may predate this attempt and must survive it.
            for path, _ in files:
                path.with_suffix(".part").unlink(missing_ok=True)
            raise

    def _delete_files_strict(self, photo_id: str) -> None:
        """Raise until both files are gone, so a pending deletion can be retried."""
        for preview in (False, True):
            self._path(photo_id, preview=preview).unlink(missing_ok=True)

    async def _async_prune(self) -> bool:
        rechecked = await self._async_recheck_unknown()
        cutoff = dt_util.utcnow() - MAX_PHOTO_AGE
        kept = sorted(
            self._records.values(), key=lambda record: record.captured_at, reverse=True
        )
        removed: list[str] = []
        total = 0
        full = False
        for record in kept:
            if (
                record.starred
                or record.pending_delete
                or record.photo_id in self._unverified
            ):
                total += record.size
                continue
            if record.captured_at < cutoff:
                removed.append(record.photo_id)
                continue
            # Once one photo does not fit, every older one goes too.
            full = full or total + record.size > MAX_LIBRARY_BYTES
            if full:
                removed.append(record.photo_id)
                self._evicted_through = max(
                    self._evicted_through or record.captured_at, record.captured_at
                )
                continue
            total += record.size
        for photo_id in removed:
            del self._records[photo_id]
        previous = self._pending_prunes
        if removed or previous:
            # Never retry an old eviction against a current library record.
            pending = previous.union(removed).difference(self._records)
            self._pending_prunes = await self._hass.async_add_executor_job(
                self._delete_files, sorted(pending)
            )
        return bool(removed) or rechecked or previous != self._pending_prunes

    async def _async_recheck_unknown(self) -> bool:
        """Retry checks before allowing uncertain files to be pruned."""
        if not self._unverified:
            return False
        lost, updates, self._unverified = await self._hass.async_add_executor_job(
            self._sweep
        )
        for photo_id in lost:
            self._records.pop(photo_id, None)
        self._records.update(updates)
        return bool(lost or updates)

    def _sweep(self) -> tuple[list[str], dict[str, PhotoRecord], set[str]]:
        """Check originals independently of previews and preserve unknown files."""
        lost: list[str] = []
        updates: dict[str, PhotoRecord] = {}
        unverified: set[str] = set()
        for record in self._records.values():
            if record.pending_delete:
                # The original may be gone while its preview still needs removal.
                continue
            original = self._path(record.photo_id)
            size = _file_size(original)
            if size == -1:
                lost.append(record.photo_id)
                continue
            if size is None:
                unverified.add(record.photo_id)
                continue
            try:
                digest = hashlib.sha256(original.read_bytes()).hexdigest()
            except FileNotFoundError:
                lost.append(record.photo_id)
                continue
            except OSError:
                unverified.add(record.photo_id)
                continue
            if len(record.sha256) == 64 and digest != record.sha256:
                lost.append(record.photo_id)
                continue
            if not record.has_preview:
                if size != record.size:
                    lost.append(record.photo_id)
                continue
            preview_size = _file_size(self._path(record.photo_id, preview=True))
            if preview_size is None:
                unverified.add(record.photo_id)
                continue
            if preview_size < 0 or size + preview_size != record.size:
                updates[record.photo_id] = replace(record, has_preview=False, size=size)
        self._clean_parts()
        return lost, updates, unverified

    def _clean_parts(self) -> None:
        """Remove temporary files while preserving unrecorded finished photos."""
        try:
            paths = list(self._folder.iterdir())
        except FileNotFoundError:
            return
        except OSError as err:
            _LOGGER.warning(
                "Could not read the Matic photo folder: %s", _error_name(err)
            )
            return
        for path in paths:
            if path.suffix != ".part":
                continue
            try:
                path.unlink(missing_ok=True)
            except OSError as err:
                _LOGGER.warning("Could not delete a Matic photo: %s", _error_name(err))

    def _delete_files(self, photo_ids: list[str]) -> set[str]:
        """Return IDs that still need local cleanup at the next prune."""
        failed: set[str] = set()
        for photo_id in photo_ids:
            for preview in (False, True):
                try:
                    self._path(photo_id, preview=preview).unlink(missing_ok=True)
                except OSError as err:
                    failed.add(photo_id)
                    _LOGGER.warning(
                        "Could not delete a Matic photo: %s", _error_name(err)
                    )
        return failed

    @callback
    def _async_check_storage_recovery(self) -> None:
        """A quiet collection alone does not prove storage is writable."""
        if self._photo_written and not self._needs_read and not self._unsaved:
            ir.async_delete_issue(self._hass, DOMAIN, self._issue_id)
            self._photo_written = False

    @callback
    def _async_storage_failed(self, err: OSError) -> None:
        self._photo_written = False
        _LOGGER.warning("Could not save a Matic photo: %s", _error_name(err))
        self._async_report_issue(
            self._issue_id,
            "photo_disk_full" if err.errno == errno.ENOSPC else STORAGE_ISSUE,
        )

    @callback
    def _async_delete_failed(self) -> None:
        self._async_report_issue(_delete_issue_id(self._entry_id), DELETE_ISSUE)

    @callback
    def _async_report_issue(self, issue_id: str, key: str) -> None:
        ir.async_create_issue(
            self._hass,
            DOMAIN,
            issue_id,
            is_fixable=False,
            severity=ir.IssueSeverity.WARNING,
            translation_key=key,
            translation_placeholders={"folder": str(self._folder)},
        )

    @property
    def _issue_id(self) -> str:
        return _issue_id(self._entry_id)

    def _path(self, photo_id: str, *, preview: bool = False) -> Path:
        return self._folder / f"{photo_id}{'.preview' if preview else ''}.webp"

    def _data(self) -> dict[str, Any]:
        return {
            "photos": [encode_record(record) for record in self._records.values()],
            **(
                {"pending_prunes": sorted(self._pending_prunes)}
                if self._pending_prunes
                else {}
            ),
            "evicted_through": self._evicted_through.isoformat()
            if self._evicted_through is not None
            else None,
            **(
                {"pending_deletions": sorted(self._pending_unrecorded)}
                if self._pending_unrecorded
                else {}
            ),
        }


async def async_remove_photos(hass: HomeAssistant, entry_id: str) -> None:
    """Erase every saved photo of a removed robot."""
    await _store(hass, entry_id).async_remove()
    await hass.async_add_executor_job(_erase_folder, _folder(hass, entry_id))
    ir.async_delete_issue(hass, DOMAIN, _issue_id(entry_id))
    ir.async_delete_issue(hass, DOMAIN, _delete_issue_id(entry_id))


def _erase_folder(folder: Path) -> None:
    def failed(_function: Any, path: str, err: BaseException) -> None:
        _LOGGER.warning("Could not erase removed robot photo: %s", _error_name(err))

    if folder.exists():
        shutil.rmtree(folder, onexc=failed)


def _folder(hass: HomeAssistant, entry_id: str) -> Path:
    """Keep photos out of ``www``, so only the signed-in views serve them."""
    return Path(hass.config.path(DOMAIN, "photos", entry_id))


def _store(hass: HomeAssistant, entry_id: str) -> RaisingStore:
    return RaisingStore(
        hass, STORAGE_VERSION, f"{DOMAIN}.photos.{entry_id}", private=True
    )


def _issue_id(entry_id: str) -> str:
    return f"{STORAGE_ISSUE}_{entry_id}"


def _delete_issue_id(entry_id: str) -> str:
    return f"{DELETE_ISSUE}_{entry_id}"


def _decode(entry: HermesCollectionEntry) -> RobotPhoto | None:
    """Decode one photo; its id becomes a file name, so it must be a UUID."""
    try:
        photo = decode_instamatic_snap(entry)
        photo_id = str(UUID(photo.photo_id))
    except DecodeError, ValueError:
        return None
    return replace(photo, photo_id=photo_id)


def _decode_time(value: Any) -> datetime | None:
    try:
        return datetime.fromisoformat(value)
    except TypeError, ValueError:
        return None


def _decode_pending(value: Any) -> set[str]:
    """Read unrecorded deletion IDs without accepting arbitrary paths."""
    if not isinstance(value, list):
        return set()
    ids: set[str] = set()
    for item in value:
        try:
            ids.add(str(UUID(item)))
        except TypeError, ValueError, AttributeError:
            continue
    return ids


def _error_name(err: BaseException) -> str:
    """Describe a storage failure without logging private paths."""
    number = getattr(err, "errno", None)
    name = (
        errno.errorcode.get(number, "UNKNOWN") if isinstance(number, int) else "UNKNOWN"
    )
    return f"{number} ({name})"


def _file_size(path: Path) -> int | None:
    """Return -1 for a missing file and None when its state is unknown."""
    try:
        return path.stat().st_size
    except FileNotFoundError:
        return -1
    except OSError:
        return None
