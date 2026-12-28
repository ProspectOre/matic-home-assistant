"""Matic Robot integration for Home Assistant."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable, Coroutine
from dataclasses import dataclass, field
from functools import partial
from typing import Any

from homeassistant.config_entries import ConfigEntry, ConfigEntryState
from homeassistant.const import CONF_HOST, CONF_PORT
from homeassistant.core import HomeAssistant
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.start import async_at_started
from homeassistant.helpers.typing import ConfigType
from homeassistant.util import dt as dt_util

from . import session_listeners
from .activity_events import ActivityEvents
from .area_binding_repairs import async_delete_custom_area_issue
from .before_after_photos import BeforeAfterPhotos
from .blueprint_update import async_check_blueprints
from .client import (
    CleaningMode,
    CoverageSetting,
    FloorPlan,
    HermesCredential,
    MaticHermesClient,
)
from .const import (
    CONF_CERTIFICATE_FINGERPRINT,
    CONF_CLEANING_MODE,
    CONF_COVERAGE_SETTING,
    CONF_HERMES_CREDENTIAL,
    CONF_HOSTNAME,
    CONF_INCLUDE_NATIVE_CLEANINGS,
    CONF_SERIAL_NUMBER,
    DATA_FIRMWARE_TRACKER,
    DATA_LLM_API,
    DATA_PLAN_MANAGER,
    DOMAIN,
    PLATFORMS,
)
from .default_plan_upgrade import (
    async_delete_defaults_issue,
    async_upgrade_default_entities,
)
from .firmware import FirmwareTracker
from .floor_sync import AreaBindingSync, async_follow_slam_mission
from .frontend import (
    async_register_frontend,
    clear_slam_scene_cache,
    track_floor_layers,
)
from .hazard_tracker import HazardTracker
from .live_coverage import LiveCoverage
from .llm import async_register_matic_llm_api
from .media_source import existing_photo_attachment_source
from .migrations import (
    async_create_upgrade_issue,
    async_migrate_entry,
    async_remove_retired_entities,
)
from .native_history_sync import NativeHistorySync, async_resume_native_reconciliation
from .observed_rooms import async_keep_rooms_left
from .photo_library import PhotoLibrary, async_remove_photos
from .photo_records import PhotoPlace
from .photo_routes import PhotoRoutes
from .photo_tours import PhotoTours
from .plan_name_repairs import async_delete_unnamed_plan_issue
from .plan_schedules import PlanScheduleRunner, PlanSchedules
from .plan_storage import PlanStoreTooOldError
from .plans import CleaningPlanManager, async_get_plan_manager
from .restart import async_recover_managed_run
from .robot_health import async_delete_robot_alert_issues
from .run_trails import RunTrails
from .schedule_journal import (
    async_remove_schedule_edits,
    async_restore_schedule_edits,
)
from .services import async_register_services
from .session import RobotSession
from .slam_history import SlamHistoryStore
from .slam_history_collector import async_collect_slam_history
from .slam_map_store import SlamMapStore
from .slam_view_data import observe_trail
from .tiptoe import async_remove_tiptoe
from .vacuum_catalog import (
    FloorSegmentCatalog,
    async_load_floor_catalogs,
    async_remove_floor_catalogs,
)
from .viewpoints import Viewpoints
from .wifi_survey import WifiSurveyStore
from .workspace_socket import workspace_socket

__all__ = ["async_migrate_entry"]

_LOGGER = logging.getLogger(__name__)


type _CleanupStep = tuple[str, Callable[[], Awaitable[None]]]


def _store_shutdowns(
    photos: PhotoLibrary | None,
    wifi_survey: WifiSurveyStore | None,
    slam_history: SlamHistoryStore | None,
    slam_map: SlamMapStore | None,
) -> list[_CleanupStep]:
    """A setup failure can leave only some of the stores open."""
    steps: list[_CleanupStep] = []
    if photos is not None:
        steps.append(("photo library", photos.async_shutdown))
    if wifi_survey is not None:
        steps.append(("Wi-Fi survey", wifi_survey.async_shutdown))
    if slam_history is not None:
        steps.append(("map history", slam_history.async_shutdown))
    if slam_map is not None:
        steps.append(("map", slam_map.async_shutdown))
    return steps


async def _async_cleanup(steps: list[_CleanupStep]) -> None:
    """Finish independent shutdown steps even if one final write fails."""
    for name, step in steps:
        try:
            await step()
        except Exception as err:
            _LOGGER.warning(
                "Could not finish %s during cleanup (%s)", name, type(err).__name__
            )


@dataclass(slots=True)
class MaticRuntimeData:
    """Runtime data held by the config entry.

    ``cleaning_mode`` and ``coverage_setting`` are the defaults a clean
    started from Home Assistant uses; their select entities change them.
    """

    client: MaticHermesClient
    session: RobotSession
    cleaning_plans: CleaningPlanManager
    firmware_tracker: FirmwareTracker
    slam_map: SlamMapStore
    slam_history: SlamHistoryStore
    run_trails: RunTrails
    wifi_survey: WifiSurveyStore
    photos: PhotoLibrary
    viewpoints: Viewpoints
    photo_routes: PhotoRoutes
    plan_schedules: PlanSchedules
    hazards: HazardTracker
    before_after_photos: BeforeAfterPhotos
    cleaning_mode: CleaningMode = CleaningMode.BOTH
    coverage_setting: CoverageSetting = CoverageSetting.OPTIMAL
    photo_tours: PhotoTours = field(default_factory=PhotoTours)
    live_coverage: LiveCoverage = field(default_factory=LiveCoverage)
    room_catalog: FloorSegmentCatalog = field(default_factory=FloorSegmentCatalog)
    # Held while the robot's map is edited and read back.
    map_edits: asyncio.Lock = field(default_factory=asyncio.Lock)


MaticConfigEntry = ConfigEntry[MaticRuntimeData]
CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)


def _entry_update_listener(
    entry: MaticConfigEntry, plans: CleaningPlanManager, serial_number: str
) -> Callable[[HomeAssistant, MaticConfigEntry], Coroutine[Any, Any, None]]:
    """Apply options in place and reload when connection data changes."""
    loaded_entry_data = dict(entry.data)

    async def update(hass: HomeAssistant, updated: MaticConfigEntry) -> None:
        nonlocal loaded_entry_data
        if updated.data != loaded_entry_data:
            loaded_entry_data = dict(updated.data)
            hass.config_entries.async_schedule_reload(updated.entry_id)
            return
        await plans.ledger.async_set_native_cleanings_enabled(
            serial_number, updated.options.get(CONF_INCLUDE_NATIVE_CLEANINGS, True)
        )

    return update


async def _async_recover_after_failed_unload(
    hass: HomeAssistant, entry: MaticConfigEntry, serial_number: str
) -> None:
    """Resume ownership after HA finishes marking a failed unload."""
    while entry.state is ConfigEntryState.UNLOAD_IN_PROGRESS:  # noqa: ASYNC110 - lifecycle state changes after callback return
        await asyncio.sleep(0)
    if hass.is_stopping or entry.disabled_by:
        return
    await async_recover_managed_run(hass, entry, serial_number)


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Register integration services and the Map Studio frontend.

    Loading the plan file comes first: below the upgrade floor it raises
    before any store is written, and the integration does not start.
    """
    try:
        await async_register_services(hass)
    except PlanStoreTooOldError:
        async_create_upgrade_issue(hass)
        return False
    await async_register_frontend(hass)
    hass.data[DOMAIN][DATA_LLM_API] = async_register_matic_llm_api(hass)
    async_at_started(hass, async_check_blueprints)
    return True


