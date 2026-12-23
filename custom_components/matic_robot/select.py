"""Cleaning preferences for Matic Hermes."""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any

from homeassistant.components.select import SelectEntity, SelectEntityDescription
from homeassistant.const import EntityCategory
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from . import MaticConfigEntry
from .client import CleaningMode, CoverageSetting
from .const import CONF_CLEANING_MODE, CONF_COVERAGE_SETTING, DOMAIN
from .entity import MaticEntity, MaticPlanDataEntity
from .plan_model import plan_setting
from .stores import Store
from .workspace_socket import DATA_WORKSPACE_SOCKET

PARALLEL_UPDATES = 0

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


SAVED_PLAN_DESCRIPTION = SelectEntityDescription(
    key="saved_cleaning_plan",
    translation_key="saved_cleaning_plan",
    entity_registry_enabled_default=True,
)

CUSTOM_AREA_DESCRIPTION = SelectEntityDescription(
    key="custom_cleaning_area",
    translation_key="custom_cleaning_area",
    entity_registry_enabled_default=False,
)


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
            MaticSavedPlanSelect(entry),
            MaticCustomAreaSelect(entry),
        ]
    )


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


class MaticSavedPlanSelect(MaticPlanDataEntity, SelectEntity):
    """Choose the named saved plan used by run/preview/retry entities."""

    entity_description = SAVED_PLAN_DESCRIPTION

    def __init__(self, entry: MaticConfigEntry) -> None:
        super().__init__(entry)
        self._serial_number = self.session.info.serial_number
        self._history = entry.runtime_data.cleaning_plans
        self._attr_unique_id = f"{self._serial_number}_saved_cleaning_plan"

    def _stores(self) -> Iterable[Store[Any]]:
        return ()

    @property
    def options(self) -> list[str]:
        """Return enabled human-readable plan names."""
        return [
            plan.get("name", plan_id)
            for plan_id, plan in self._history.catalog.plans(
                self._serial_number
            ).items()
            if plan_setting(plan, "enabled")
        ]

    @property
    def current_option(self) -> str | None:
        """Return the selected plan's human-readable name."""
        value = self._history.history.snapshot(self._serial_number)[
            "selected_plan_name"
        ]
        return str(value) if value is not None else None

    async def async_select_option(self, option: str) -> None:
        """Select a saved plan by its displayed name."""
        plan = self._history.catalog.plan(self._serial_number, option)
        await self._history.catalog.async_select_plan(self._serial_number, plan["id"])


class MaticCustomAreaSelect(MaticPlanDataEntity, SelectEntity):
    """Choose the private saved area used by the native clean-area button."""

    entity_description = CUSTOM_AREA_DESCRIPTION

    def __init__(self, entry: MaticConfigEntry) -> None:
        super().__init__(entry)
        self._serial_number = self.session.info.serial_number
        self._areas = entry.runtime_data.cleaning_plans
        self._attr_unique_id = f"{self._serial_number}_custom_cleaning_area"

    def _stores(self) -> Iterable[Store[Any]]:
        return ()

    @property
    def options(self) -> list[str]:
        """Return human-readable saved-area names."""
        return [
            str(area.get("name", area_id))
            for area_id, area in self._areas.catalog.areas(self._serial_number).items()
        ]

    @property
    def current_option(self) -> str | None:
        """Return the selected area's human-readable name."""
        value = self._areas.history.snapshot(self._serial_number)["selected_area_name"]
        return str(value) if value is not None else None

    async def async_select_option(self, option: str) -> None:
        """Select a saved custom area by its displayed name."""
        area = self._areas.catalog.area(self._serial_number, option)
        await self._areas.catalog.async_select_area(self._serial_number, area["id"])
