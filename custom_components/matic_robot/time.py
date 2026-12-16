"""Matic Tiptoe schedule boundaries in robot-local time."""

from collections.abc import Iterable
from datetime import time
from typing import Any, Literal

from homeassistant.components.time import TimeEntity
from homeassistant.const import EntityCategory
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from . import MaticConfigEntry
from .client import MaticError
from .const import DOMAIN
from .entity import MaticEntity
from .stores import Store

PARALLEL_UPDATES = 1


async def async_setup_entry(
    hass: HomeAssistant,
    entry: MaticConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Register both ends of the daily window."""
    async_add_entities([TiptoeTime(entry, "start"), TiptoeTime(entry, "end")])


class TiptoeTime(MaticEntity, TimeEntity):
    """One boundary. Never write the opposite boundary from a stale snapshot."""

    _attr_entity_category = EntityCategory.CONFIG

    def __init__(self, entry: MaticConfigEntry, field: Literal["start", "end"]) -> None:
        super().__init__(entry)
        self.field = field
        self._attr_translation_key = f"tiptoe_{field}"
        self._attr_unique_id = f"{self._matic_serial}_tiptoe_{field}"

    def _stores(self) -> Iterable[Store[Any]]:
        return (self.session.telemetry,)

    @property
    def available(self) -> bool:
        return super().available and self.native_value is not None

    @property
    def native_value(self) -> time | None:
        state = self.session.telemetry.value.tiptoe
        if state is None:
            return None
        seconds = state.start if self.field == "start" else state.end
        return time(seconds // 3600, seconds // 60 % 60, seconds % 60)

    @property
    def extra_state_attributes(self) -> dict[str, str]:
        return {
            "matic_entry_id": self._config_entry.entry_id,
            "matic_setting": f"tiptoe_{self.field}",
        }

    async def async_set_value(self, value: time) -> None:
        try:
            await self.session.tiptoe.change(
                self.field, value.hour * 3600 + value.minute * 60 + value.second
            )
        except MaticError:
            raise HomeAssistantError(
                translation_domain=DOMAIN, translation_key="setting_unconfirmed"
            ) from None
        await self.session.heartbeat.async_request_full_refresh()