def _client(
    hass: HomeAssistant,
    entry: MaticConfigEntry,
    observe: Callable[[dict[str, Any]], None],
) -> MaticHermesClient:
    """Build the robot client from the entry's connection data."""
    offset = dt_util.now().utcoffset()
    return MaticHermesClient(
        entry.data[CONF_HOST],
        entry.data[CONF_PORT],
        hostname=entry.data[CONF_HOSTNAME],
        serial_number=entry.data[CONF_SERIAL_NUMBER],
        certificate_fingerprint=entry.data[CONF_CERTIFICATE_FINGERPRINT],
        credential=HermesCredential.from_storage(entry.data[CONF_HERMES_CREDENTIAL])
        if CONF_HERMES_CREDENTIAL in entry.data
        else None,
        observation_callback=observe,
        timezone_identifier=hass.config.time_zone,
        seconds_from_gmt=int(offset.total_seconds()) if offset is not None else 0,
    )


async def _async_load_places(
    hass: HomeAssistant, entry: MaticConfigEntry
) -> tuple[Viewpoints, PhotoRoutes, HazardTracker]:
    """Load the saved viewpoints and photo routes, and the items on the floor."""
    viewpoints = Viewpoints(hass, entry.entry_id)
    await viewpoints.async_load()
    photo_routes = PhotoRoutes(hass, entry.entry_id)
    await photo_routes.async_load()
    hazards = _hazard_tracker(hass, entry)
    await hazards.async_load()
    return viewpoints, photo_routes, hazards


