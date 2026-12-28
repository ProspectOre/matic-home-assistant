"""Cleaning preferences and holiday music for Matic Hermes."""

from __future__ import annotations

import asyncio
from collections.abc import Iterable
from typing import Any

from homeassistant.components.select import DOMAIN as SELECT_DOMAIN
from homeassistant.components.select import SelectEntity, SelectEntityDescription
from homeassistant.const import EntityCategory
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from . import MaticConfigEntry
from .client import (
    JUKEBOX_COLLECTION,
    CleaningMode,
    CoverageSetting,
    HermesCollectionEntry,
    HolidaySong,
    decode_song,
)
from .const import CONF_CLEANING_MODE, CONF_COVERAGE_SETTING, DOMAIN
from .entity import MaticEntity
from .robot_care import async_confirmed
from .stores import Store
from .workspace_socket import DATA_WORKSPACE_SOCKET

PARALLEL_UPDATES = 0
HOLIDAY_MUSIC_KEY = "holiday_music"
MUSIC_OFF = "off"

CLEANING_MODE_DESCRIPTION = SelectEntityDescription(
    key=CONF_CLEANING_MODE,
    translation_key=CONF_CLEANING_MODE,
    entity_category=EntityCategory.CONFIG,
)

COVERAGE_DESCRIPTION = SelectEntityDescription(
    key=CONF_COVERAGE_SETTING,
    translation_key=CONF_COVERAGE_SETTING,
    entity_category=EntityCategory.CONFIG,
)


def _setting_attributes(entry: MaticConfigEntry, setting: str) -> dict[str, str]:
    """Name the robot and the default a select holds, for Matic Map."""
    return {"matic_entry_id": entry.entry_id, "matic_setting": setting}


def _notify_cleaning_defaults_changed(hass: HomeAssistant, entry_id: str) -> None:
    """Refresh the panel's plans resource when robot defaults change."""
    manager = hass.data.get(DOMAIN, {}).get(DATA_WORKSPACE_SOCKET)
    if manager is not None:
        manager.cleaning_defaults_changed(entry_id)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: MaticConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up Matic cleaning preferences."""
    async_add_entities(
        [
            MaticCleaningModeSelect(entry),
            MaticCoverageSettingSelect(entry),
        ]
    )
    _add_holiday_music(hass, entry, async_add_entities)


def _add_holiday_music(
    hass: HomeAssistant,
    entry: MaticConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Add the holiday music once the robot has offered it, and keep it then."""
    session = entry.runtime_data.session
    music = MaticHolidayMusicSelect(entry)
    unique_id = f"{session.info.serial_number}_{HOLIDAY_MUSIC_KEY}"
    added = False

    @callback
    def async_offer() -> None:
        nonlocal added
        if not added and session.state.value.operational.holiday_music:
            added = True
            async_add_entities([music])

    if er.async_get(hass).async_get_entity_id(SELECT_DOMAIN, DOMAIN, unique_id):
        added = True
        async_add_entities([music])
    entry.async_on_unload(session.state.subscribe(async_offer))
    async_offer()


class MaticCleaningModeSelect(MaticEntity, SelectEntity):
    """Choose the mode used for the next full-floor or room clean."""

    entity_description = CLEANING_MODE_DESCRIPTION

    def __init__(self, entry: MaticConfigEntry) -> None:
        super().__init__(entry)
        self._attr_options = [value.value for value in CleaningMode]
        self._attr_unique_id = f"{self.session.info.serial_number}_cleaning_mode"

    def _stores(self) -> Iterable[Store[Any]]:
        return ()

    @property
    def current_option(self) -> str:
        """Return the mode for the next clean."""
        return self._config_entry.runtime_data.cleaning_mode.value

    @property
    def extra_state_attributes(self) -> dict[str, str]:
        """Identify the setting and its robot without relying on entity names."""
        return _setting_attributes(self._config_entry, CONF_CLEANING_MODE)

    async def async_select_option(self, option: str) -> None:
        """Set the mode for the next clean."""
        self._config_entry.runtime_data.cleaning_mode = CleaningMode(option)
        options = dict(self._config_entry.options)
        options[CONF_CLEANING_MODE] = option
        self.hass.config_entries.async_update_entry(self._config_entry, options=options)
        _notify_cleaning_defaults_changed(self.hass, self._config_entry.entry_id)
        self.async_write_ha_state()


