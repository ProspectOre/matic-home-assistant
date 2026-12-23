"""Base entity for Matic Hermes."""

from __future__ import annotations

from collections.abc import Awaitable, Iterable
from typing import Any
from urllib.parse import urljoin

from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.entity import Entity
from homeassistant.util import slugify

from . import MaticConfigEntry
from .client import MaticError
from .const import DOMAIN, MATIC_MAP_URL_PATH
from .stores import Store


def hostname_suffix(hostname: str) -> str:
    """Return the last four characters of a robot's bare host name."""
    return hostname.rstrip(".").removesuffix(".local")[-4:]


class MaticEntity(Entity):
    """Base Matic Hermes entity.

    It shows what the session's stores hold, writes its state when one it
    reads changes, and is unavailable while the robot cannot be reached.
    """

    _attr_has_entity_name = True
    _attr_should_poll = False

    def __init__(self, entry: MaticConfigEntry) -> None:
        self._config_entry = entry
        self.session = entry.runtime_data.session
        info = self.session.info
        # Constructor keywords work with both TypedDict and dataclass DeviceInfo.
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, info.serial_number)},
            manufacturer="Matic",
            model="Robot",
            configuration_url=_configuration_url(entry),
            hw_version=str(info.hardware_revision),
            sw_version=(
                self.session.telemetry.value.software_version
                or self.session.state.value.operational.software_version
            ),
            **(
                {"name": info.name}
                if info.name
                else {
                    "translation_key": "robot",
                    "translation_placeholders": {
                        "suffix": hostname_suffix(info.hostname)
                    },
                }
            ),
        )
        self._matic_serial = info.serial_number

    def _stores(self) -> Iterable[Store[Any]]:
        """Return the stores this entity shows; it is written when one changes."""
        return (self.session.state,)

    async def async_added_to_hass(self) -> None:
        """Follow the robot's reachability and the stores this entity shows."""
        await super().async_added_to_hass()
        stores = {id(store): store for store in (self.session.error, *self._stores())}
        for store in stores.values():
            self.async_on_remove(store.subscribe(self._handle_store_update))

    async def _async_change_setting(self, change: Awaitable[None]) -> None:
        """Change a robot setting, then show the value the robot has.

        It is read again after a change the robot did not confirm too, because
        the robot may have kept another value than the one sent.
        """
        try:
            await change
        except MaticError:
            confirmed = False
        else:
            confirmed = True
        await self.session.heartbeat.async_request_full_refresh()
        if not confirmed:
            raise HomeAssistantError(
                translation_domain=DOMAIN, translation_key="setting_unconfirmed"
            )

    @callback
    def _handle_store_update(self) -> None:
        """Write the entity's state after a store it shows changed."""
        self.async_write_ha_state()

    async def async_update(self) -> None:
        """Read the robot again when Home Assistant asks for an update."""
        await self.session.heartbeat.async_request_refresh()

    @property
    def available(self) -> bool:
        """Return whether the robot can be reached."""
        return self.session.error.value is None

    @property
    def suggested_object_id(self) -> str | None:
        """Anchor object ids to stable keys instead of translated names.

        The registry prefixes the device name itself for named entities, so
        the returned id must stay unprefixed; the vacuum returns None so it
        becomes the bare device name.
        """
        unique_id = self.unique_id
        if unique_id is None:
            return None
        key = unique_id.removeprefix(f"{self._matic_serial}_")
        if key == "vacuum":
            return None
        return slugify(key)


def _configuration_url(entry: MaticConfigEntry) -> str | None:
    """Link to the panel through a base URL configured for this HA instance."""
    hass = getattr(entry, "hass", None)
    config = getattr(hass, "config", None)
    base_url = getattr(config, "external_url", None) or getattr(
        config, "internal_url", None
    )
    if not base_url:
        return None
    return urljoin(f"{base_url.rstrip('/')}/", MATIC_MAP_URL_PATH)


class MaticPlanDataEntity(MaticEntity):
    """A Matic entity that also shows the robot's saved plans, areas or history.

    Name it before any other Matic base, so it subscribes after them.
    """

    async def async_added_to_hass(self) -> None:
        """Follow the robot's saved plan data as well."""
        await super().async_added_to_hass()
        plans = self._config_entry.runtime_data.cleaning_plans
        self.async_on_remove(
            plans.repository.async_add_listener(
                self._matic_serial, self._handle_plan_data_update
            )
        )

    @callback
    def _handle_plan_data_update(self) -> None:
        """Write the entity's state after the saved plan data changed."""
        self.async_write_ha_state()
