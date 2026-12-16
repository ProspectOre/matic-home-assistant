"""Read-only firmware update surface for Matic Hermes."""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any, Final

from homeassistant.components.update import (
    UpdateDeviceClass,
    UpdateEntity,
    UpdateEntityDescription,
)
from homeassistant.core import HomeAssistant
from homeassistant.helpers import translation
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from . import MaticConfigEntry
from .const import DOMAIN
from .entity import MaticEntity
from .stores import Store

PARALLEL_UPDATES = 0

# Home Assistant core loads the ``common`` translations before entry setup and
# again on a language change, so the entity reads them from its cache. The
# English values below are the fallback while the cache lacks a key.
PENDING_FIRMWARE_VERSION_KEY: Final = (
    f"component.{DOMAIN}.common.pending_firmware_version"
)
PENDING_FIRMWARE_VERSION_UNKNOWN_KEY: Final = (
    f"component.{DOMAIN}.common.pending_firmware_version_unknown"
)
FIRMWARE_RELEASE_SUMMARY_KEY: Final = (
    f"component.{DOMAIN}.common.firmware_release_summary"
)
PENDING_FIRMWARE_VERSION: Final = "Newer than {installed}"
PENDING_FIRMWARE_VERSION_UNKNOWN: Final = "Newer firmware"
FIRMWARE_RELEASE_SUMMARY: Final = (
    "The robot installs firmware updates itself; Home Assistant only reports "
    "that one is waiting."
)

UPDATE_DESCRIPTION = UpdateEntityDescription(
    key="firmware",
    translation_key="firmware",
    device_class=UpdateDeviceClass.FIRMWARE,
)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: MaticConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up the read-only Matic firmware update entity."""
    async_add_entities([MaticFirmwareUpdate(entry)])


class MaticFirmwareUpdate(MaticEntity, UpdateEntity):
    """Surface robot-managed OTA state in Home Assistant's update UI.

    The robot never reports the target version over Hermes, so a pending
    OTA reads as "Newer than {installed}" in the user's language. The marker
    changes when the installed version or the language changes, so a Skip
    lasts until the robot installs firmware; with no installed version it
    stays "Newer firmware" and Home Assistant reports no state. Installs stay
    robot-managed.
    """

    entity_description = UPDATE_DESCRIPTION

    def __init__(self, entry: MaticConfigEntry) -> None:
        super().__init__(entry)
        self._attr_unique_id = f"{self.session.info.serial_number}_firmware"

    def _stores(self) -> Iterable[Store[Any]]:
        return (self.session.state, self.session.telemetry)

    @property
    def installed_version(self) -> str | None:
        """Return the robot's current firmware version."""
        return (
            self.session.telemetry.value.software_version
            or self.session.state.value.operational.software_version
        )

    @property
    def latest_version(self) -> str | None:
        """Return a translated pending marker while the robot reports an OTA."""
        installed = self.installed_version
        if not self._update_pending:
            return installed
        cached = self._common_translations()
        if installed is None:
            return cached.get(
                PENDING_FIRMWARE_VERSION_UNKNOWN_KEY, PENDING_FIRMWARE_VERSION_UNKNOWN
            )
        marker = cached.get(PENDING_FIRMWARE_VERSION_KEY, PENDING_FIRMWARE_VERSION)
        return marker.replace("{installed}", installed)

    @property
    def release_summary(self) -> str | None:
        """Say who installs the pending update while the robot reports one."""
        if not self._update_pending:
            return None
        return self._common_translations().get(
            FIRMWARE_RELEASE_SUMMARY_KEY, FIRMWARE_RELEASE_SUMMARY
        )

    @property
    def _update_pending(self) -> bool:
        return self.session.telemetry.value.update_state == "available"

    def _common_translations(self) -> dict[str, str]:
        return translation.async_get_cached_translations(
            self.hass, self.hass.config.language, "common", DOMAIN
        )

    @property
    def extra_state_attributes(self) -> dict[str, object]:
        """Expose the robot's own updater state for automations."""
        telemetry = self.session.telemetry.value
        return {
            # Matic Map's Robot settings shows the installed version.
            "matic_entry_id": self._config_entry.entry_id,
            "matic_detail": "firmware",
            "update_state": telemetry.update_state,
            "update_channel": (
                telemetry.update_channel
                or self.session.state.value.operational.release_channel
            ),
        }
