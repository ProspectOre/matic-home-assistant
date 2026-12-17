"""Verified reversible settings for Matic robots."""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any

from homeassistant.components.switch import SwitchEntity, SwitchEntityDescription
from homeassistant.const import EntityCategory
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from . import MaticConfigEntry
from .client import MaticError
from .const import DOMAIN
from .entity import MaticEntity
from .stores import Store

PARALLEL_UPDATES = 0


@dataclass(frozen=True, kw_only=True)
class MaticSettingDescription(SwitchEntityDescription):
    """Describe one live-verified reversible robot setting."""

    telemetry_attribute: str
    api_setting: str


DESCRIPTIONS = (
    MaticSettingDescription(
        key="child_lock",
        translation_key="child_lock",
        entity_category=EntityCategory.CONFIG,
        telemetry_attribute="child_lock_enabled",
        api_setting="child_lock",
    ),
    MaticSettingDescription(
        key="pet_waste_avoidance",
        translation_key="pet_waste_avoidance",
        entity_category=EntityCategory.CONFIG,
        telemetry_attribute="pet_waste_enabled",
        api_setting="pet_waste",
    ),
    MaticSettingDescription(
        key="voice_assistant",
        translation_key="voice_assistant",
        entity_category=EntityCategory.CONFIG,
        telemetry_attribute="voice_enabled",
        api_setting="voice",
    ),
    MaticSettingDescription(
        key="deep_mop",
        translation_key="deep_mop",
        entity_category=EntityCategory.CONFIG,
        telemetry_attribute="deep_mop_enabled",
        api_setting="deep_mop",
    ),
)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: MaticConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up verified Matic settings."""
    async_add_entities(
        [
            *(MaticSettingSwitch(entry, description) for description in DESCRIPTIONS),
            MaticWifiSurveySwitch(entry),
            TiptoeSwitch(entry),
        ]
    )


class MaticSettingSwitch(MaticEntity, SwitchEntity):
    """A verified setting backed by local Hermes state."""

    entity_description: MaticSettingDescription

    def __init__(
        self,
        entry: MaticConfigEntry,
        description: MaticSettingDescription,
    ) -> None:
        super().__init__(entry)
        self.entity_description = description
        self._attr_unique_id = f"{self.session.info.serial_number}_{description.key}"

    def _stores(self) -> Iterable[Store[Any]]:
        return (self.session.telemetry,)

    @property
    def extra_state_attributes(self) -> dict[str, str]:
        """Identify the setting and its robot without relying on entity names."""
        return {
            "matic_entry_id": self._config_entry.entry_id,
            "matic_setting": self.entity_description.key,
        }

    @property
    def is_on(self) -> bool | None:
        """Return the decoded robot setting."""
        value = getattr(
            self.session.telemetry.value,
            self.entity_description.telemetry_attribute,
        )
        return value if isinstance(value, bool) else None

    @property
    def available(self) -> bool:
        """Disable writes if the robot has not reported this setting."""
        return super().available and self.is_on is not None

    async def async_turn_on(self, **kwargs: object) -> None:
        """Enable this setting."""
        await self._async_set(True)

    async def async_turn_off(self, **kwargs: object) -> None:
        """Disable this setting."""
        await self._async_set(False)

    async def _async_set(self, enabled: bool) -> None:
        setting = self.entity_description.api_setting
        try:
            if setting == "deep_mop":
                await self.session.client.async_set_deep_mop(enabled)
            else:
                await self.session.client.async_set_binary_setting(
                    setting,
                    enabled,
                )
        except MaticError:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="setting_unconfirmed",
            ) from None
        await self.session.heartbeat.async_request_full_refresh()


class TiptoeSwitch(MaticEntity, SwitchEntity):
    """Whether the robot follows its quiet hours, independent of current activity."""

    _attr_translation_key = "tiptoe"
    _attr_entity_category = EntityCategory.CONFIG

    def __init__(self, entry: MaticConfigEntry) -> None:
        super().__init__(entry)
        self._attr_unique_id = f"{self._matic_serial}_tiptoe"

    def _stores(self) -> Iterable[Store[Any]]:
        return (self.session.telemetry,)

    @property
    def _restoring(self) -> bool:
        return self.session.tiptoe.restore_failed is True

    @property
    def available(self) -> bool:
        # A failing restore publishes no Tiptoe state. The switch stays, its
        # state unknown, so restoration_pending still reaches Matic Map.
        return super().available and (self.is_on is not None or self._restoring)

    @property
    def is_on(self) -> bool | None:
        state = self.session.telemetry.value.tiptoe
        return state.enabled if state else None

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        state = self.session.telemetry.value.tiptoe
        return {
            "matic_entry_id": self._config_entry.entry_id,
            "matic_setting": "tiptoe",
            "active": state.active if state else None,
            "restoration_pending": self._restoring,
            # A plan room has changed the robot's quiet hours, or they are
            # being put back; the times it reports are the room's, not the
            # household's.
            "room_hours": self.session.tiptoe.pending,
        }

    async def async_turn_on(self, **kwargs: object) -> None:
        await self._set(True)

    async def async_turn_off(self, **kwargs: object) -> None:
        await self._set(False)

    async def _set(self, enabled: bool) -> None:
        try:
            await self.session.tiptoe.change("enabled", enabled)
        except MaticError:
            raise HomeAssistantError(
                translation_domain=DOMAIN, translation_key="setting_unconfirmed"
            ) from None
        await self.session.heartbeat.async_request_full_refresh()


class MaticWifiSurveySwitch(MaticEntity, SwitchEntity):
    """Opt in to Wi-Fi scans that build the Matic Map signal layer."""

    _attr_translation_key = "wifi_survey"
    _attr_entity_category = EntityCategory.CONFIG

    def __init__(self, entry: MaticConfigEntry) -> None:
        super().__init__(entry)
        self._survey = entry.runtime_data.wifi_survey
        self._attr_unique_id = f"{self.session.info.serial_number}_wifi_survey"

    def _stores(self) -> Iterable[Store[Any]]:
        return ()

    @property
    def is_on(self) -> bool:
        """Return whether the survey is sampling."""
        return self._survey.enabled

    async def async_turn_on(self, **kwargs: object) -> None:
        """Start scanning while the robot is off the dock."""
        self._survey.set_enabled(True)
        self.async_write_ha_state()

    async def async_turn_off(self, **kwargs: object) -> None:
        """Stop scanning; collected cells are kept."""
        self._survey.set_enabled(False)
        self.async_write_ha_state()
