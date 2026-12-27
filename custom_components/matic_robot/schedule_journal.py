"""Keep unconfirmed edits of the robot's own schedules across a reload."""

from __future__ import annotations

from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers.storage import Store

from .client import MaticHermesClient
from .const import DOMAIN


def _store(hass: HomeAssistant, entry_id: str) -> Store[dict[str, Any]]:
    return Store[dict[str, Any]](
        hass,
        1,
        f"{DOMAIN}.schedule_edits.{entry_id}",
        private=True,
        atomic_writes=True,
    )


async def async_restore_schedule_edits(
    hass: HomeAssistant, entry_id: str, client: MaticHermesClient
) -> None:
    """Give the client the edits that were unconfirmed when it last stopped."""
    store = _store(hass, entry_id)
    client.schedules.restore(await store.async_load(), store.async_save)


async def async_remove_schedule_edits(hass: HomeAssistant, entry_id: str) -> None:
    """Erase a removed robot's unconfirmed edits."""
    await _store(hass, entry_id).async_remove()
