"""Buttons for Matic robots, with one per saved plan, area and photo route."""

from __future__ import annotations

from abc import abstractmethod
from collections.abc import Callable, Iterable, Mapping
from contextlib import suppress
from functools import partial
from typing import Any

from homeassistant.components.button import ButtonEntity
from homeassistant.components.button.const import ButtonDeviceClass
from homeassistant.const import ATTR_ENTITY_ID, EntityCategory
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.util import slugify

from . import MaticConfigEntry
from .const import AREA_BUTTON_KEY, DOMAIN, PLAN_BUTTON_KEY
from .entity import MaticEntity, MaticPlanDataEntity
from .occupancy import entry_vacuum_entity_id
from .plan_model import plan_floor_token, plan_setting, room_cadence_identity
from .robot_care import async_restart_robot
from .robot_controls import RobotControls
from .service_names import (
    SERVICE_CLEAN_AREA,
    SERVICE_RUN_PHOTO_TOUR,
    SERVICE_RUN_SELECTED_PLAN,
)
from .stores import Store

PARALLEL_UPDATES = 0


async def async_setup_entry(
    hass: HomeAssistant,
    entry: MaticConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up verified Matic command buttons."""
    async_add_entities(
        [
            MaticWifiSurveyClearButton(entry),
            MaticTakePhotoButton(entry),
            MaticRestartButton(entry),
        ]
    )
    runtime = entry.runtime_data
    serial_number = runtime.session.info.serial_number
    catalog = runtime.cleaning_plans.catalog
    listen_to_plans = partial(
        runtime.cleaning_plans.repository.async_add_listener, serial_number
    )
    _track_saved_items(
        hass,
        entry,
        async_add_entities,
        f"{serial_number}_{PLAN_BUTTON_KEY}_",
        partial(catalog.plan_names, serial_number),
        partial(MaticPlanButton, entry),
        listen_to_plans,
    )
    _track_saved_items(
        hass,
        entry,
        async_add_entities,
        f"{serial_number}_{AREA_BUTTON_KEY}_",
        partial(catalog.area_names, serial_number),
        partial(MaticAreaButton, entry),
        listen_to_plans,
    )
    routes = runtime.photo_routes
    _track_saved_items(
        hass,
        entry,
        async_add_entities,
        f"{serial_number}_photo_route_",
        lambda: {route.route_id: route.name for route in routes.all},
        partial(MaticPhotoRouteButton, entry),
        routes.async_add_listener,
    )


def _track_saved_items(
    hass: HomeAssistant,
    entry: MaticConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
    prefix: str,
    names: Callable[[], Mapping[str, str]],
    create: Callable[[str, str], ButtonEntity],
    listen: Callable[[Callable[[], None]], Callable[[], None]],
) -> None:
    """Keep one button per saved item, whose unique ID is prefix and item ID.

    ``names`` returns each saved item's name by ID, and ``create`` makes the
    button for one ID and name.
    """
    added: set[str] = set()

    @callback
    def async_sync() -> None:
        saved = names()
        registry = er.async_get(hass)
        for item in er.async_entries_for_config_entry(registry, entry.entry_id):
            if item.unique_id.startswith(prefix) and (
                item.unique_id.removeprefix(prefix) not in saved
            ):
                registry.async_remove(item.entity_id)
        added.intersection_update(saved)
        new = [item_id for item_id in saved if item_id not in added]
        added.update(new)
        if new:
            async_add_entities(create(item_id, saved[item_id]) for item_id in new)

    entry.async_on_unload(listen(async_sync))
    async_sync()


class _MaticRobotButton(MaticEntity, ButtonEntity):
    """A button that acts through the entry's vacuum entity."""

    def _vacuum_entity_id(self) -> str:
        """Find the vacuum entity owned by this config entry."""
        entity_id = entry_vacuum_entity_id(self.hass, self._config_entry.entry_id)
        if entity_id is None:
            raise HomeAssistantError(
                "The selected robot is unavailable",
                translation_domain=DOMAIN,
                translation_key="robot_unavailable",
            )
        return entity_id


class _MaticSavedItemButton(MaticPlanDataEntity, _MaticRobotButton):
    """Clean one saved plan or custom area, named after it.

    It needs the robot on its current map, and reads what it shows again only
    when the plans, the floor or that condition changes.
    """

    # The placeholder of the translated name.
    _placeholder: str

    def __init__(self, entry: MaticConfigEntry, item_id: str, name: str) -> None:
        super().__init__(entry)
        self._serial_number = self.session.info.serial_number
        self._plans = entry.runtime_data.cleaning_plans
        self._item_id = item_id
        self._item_name = name
        self._attr_translation_placeholders = {self._placeholder: name}
        self._published_floor_coherent = self._floor_coherent()

    @abstractmethod
    def _names(self) -> Mapping[str, str]:
        """Return the names of the saved items this kind of button runs."""

    @callback
    def _refresh(self) -> None:
        """Read what the state shows again, before it is written."""
        self._published_floor_coherent = self._floor_coherent()

    def _floor_coherent(self) -> bool:
        floor_plan = self.session.floor.value
        return bool(
            floor_plan is not None
            and floor_plan.rooms
            and self._config_entry.runtime_data.slam_map.floor_plan_is_current(
                floor_plan
            )
        )

    async def async_added_to_hass(self) -> None:
        """Follow the floor identity that availability depends on."""
        await super().async_added_to_hass()
        self.async_on_remove(
            self._config_entry.runtime_data.slam_map.async_add_listener(
                self._async_floor_coherence_updated
            )
        )

    def _stores(self) -> Iterable[Store[Any]]:
        return (self.session.floor,)

    @callback
    def _handle_store_update(self) -> None:
        self._refresh()
        super()._handle_store_update()

    @callback
    def _async_floor_coherence_updated(self) -> None:
        """Suppress ordinary tile and stream notifications."""
        if self._floor_coherent() != self._published_floor_coherent:
            self._refresh()
            self.async_write_ha_state()

    @callback
    def _handle_plan_data_update(self) -> None:
        """Follow the item's name; a deleted item's button is being removed."""
        name = self._names().get(self._item_id)
        if name is None:
            return
        if name != self._item_name:
            self._item_name = name
            self._attr_translation_placeholders = {self._placeholder: name}
            # Core keeps the name it built from the old placeholders.
            self.__dict__.pop("name", None)
        self._refresh()
        super()._handle_plan_data_update()


class MaticPlanButton(_MaticSavedItemButton):
    """Run one saved plan."""

    _attr_translation_key = "run_plan"
    _placeholder = "plan"
    _unrecorded_attributes = frozenset(
        {"plan_id", "plan_name", "plan_enabled", "next_room"}
    )

    def __init__(self, entry: MaticConfigEntry, plan_id: str, name: str) -> None:
        super().__init__(entry, plan_id, name)
        self._attr_unique_id = f"{self._serial_number}_{PLAN_BUTTON_KEY}_{plan_id}"
        self._enabled = False
        self._refresh()

    @property
    def suggested_object_id(self) -> str:
        """Name the entity ID after the plan rather than its random ID."""
        return slugify(f"run {self._item_name}")

    def _names(self) -> Mapping[str, str]:
        return self._plans.catalog.plan_names(self._serial_number)

    @callback
    def _refresh(self) -> None:
        """Preview the plan's next run, or nothing while it can't run."""
        super()._refresh()
        self._preview: dict[str, Any] | None = None
        # A deleted plan's button can still see the map change before it goes.
        with suppress(KeyError):
            plan = self._plans.catalog.plan(self._serial_number, self._item_id)
            self._enabled = bool(plan_setting(plan, "enabled"))
        floor_plan = self.session.floor.value
        if not self._published_floor_coherent or floor_plan is None:
            return
        with suppress(KeyError, ValueError):
            self._preview = self._plans.planning.preview(
                self._serial_number,
                {room.id: room.name for room in floor_plan.rooms},
                self._item_id,
                floor_token=plan_floor_token(floor_plan),
                room_identities={
                    room.id: room_cadence_identity(floor_plan, room.id)
                    for room in floor_plan.rooms
                },
                floor_plan=floor_plan,
            )

    @property
    def available(self) -> bool:
        """Offer the button only while the plan can run."""
        return super().available and self._preview is not None

    @property
    def capability_attributes(self) -> dict[str, Any]:
        """Name the plan for Matic Map, also while the button is unavailable."""
        return {
            "plan_id": self._item_id,
            "plan_name": self._item_name,
            "plan_enabled": self._enabled,
        }

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Name the room or custom area the next run starts with."""
        preview = self._preview or {}
        steps = preview.get("entries") or preview.get("rooms")
        return {"next_room": steps[0]["name"] if steps else None}

    async def async_press(self) -> None:
        """Run the plan the way it is saved."""
        await self.hass.services.async_call(
            DOMAIN,
            SERVICE_RUN_SELECTED_PLAN,
            {ATTR_ENTITY_ID: self._vacuum_entity_id(), "plan": self._item_id},
            blocking=True,
            context=self._context,
        )


class MaticAreaButton(_MaticSavedItemButton):
    """Clean one saved custom area."""

    _attr_translation_key = "clean_area"
    _placeholder = "area"

    def __init__(self, entry: MaticConfigEntry, area_id: str, name: str) -> None:
        super().__init__(entry, area_id, name)
        self._attr_unique_id = f"{self._serial_number}_{AREA_BUTTON_KEY}_{area_id}"

    @property
    def suggested_object_id(self) -> str:
        """Name the entity ID after the area rather than its random ID."""
        return slugify(f"clean {self._item_name}")

    def _names(self) -> Mapping[str, str]:
        return self._plans.catalog.area_names(self._serial_number)

    @property
    def available(self) -> bool:
        """Offer the button only while the robot is on its current map."""
        return super().available and self._published_floor_coherent

    async def async_press(self) -> None:
        """Clean the area with its saved settings."""
        await self.hass.services.async_call(
            DOMAIN,
            SERVICE_CLEAN_AREA,
            {ATTR_ENTITY_ID: self._vacuum_entity_id(), "area": self._item_id},
            blocking=True,
            context=self._context,
        )


class MaticWifiSurveyClearButton(MaticEntity, ButtonEntity):
    """Forget the collected Wi-Fi survey, for example after moving a router."""

    _attr_translation_key = "clear_wifi_survey"
    _attr_entity_category = EntityCategory.CONFIG

    def __init__(self, entry: MaticConfigEntry) -> None:
        super().__init__(entry)
        self._survey = entry.runtime_data.wifi_survey
        self._attr_unique_id = f"{self.session.info.serial_number}_clear_wifi_survey"

    def _stores(self) -> Iterable[Store[Any]]:
        return ()

    async def async_press(self) -> None:
        """Delete every stored signal cell."""
        self._survey.clear()


class MaticRestartButton(MaticEntity, ButtonEntity):
    """Restart the robot while it has nothing to do."""

    _attr_device_class = ButtonDeviceClass.RESTART
    _attr_entity_category = EntityCategory.CONFIG

    def __init__(self, entry: MaticConfigEntry) -> None:
        super().__init__(entry)
        self._attr_unique_id = f"{self.session.info.serial_number}_restart"

    def _stores(self) -> Iterable[Store[Any]]:
        return ()

    async def async_press(self) -> None:
        """Restart the robot, unless that would end what it is doing."""
        await async_restart_robot(self._config_entry)


class MaticTakePhotoButton(_MaticRobotButton):
    """Ask the robot to take a photo with its camera."""

    _attr_translation_key = "take_photo"

    def __init__(self, entry: MaticConfigEntry) -> None:
        super().__init__(entry)
        self._photos = entry.runtime_data.photos
        self._attr_unique_id = f"{self.session.info.serial_number}_take_photo"

    def _stores(self) -> Iterable[Store[Any]]:
        return ()

    async def async_press(self) -> None:
        """Send the snap emote, then read the photo once the robot saves it."""
        robot = RobotControls(self.hass, self._config_entry, self._vacuum_entity_id())
        if robot.reachable:
            await robot.async_take_photo()
        self._config_entry.async_create_background_task(
            self.hass,
            self._photos.async_refresh_after_snap(),
            f"{DOMAIN} photo read after snap",
        )


class MaticPhotoRouteButton(_MaticRobotButton):
    """Run one saved photo route."""

    _attr_translation_key = "photo_route"

    def __init__(self, entry: MaticConfigEntry, route_id: str, name: str) -> None:
        super().__init__(entry)
        self._routes = entry.runtime_data.photo_routes
        self._route_id = route_id
        self._attr_name = name
        serial_number = self.session.info.serial_number
        self._attr_unique_id = f"{serial_number}_photo_route_{route_id}"

    @property
    def suggested_object_id(self) -> str:
        """Name the entity ID after the route rather than its random ID."""
        return slugify(f"photo route {self._attr_name}")

    def _stores(self) -> Iterable[Store[Any]]:
        return ()

    async def async_added_to_hass(self) -> None:
        """Follow the route's name."""
        await super().async_added_to_hass()
        self.async_on_remove(self._routes.async_add_listener(self._async_route_saved))

    @callback
    def _async_route_saved(self) -> None:
        route = self._routes.get(self._route_id)
        if route is not None and route.name != self._attr_name:
            self._attr_name = route.name
            self.async_write_ha_state()

    async def async_press(self) -> None:
        """Run the route, which docks the robot at the end.

        A person pressing the button may look again at once; an automation
        pressing it waits for the cooldown.
        """
        await self.hass.services.async_call(
            DOMAIN,
            SERVICE_RUN_PHOTO_TOUR,
            {
                ATTR_ENTITY_ID: self._vacuum_entity_id(),
                "route": self._route_id,
                "skip_cooldown": bool(self._context and self._context.user_id),
            },
            blocking=True,
            context=self._context,
        )