def _hazard_tracker(hass: HomeAssistant, entry: MaticConfigEntry) -> HazardTracker:
    return HazardTracker(hass, entry.entry_id, str(entry.data[CONF_SERIAL_NUMBER]))


async def _async_load_plan_schedules(
    hass: HomeAssistant, entry: MaticConfigEntry, plans: CleaningPlanManager
) -> PlanSchedules:
    """Load the plan schedules, and forget a plan's schedule when it is deleted."""
    schedules = PlanSchedules(hass, entry.entry_id)
    await schedules.async_load()
    entry.async_on_unload(
        plans.repository.async_bind_schedule_cleanup(
            str(entry.data[CONF_SERIAL_NUMBER]), schedules.async_forget_plan
        )
    )
    return schedules


async def async_setup_entry(hass: HomeAssistant, entry: MaticConfigEntry) -> bool:
    """Set up an unofficial Matic robot integration from a config entry."""
    async_remove_retired_entities(hass, entry)
    activity = ActivityEvents(hass, entry.entry_id)
    entry.async_on_unload(activity.async_close)
    client = _client(hass, entry, activity.async_observe)
    session = RobotSession(hass, entry, client)
    slam_map: SlamMapStore | None = None
    slam_history: SlamHistoryStore | None = None
    wifi_survey: WifiSurveyStore | None = None
    photos: PhotoLibrary | None = None
    try:
        await async_restore_schedule_edits(hass, entry.entry_id, client)
        await session.async_start()
        plans = hass.data[DOMAIN][DATA_PLAN_MANAGER]
        serial_number = str(entry.data[CONF_SERIAL_NUMBER])
        plans.control.activate_robot(serial_number)
        await plans.ledger.async_set_native_cleanings_enabled(
            serial_number, entry.options.get(CONF_INCLUDE_NATIVE_CLEANINGS, True)
        )
        entry.async_on_unload(
            entry.add_update_listener(
                _entry_update_listener(entry, plans, serial_number)
            )
        )
        await async_upgrade_default_entities(hass, entry, plans.catalog)
        area_binding_upgrade = await plans.catalog.async_upgrade_area_bindings(
            serial_number, session.floor.value
        )
        native_history = NativeHistorySync(hass, entry, session, plans, serial_number)
        await native_history.async_import_initial()
        slam_map = SlamMapStore(hass, entry.entry_id)
        await slam_map.async_load()
        floor_plan = session.floor.value
        slam_map.set_expected_mission_id(
            floor_plan.mission_id if floor_plan is not None else None
        )
        await slam_map.async_prime(client)
        slam_history = SlamHistoryStore(hass, entry.entry_id)
        await slam_history.async_load()
        entry.async_create_background_task(
            hass,
            slam_history.async_expire_trash_until_closed(),
            f"{DOMAIN} saved map trash expiry",
        )
        run_trails = RunTrails(hass, entry.entry_id)
        await run_trails.async_load()
        wifi_survey = WifiSurveyStore(hass, entry.entry_id)
        await wifi_survey.async_load()
        photos = PhotoLibrary(
            hass,
            entry.entry_id,
            client,
            place=lambda: PhotoPlace.at(
                session.state.value.operational.current_area,
                session.pose_on(session.floor.value),
            ),
        )
        await photos.async_load()
        viewpoints, photo_routes, hazards = await _async_load_places(hass, entry)
        plan_schedules = await _async_load_plan_schedules(hass, entry, plans)
        firmware_tracker = hass.data[DOMAIN][DATA_FIRMWARE_TRACKER]
        runtime_data = MaticRuntimeData(
            client,
            session,
            plans,
            firmware_tracker,
            slam_map,
            slam_history,
            run_trails,
            wifi_survey,
            photos,
            viewpoints,
            photo_routes,
            plan_schedules,
            hazards,
            BeforeAfterPhotos(hass, entry),
            room_catalog=await async_load_floor_catalogs(hass, entry),
            cleaning_mode=CleaningMode(
                entry.options.get(CONF_CLEANING_MODE, CleaningMode.BOTH)
            ),
            coverage_setting=CoverageSetting(
                entry.options.get(CONF_COVERAGE_SETTING, CoverageSetting.OPTIMAL)
            ),
        )
        entry.runtime_data = runtime_data
        _follow_runs(hass, entry, serial_number)
        workspace_socket(hass).track_entry(entry)
        await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
        session_listeners.async_listen(hass, entry, session, firmware_tracker)
        if (
            plans.recovery.recovery_run(serial_number) is not None
            or plans.control.pending_stop_run_id(serial_number) is not None
        ):
            entry.async_create_background_task(
                hass,
                async_recover_managed_run(hass, entry, serial_number),
                f"{DOMAIN} managed run recovery",
            )
        entry.async_create_background_task(
            hass,
            runtime_data.photos.async_watch(),
            f"{DOMAIN} photo collector",
        )
        async_resume_native_reconciliation(hass, entry, session, plans, serial_number)
        native_history.async_start()
        async_follow_slam_mission(hass, entry, slam_map, session)
        entry.async_create_background_task(
            hass,
            slam_map.async_collect(client),
            f"{DOMAIN} photographic map collector",
        )
        entry.async_create_background_task(
            hass,
            async_collect_slam_history(
                hass,
                slam_map,
                slam_history,
                lambda: session.floor.value,
                session.floor.subscribe,
            ),
            f"{DOMAIN} map history collector",
        )
        AreaBindingSync(
            hass,
            entry,
            session,
            slam_map,
            plans,
            serial_number,
            upgrade_pending=area_binding_upgrade.pending,
        ).async_start()
        _start_collectors(hass, entry)
        PlanScheduleRunner(hass, entry).async_start()
    except BaseException:
        cleanup = _store_shutdowns(photos, wifi_survey, slam_history, slam_map)
        cleanup.append(("robot session", session.async_stop))
        await _async_cleanup(cleanup)
        raise
    # The photo source starts with the first photo staged; until then there
    # is no entry state to restore.
    if (photo_source := existing_photo_attachment_source(hass)) is not None:
        photo_source.activate_entry(entry.entry_id)
    track_floor_layers(hass, entry)
    return True


