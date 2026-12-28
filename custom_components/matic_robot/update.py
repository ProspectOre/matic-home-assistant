"""The robot's software update."""

from __future__ import annotations

import asyncio
from collections.abc import Iterable
from typing import Any, Final

from homeassistant.components.update import (
    UpdateDeviceClass,
    UpdateEntity,
    UpdateEntityDescription,
    UpdateEntityFeature,
)
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import translation
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from . import MaticConfigEntry
from .client import INSTALLABLE_UPDATE_STATES, MaticError
from .const import DOMAIN
from .entity import MaticEntity
from .robot_care import async_install_update
from .stores import Store

PARALLEL_UPDATES = 0

# The robot counts its download, which the heartbeat reads too seldom to show.
FOLLOW_INTERVAL_SECONDS = 10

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
    "The robot also installs updates by itself. Install starts this one now, and "
    "the robot may be unavailable until it is done."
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
    """Set up the software update entity."""
    async_add_entities([MaticFirmwareUpdate(entry)])


class MaticFirmwareUpdate(MaticEntity, UpdateEntity):
    """Show and install the update the robot has waiting.

    A robot that doesn't name the waiting release reads as "Newer than
    {installed}" in the user's language. That text changes with the installed
    version or the language, so a Skip lasts until the robot installs an
    update; with no installed version it stays "Newer firmware" and Home
    Assistant reports no state.
    """

    entity_description = UPDATE_DESCRIPTION
    _attr_supported_features = (
        UpdateEntityFeature.INSTALL | UpdateEntityFeature.PROGRESS
    )

    def __init__(self, entry: MaticConfigEntry) -> None:
        super().__init__(entry)
        self._following: asyncio.Task[None] | None = None
        self._release: str | None = None
        self._attr_unique_id = f"{self.session.info.serial_number}_firmware"

    def _stores(self) -> Iterable[Store[Any]]:
        return (self.session.state, self.session.telemetry)

    async def async_added_to_hass(self) -> None:
        """Follow an update that is already running."""
        await super().async_added_to_hass()
        self.async_on_remove(self._stop_following)
        self._keep_release()
        self._follow_progress()

    @callback
    def _handle_store_update(self) -> None:
        self._keep_release()
        self._follow_progress()
        super()._handle_store_update()

    @callback
    def _keep_release(self) -> None:
        """Keep the waiting release's name, which the robot drops once it installs it."""
        telemetry = self.session.telemetry.value
        if telemetry.update_state == "available" or not self._update_pending:
            self._release = telemetry.update_release

    @callback
    def _follow_progress(self) -> None:
        """Read the progress often while an update runs, whoever started it."""
        if self.in_progress and (self._following is None or self._following.done()):
            self._following = self._config_entry.async_create_background_task(
                self.hass, self._async_follow(), f"{DOMAIN} software update"
            )

    @callback
    def _stop_following(self) -> None:
        if self._following is not None:
            self._following.cancel()

    async def _async_follow(self) -> None:
        while self.in_progress:
            await asyncio.sleep(FOLLOW_INTERVAL_SECONDS)
            try:
                status = await self.session.client.care.async_get_update()
            except MaticError:
                # The robot restarts to finish; its state is read once it is back.
                continue
            self.session.heartbeat.async_publish_update(status)
        await self.session.heartbeat.async_request_full_refresh()

    async def async_install(
        self, version: str | None, backup: bool, **kwargs: Any
    ) -> None:
        """Install the waiting update."""
        await async_install_update(self._config_entry)
        await self.session.heartbeat.async_request_full_refresh()

    @property
    def in_progress(self) -> bool:
        """Return whether the robot is installing an update."""
        return self.session.telemetry.value.update_state == "progress"

    @property
    def update_percentage(self) -> int | None:
        """Return how much of the update the robot has downloaded."""
        return self.session.telemetry.value.update_percentage

    def version_is_newer(self, latest_version: str, installed_version: str) -> bool:
        """Go by the robot, whose release name need not be a version number."""
        return self._update_pending

    @property
    def installed_version(self) -> str | None:
        """Return the robot's current firmware version."""
        return (
            self.session.telemetry.value.software_version
            or self.session.state.value.operational.software_version
        )

    @property
    def latest_version(self) -> str | None:
        """Return the waiting release, or say that there is one."""
        installed = self.installed_version
        if not self._update_pending:
            return installed
        if self._release:
            return self._release
        cached = self._common_translations()
        if installed is None:
            return cached.get(
                PENDING_FIRMWARE_VERSION_UNKNOWN_KEY, PENDING_FIRMWARE_VERSION_UNKNOWN
            )
        marker = cached.get(PENDING_FIRMWARE_VERSION_KEY, PENDING_FIRMWARE_VERSION)
        return marker.replace("{installed}", installed)

    @property
    def release_summary(self) -> str | None:
        """Say what Install does while an update waits."""
        if not self._update_pending:
            return None
        return self._common_translations().get(
            FIRMWARE_RELEASE_SUMMARY_KEY, FIRMWARE_RELEASE_SUMMARY
        )

    @property
    def _update_pending(self) -> bool:
        state = self.session.telemetry.value.update_state
        return state in INSTALLABLE_UPDATE_STATES or state == "progress"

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