class MaticCoverageSettingSelect(MaticEntity, SelectEntity):
    """Choose the coverage pass used for the next clean."""

    entity_description = COVERAGE_DESCRIPTION

    def __init__(self, entry: MaticConfigEntry) -> None:
        super().__init__(entry)
        self._attr_options = [value.value for value in CoverageSetting]
        self._attr_unique_id = f"{self.session.info.serial_number}_coverage"

    def _stores(self) -> Iterable[Store[Any]]:
        return ()

    @property
    def current_option(self) -> str:
        """Return the coverage pass for the next clean."""
        return self._config_entry.runtime_data.coverage_setting.value

    @property
    def extra_state_attributes(self) -> dict[str, str]:
        """Identify the setting and its robot without relying on entity names."""
        return _setting_attributes(self._config_entry, CONF_COVERAGE_SETTING)

    async def async_select_option(self, option: str) -> None:
        """Set the coverage pass for the next clean."""
        self._config_entry.runtime_data.coverage_setting = CoverageSetting(option)
        options = dict(self._config_entry.options)
        options[CONF_COVERAGE_SETTING] = option
        self.hass.config_entries.async_update_entry(self._config_entry, options=options)
        _notify_cleaning_defaults_changed(self.hass, self._config_entry.entry_id)
        self.async_write_ha_state()


class MaticHolidayMusicSelect(MaticEntity, SelectEntity):
    """Play one of the robot's holiday songs, which it offers in that season."""

    _attr_translation_key = HOLIDAY_MUSIC_KEY

    def __init__(self, entry: MaticConfigEntry) -> None:
        super().__init__(entry)
        self._attr_options = [MUSIC_OFF, *HolidaySong]
        self._attr_unique_id = f"{self.session.info.serial_number}_{HOLIDAY_MUSIC_KEY}"
        self._attr_current_option = MUSIC_OFF
        self._watch: asyncio.Task[None] | None = None

    @property
    def available(self) -> bool:
        """Offer the songs while the robot does."""
        return super().available and self._in_season

    @property
    def _in_season(self) -> bool:
        return self.session.state.value.operational.holiday_music

    async def async_added_to_hass(self) -> None:
        """Follow the song that plays, whoever chose it."""
        await super().async_added_to_hass()
        self.async_on_remove(self._stop_watching)
        self._follow_season()

    @callback
    def _handle_store_update(self) -> None:
        self._follow_season()
        super()._handle_store_update()

    @callback
    def _follow_season(self) -> None:
        """Read the songs only while the robot offers them."""
        if not self._in_season:
            self._stop_watching()
        elif self._watch is None:
            self._watch = self._config_entry.async_create_background_task(
                self.hass,
                self.session.client.async_watch(JUKEBOX_COLLECTION, self._async_song),
                f"{DOMAIN} holiday music watch",
            )

    @callback
    def _stop_watching(self) -> None:
        if self._watch is not None:
            self._watch.cancel()
            self._watch = None

    async def _async_song(self, entry: HermesCollectionEntry) -> None:
        """Show the song the robot reports."""
        self._attr_current_option = decode_song(entry.value) or MUSIC_OFF
        self.async_write_ha_state()

    async def async_select_option(self, option: str) -> None:
        """Play a song, or stop the music."""
        song = None if option == MUSIC_OFF else HolidaySong(option)
        await async_confirmed(self.session.client.care.async_play(song))
        self._attr_current_option = option
        self.async_write_ha_state()