def _start_collectors(hass: HomeAssistant, entry: MaticConfigEntry) -> None:
    """Collect Wi-Fi readings, what a clean covers and photos of its rooms."""
    runtime = entry.runtime_data
    runtime.before_after_photos.async_start()
    entry.async_create_background_task(
        hass,
        runtime.wifi_survey.async_collect(runtime.session),
        f"{DOMAIN} Wi-Fi survey collector",
    )
    entry.async_create_background_task(
        hass,
        runtime.live_coverage.async_collect(hass, runtime),
        f"{DOMAIN} live coverage collector",
    )


def _follow_runs(
    hass: HomeAssistant, entry: MaticConfigEntry, serial_number: str
) -> None:
    """Keep what is seen while the robot cleans: its trail and the rooms it left."""
    _subscribe_trail(entry, serial_number)
    async_keep_rooms_left(hass, entry, serial_number)


def _subscribe_trail(entry: MaticConfigEntry, serial_number: str) -> None:
    """Track pose, floor verification and run boundaries independently."""
    runtime = entry.runtime_data
    observe = partial(observe_trail, runtime)
    verified_floor: FloorPlan | None = None

    def map_changed() -> None:
        nonlocal verified_floor
        floor = runtime.session.floor.value
        current = floor if runtime.slam_map.floor_plan_is_current(floor) else None
        if current is not verified_floor:
            verified_floor = current
            if current is not None:
                observe()

    entry.async_on_unload(runtime.session.floor.subscribe(map_changed))
    entry.async_on_unload(runtime.slam_map.async_add_listener(map_changed))
    entry.async_on_unload(runtime.session.state.subscribe(observe))
    entry.async_on_unload(runtime.session.poses.subscribe(observe))
    entry.async_on_unload(runtime.session.history.subscribe(observe))
    entry.async_on_unload(
        runtime.cleaning_plans.repository.async_add_listener(serial_number, observe)
    )
    map_changed()


