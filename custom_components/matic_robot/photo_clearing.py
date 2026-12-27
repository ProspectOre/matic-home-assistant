"""Clear trip photos off the robot, so photo trips can't fill its storage.

It runs only while an administrator has it turned on, and only for photos a
photo trip took and Home Assistant saved. Photos from the Matic app, single
photos and starred photos stay on the robot.
"""

from __future__ import annotations

import logging
from collections.abc import Iterable
from datetime import datetime, timedelta
from typing import TYPE_CHECKING

from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.event import async_track_time_interval
from homeassistant.util import dt as dt_util

from .client import MaticError, PhotoDeletionUnconfirmed
from .const import CONF_PHOTO_CLEAR_ROBOT, DOMAIN
from .photo_library import MANUAL_ALBUM
from .photo_records import PhotoRecord

if TYPE_CHECKING:
    from . import MaticConfigEntry

_LOGGER = logging.getLogger(__name__)

# About 15 MB. One read of the robot's photos stops at 64, so this also leaves
# room for the photos that are never cleared.
MAX_ROBOT_TRIP_PHOTOS = 40
# Well inside the 30 days Home Assistant keeps a photo: a robot that is away
# for two weeks can still be cleared while the copy here exists.
MAX_ROBOT_TRIP_AGE = timedelta(days=14)
# Each round is confirmed as a whole, so a refusal concerns only these.
MAX_CLEARED_AT_ONCE = 20
CHECK_INTERVAL = timedelta(hours=1)
# A robot that ignored a deletion is not asked every hour.
UNCONFIRMED_WAIT = timedelta(days=1)


def trip_photos_to_clear(records: Iterable[PhotoRecord], now: datetime) -> list[str]:
    """Return the trip photos the robot no longer needs, oldest first."""
    held = sorted(
        (
            record
            for record in records
            if record.album != MANUAL_ALBUM
            and record.robot_copy
            and not (record.starred or record.pending_delete)
        ),
        key=lambda record: record.captured_at,
    )
    surplus = len(held) - MAX_ROBOT_TRIP_PHOTOS
    return [
        record.photo_id
        for index, record in enumerate(held)
        if index < surplus or now - record.captured_at > MAX_ROBOT_TRIP_AGE
    ]


@callback
def async_start_photo_clearing(hass: HomeAssistant, entry: MaticConfigEntry) -> None:
    """Check every hour, while the robot is docked, for photos to clear."""
    wait_until: datetime | None = None

    def allowed() -> bool:
        return bool(entry.options.get(CONF_PHOTO_CLEAR_ROBOT))

    async def clear() -> None:
        nonlocal wait_until
        photos = entry.runtime_data.photos
        try:
            count = await photos.async_clear_from_robot(
                trip_photos_to_clear(photos.records, dt_util.utcnow()),
                MAX_CLEARED_AT_ONCE,
                allowed,
            )
        except PhotoDeletionUnconfirmed:
            wait_until = dt_util.utcnow() + UNCONFIRMED_WAIT
            _LOGGER.warning(
                "The robot did not confirm that trip photos were cleared. "
                "Home Assistant tries again in a day"
            )
        except MaticError as err:
            _LOGGER.debug("Trip photos could not be cleared: %s", err)
        else:
            if count:
                _LOGGER.info("Cleared %d trip photos off the robot", count)

    @callback
    def check(now: datetime) -> None:
        runtime = entry.runtime_data
        if (
            allowed()
            and (wait_until is None or now >= wait_until)
            and runtime.session.state.value.operational.is_charging
            and not runtime.photo_tours.running
        ):
            entry.async_create_background_task(
                hass, clear(), f"{DOMAIN} trip photo clearing"
            )

    entry.async_on_unload(
        async_track_time_interval(hass, check, CHECK_INTERVAL, cancel_on_shutdown=True)
    )
