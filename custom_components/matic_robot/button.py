"""Saved cleaning-plan controls for Matic robots."""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any

from homeassistant.components.button import ButtonEntity
from homeassistant.const import ATTR_ENTITY_ID, EntityCategory
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.util import slugify

from . import MaticConfigEntry
from .const import DOMAIN
from .entity import MaticEntity, MaticPlanDataEntity
from .occupancy import entry_vacuum_entity_id
from .photo_routes import PhotoRoute
from .plan_model import plan_floor_token, room_cadence_identity
from .robot_controls import RobotControls
from .service_names import SERVICE_RUN_PHOTO_TOUR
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
            MaticPlanButton(entry),
            MaticAreaButton(entry),
            MaticWifiSurveyClearButton(entry),
            MaticTakePhotoButton(entry),
        ]
    )
    _track_photo_routes(hass, entry, async_add_entities)


def _track_photo_routes(
    hass: HomeAssistant,
    entry: MaticConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Keep one button per saved photo route."""
    routes = entry.runtime_data.photo_routes
    serial_number = entry.runtime_data.session.info.serial_number
    prefix = f"{serial_number}_photo_route_"
    added: set[str] = set()

    @callback
    def async_sync() -> None:
        saved = {route.route_id: route for route in routes.all}
        registry = er.async_get(hass)
        for item in er.async_entries_for_config_entry(registry, entry.entry_id):
            if item.unique_id.startswith(prefix) and (
                item.unique_id.removeprefix(prefix) not in saved
            ):
                registry.async_remove(item.entity_id)
        added.intersection_update(saved)
        new = [route for route_id, route in saved.items() if route_id not in added]
        added.update(route.route_id for route in new)
        if new:
            async_add_entities(
                MaticPhotoRouteButton(entry, route, prefix) for route in new
            )

    entry.async_on_unload(routes.async_add_listener(async_sync))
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


class _MaticFloorBoundButton(_MaticRobotButton):
    """Refresh a button only when live floor coherence crosses an edge."""

    def __init__(self, entry: MaticConfigEntry) -> None:
        super().__init__(entry)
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
        """Remember the coherence this write publishes."""
        self._published_floor_coherent = self._floor_coherent()
        super()._handle_store_update()

    @callback
    def _async_floor_coherence_updated(self) -> None:
        """Suppress ordinary tile and stream notifications."""
        floor_coherent = self._floor_coherent()
        if floor_coherent == self._published_floor_coherent:
            return
        self._published_floor_coherent = floor_coherent
        self.async_write_ha_state()


class MaticPlanButton(MaticPlanDataEntity, _MaticFloorBoundButton):
    """Run the default saved plan for this robot."""

    _attr_translation_key = "run_selected_plan"

    def __init__(self, entry: MaticConfigEntry) -> None:
        super().__init__(entry)
        self._serial_number = self.session.info.serial_number
        self._plans = entry.runtime_data.cleaning_plans
        self._attr_unique_id = f"{self._serial_number}_run_selected_plan"

    @property
    def available(self) -> bool:
        """Offer the button only while the default plan can run."""
        if not super().available:
            return False
        floor_plan = self.session.floor.value
        if not self._floor_coherent() or floor_plan is None:
            return False
        room_map = {room.id: room.name for room in floor_plan.rooms}
        try:
            self._plans.planning.preview(
                self._serial_number,
                room_map,
                floor_token=plan_floor_token(floor_plan),
                room_identities={
                    room.id: room_cadence_identity(floor_plan, room.id)
                    for room in floor_plan.rooms
                },
                floor_plan=floor_plan,
            )
        except KeyError, ValueError:
            return False
        return True

    async def async_press(self) -> None:
        """Run the default plan the way it is saved."""
        await self.hass.services.async_call(
            DOMAIN,
            "run_selected_plan",
            {ATTR_ENTITY_ID: self._vacuum_entity_id()},
            blocking=True,
            context=self._context,
        )


class MaticAreaButton(MaticPlanDataEntity, _MaticFloorBoundButton):
    """Run the custom area selected on the Matic device page."""

    _attr_translation_key = "clean_selected_area"
    _attr_entity_registry_enabled_default = False

    def __init__(self, entry: MaticConfigEntry) -> None:
        super().__init__(entry)
        self._serial_number = self.session.info.serial_number
        self._areas = entry.runtime_data.cleaning_plans
        self._attr_unique_id = f"{self._serial_number}_clean_selected_area"

    @property
    def available(self) -> bool:
        """Expose the action only while a current custom area can be resolved."""
        if not super().available or not self._floor_coherent():
            return False
        try:
            self._areas.catalog.area(self._serial_number)
        except KeyError:
            return False
        return True

    async def async_press(self) -> None:
        """Run the selected private custom area through the validated action."""
        area = self._areas.catalog.area(self._serial_number)
        await self.hass.services.async_call(
            DOMAIN,
            "clean_area",
            {
                ATTR_ENTITY_ID: self._vacuum_entity_id(),
                "area": area["id"],
            },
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

    def __init__(self, entry: MaticConfigEntry, route: PhotoRoute, prefix: str) -> None:
        super().__init__(entry)
        self._routes = entry.runtime_data.photo_routes
        self._route_id = route.route_id
        self._attr_name = route.name
        self._attr_unique_id = f"{prefix}{route.route_id}"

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