async def async_unload_entry(hass: HomeAssistant, entry: MaticConfigEntry) -> bool:
    """Unload the Matic robot integration."""
    # HA can reload an enabled entry again during startup (for example after
    # discovery updates its endpoint). Losing this observer is not a Stop.
    preserve_run = entry.disabled_by is None
    plans = entry.runtime_data.cleaning_plans
    serial_number = str(entry.data[CONF_SERIAL_NUMBER])
    plans.control.begin_command_teardown(serial_number)
    await entry.runtime_data.photo_tours.async_shutdown()
    await plans.control.async_cancel_and_wait(serial_number, preserve_run=preserve_run)
    if not preserve_run:
        await plans.recovery.async_retire_recovery(serial_number, "config_entry_unload")
    await plans.control.async_close_command_admission_and_wait(serial_number)
    await plans.repository.async_close_metadata_admission_and_wait(serial_number)
    unload_ok = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if not unload_ok:
        plans.control.reopen_metadata_admission(serial_number)
        entry.runtime_data.photo_tours.reopen()
    if (
        not unload_ok
        and preserve_run
        and not hass.is_stopping
        and (
            plans.recovery.recovery_run(serial_number) is not None
            or plans.control.pending_stop_run_id(serial_number) is not None
        )
    ):
        entry.async_create_background_task(
            hass,
            _async_recover_after_failed_unload(hass, entry, serial_number),
            f"{DOMAIN} managed run recovery after unload failure",
        )
    if unload_ok:
        cleanup: list[_CleanupStep] = []
        if (photo_source := existing_photo_attachment_source(hass)) is not None:
            cleanup.append(
                (
                    "photo attachments",
                    partial(photo_source.async_release_entry, entry.entry_id),
                )
            )
        data = entry.runtime_data
        cleanup.append(("room catalog", data.room_catalog.async_flush))
        cleanup.append(("run trails", data.run_trails.async_shutdown))
        cleanup.extend(
            _store_shutdowns(
                data.photos, data.wifi_survey, data.slam_history, data.slam_map
            )
        )
        await _async_cleanup(cleanup)
        await data.session.async_stop()
        clear_slam_scene_cache(hass, entry.entry_id)
    return unload_ok


async def async_remove_entry(hass: HomeAssistant, entry: MaticConfigEntry) -> None:
    """Erase the removed robot's persisted private data."""
    # Always enter the shared initialization lock: the manager may already be
    # published in hass.data while its initial storage load is still pending.
    plans = await async_get_plan_manager(hass)
    serial_number = str(entry.data[CONF_SERIAL_NUMBER])
    await plans.async_remove_robot(serial_number)
    clear_slam_scene_cache(hass, entry.entry_id)
    async_delete_custom_area_issue(hass, entry.entry_id)
    async_delete_unnamed_plan_issue(hass, entry.entry_id)
    async_delete_defaults_issue(hass, entry.entry_id)
    async_delete_robot_alert_issues(hass, entry.entry_id)
    tracker: FirmwareTracker | None = hass.data.get(DOMAIN, {}).get(
        DATA_FIRMWARE_TRACKER
    )
    if tracker is not None:
        await tracker.async_remove_robot(entry.entry_id)
    slam_map = SlamMapStore(hass, entry.entry_id)
    await slam_map.async_remove()
    slam_history = SlamHistoryStore(hass, entry.entry_id)
    await slam_history.async_remove()
    await RunTrails(hass, entry.entry_id).async_remove()
    await async_remove_tiptoe(hass, entry.entry_id)
    await async_remove_schedule_edits(hass, entry.entry_id)
    await WifiSurveyStore(hass, entry.entry_id).async_remove()
    await async_remove_photos(hass, entry.entry_id)
    await Viewpoints(hass, entry.entry_id).async_remove()
    await PhotoRoutes(hass, entry.entry_id).async_remove()
    await _hazard_tracker(hass, entry).async_remove()
    await PlanSchedules(hass, entry.entry_id).async_remove()
    await async_remove_floor_catalogs(hass, entry.entry_id)
