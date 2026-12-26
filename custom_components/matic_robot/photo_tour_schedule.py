"""Check native schedules before and during photo tours."""

from __future__ import annotations

import asyncio
from datetime import timedelta
from typing import TYPE_CHECKING, Any

from homeassistant.exceptions import HomeAssistantError
from homeassistant.util import dt as dt_util

from .const import DOMAIN
from .native_schedules import async_refill_schedules, refill_near, schedule_occurrences

if TYPE_CHECKING:
    from . import MaticConfigEntry

MAX_TOUR_SECONDS = 15 * 60
SCHEDULE_GUARD_BEFORE = timedelta(minutes=30)


def _schedule_error() -> HomeAssistantError:
    return HomeAssistantError(
        "photo_tour_schedule_conflict",
        translation_domain=DOMAIN,
        translation_key="photo_tour_schedule_conflict",
    )


async def async_check_schedule(entry: MaticConfigEntry) -> None:
    """Refresh native schedules before each leg and refuse stale schedule data."""
    session = entry.runtime_data.session
    try:
        async with asyncio.timeout(30):
            await session.heartbeat.async_request_refresh()
            refills = await async_refill_schedules(entry.runtime_data.client)
    except Exception as err:
        raise _schedule_error() from err
    if session.error.value is not None:
        raise _schedule_error()
    now = dt_util.now()
    half_window = timedelta(seconds=MAX_TOUR_SECONDS / 2) + SCHEDULE_GUARD_BEFORE
    if _schedule_conflict(entry, now) or refill_near(
        refills,
        session.telemetry.value.timezone,
        now + timedelta(seconds=MAX_TOUR_SECONDS / 2),
        half_window,
        require_known=True,
    ):
        raise _schedule_error()


def _schedule_conflict(entry: MaticConfigEntry, now: Any) -> bool:
    """Block a tour whose bounded run overlaps an enabled native schedule."""
    session = entry.runtime_data.session
    begin = now - SCHEDULE_GUARD_BEFORE
    end = now + timedelta(seconds=MAX_TOUR_SECONDS) + SCHEDULE_GUARD_BEFORE
    return bool(
        schedule_occurrences(session.telemetry.value, session.floor.value, begin, end)
    )
