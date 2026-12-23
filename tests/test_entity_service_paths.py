"""Real HA platform/registry/dispatcher paths with an inert robot client.

Button domain services are local sinks: these tests qualify adapter routing,
not physical cleaning or the separate production managed-executor handlers.
"""

from collections.abc import AsyncIterator
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock

import pytest
from homeassistant.components.recorder.history import get_last_state_changes
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import Context, HomeAssistant
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import restore_state
from homeassistant.helpers.restore_state import RestoreStateData
from homeassistant.setup import async_setup_component
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    MockUser,
    async_mock_service,
)
from pytest_homeassistant_custom_component.components.recorder.common import (
    async_wait_recording_done,
)

from custom_components.matic_robot.client.commands import (
    CleaningMode,
    CoverageSetting,
)
from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.plan_model import CleaningRoom
from custom_components.matic_robot.plans import (
    CleaningPlanManager,
    async_get_plan_manager,
)
from tests.session_fakes import set_operational
from tests.test_entities import _entry

BUTTONS = (
    "run_plan_one",
    "run_plan_two",
    "clean_area_area-one",
    "clean_area_area-two",
)
PLATFORMS = ["button", "select", "vacuum", "switch", "number"]


@pytest.fixture
async def platforms(hass: HomeAssistant) -> AsyncIterator[SimpleNamespace]:
    """Load production platforms into HA; fake only the robot dependency."""
    dependency = _entry(idle=True)
    session = dependency.runtime_data.session
    session.hass = hass
    set_operational(session, charging=True, charging_idle=True)
    session.client.async_get_active_cleaning_session_state = AsyncMock(
        return_value=False
    )
    session.client.async_get_state = AsyncMock(
        side_effect=lambda: session.state.value.operational
    )
    assert await async_setup_component(hass, DOMAIN, {})
    manager = await async_get_plan_manager(hass)
    serial = session.info.serial_number
    for plan_id, name in (("one", "First plan"), ("two", "Second plan")):
        await manager.catalog.async_save_plan(
            serial,
            plan_id,
            {
                "name": name,
                "enabled": True,
                "rooms": [
                    {
                        "room_id": "room-1",
                        "name": "Kitchen",
                        "cleaning_mode": "vacuum",
                        "coverage_setting": "quick",
                    }
                ],
            },
        )
    for area_id, name in (("area-one", "First area"), ("area-two", "Second area")):
        await manager.catalog.async_save_area(serial, area_id, {"name": name})
    dependency.runtime_data.cleaning_plans = manager
    dependency.runtime_data.client = session.client
    await dependency.runtime_data.room_catalog.async_load(hass, "entry", None)
    entry = MockConfigEntry(
        domain=DOMAIN, data={"serial_number": serial}, state=ConfigEntryState.LOADED
    )
    entry.runtime_data = dependency.runtime_data
    entry.add_to_hass(hass)
    registry = er.async_get(hass)
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    await hass.async_block_till_done()
    entities = {
        entity.unique_id.removeprefix(serial + "_"): entity.entity_id
        for entity in er.async_entries_for_config_entry(registry, entry.entry_id)
    }
    assert all(
        hass.states.get(entities[key]) is not None
        for key in (
            *BUTTONS,
            "vacuum",
            "cleaning_mode",
            "coverage",
        )
    )
    yield SimpleNamespace(
        entry=entry,
        session=session,
        manager=manager,
        serial=serial,
        entities=entities,
    )
    await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    await hass.async_block_till_done()
    entry.mock_state(hass, ConfigEntryState.NOT_LOADED)


async def test_config_select_service_updates_entry_and_native_preference(
    hass: HomeAssistant, platforms: SimpleNamespace
) -> None:
    for suffix, option, enum_value, option_key in (
        ("cleaning_mode", "mop", CleaningMode.MOP, "cleaning_mode"),
        ("coverage", "quick", CoverageSetting.QUICK, "coverage_setting"),
    ):
        entity_id = platforms.entities[suffix]
        await hass.services.async_call(
            "select",
            "select_option",
            {"entity_id": entity_id, "option": option},
            blocking=True,
        )
        assert hass.states.get(entity_id).state == option
        assert getattr(platforms.entry.runtime_data, option_key) == enum_value
        assert platforms.entry.options[option_key] == option
        assert er.async_get(hass).async_get(entity_id).entity_category.value == "config"


@pytest.mark.parametrize(
    ("button", "entity_id", "service", "item"),
    [
        ("run_plan_one", "button.run_first_plan", "run_selected_plan", {"plan": "one"}),
        (
            "run_plan_two",
            "button.run_second_plan",
            "run_selected_plan",
            {"plan": "two"},
        ),
        (
            "clean_area_area-one",
            "button.clean_first_area",
            "clean_area",
            {"area": "area-one"},
        ),
        (
            "clean_area_area-two",
            "button.clean_second_area",
            "clean_area",
            {"area": "area-two"},
        ),
    ],
)
async def test_button_press_reaches_owned_vacuum_service(
    hass: HomeAssistant,
    platforms: SimpleNamespace,
    hass_admin_user: MockUser,
    button: str,
    entity_id: str,
    service: str,
    item: dict[str, str],
) -> None:
    """Each button names its own plan or area, and who pressed it."""
    calls = async_mock_service(hass, DOMAIN, service)
    assert platforms.entities[button].endswith(entity_id.removeprefix("button."))
    context = Context(user_id=hass_admin_user.id)
    await hass.services.async_call(
        "button",
        "press",
        {"entity_id": platforms.entities[button]},
        blocking=True,
        context=context,
    )
    (call,) = calls
    assert call.data == {"entity_id": platforms.entities["vacuum"], **item}
    assert call.context is context


@pytest.mark.parametrize("kind", ["plan", "area"])
async def test_buttons_follow_saved_plans_and_areas(
    hass: HomeAssistant, platforms: SimpleNamespace, kind: str
) -> None:
    """A rename keeps the entity ID, a delete removes it, a save adds one."""
    catalog = platforms.manager.catalog
    serial = platforms.serial
    if kind == "plan":
        key, verb, item_id = "run_plan", "Run", "one"
        value = catalog.plan(serial, "one")
        save, delete = catalog.async_save_plan, catalog.async_delete_plan
    else:
        key, verb, item_id = "clean_area", "Clean", "area-one"
        value = {"name": "First area"}
        save, delete = catalog.async_save_area, catalog.async_delete_area
    entity_id = platforms.entities[f"{key}_{item_id}"]
    registry = er.async_get(hass)
    before = hass.states.get(entity_id)
    assert before.attributes["friendly_name"].endswith(f"{verb} First {kind}")

    await save(serial, item_id, {**value, "name": "Evening"})
    await hass.async_block_till_done()
    renamed = hass.states.get(entity_id)
    assert renamed.attributes["friendly_name"].endswith(f"{verb} Evening")
    assert renamed.state == before.state

    await save(serial, "three", {**value, "name": "Morning"})
    await hass.async_block_till_done()
    added = registry.async_get_entity_id("button", DOMAIN, f"{serial}_{key}_three")
    assert added is not None
    assert (
        hass.states.get(added).attributes["friendly_name"].endswith(f"{verb} Morning")
    )

    await delete(serial, item_id)
    await hass.async_block_till_done()
    assert registry.async_get(entity_id) is None
    assert hass.states.get(entity_id) is None
    assert hass.states.get(added) is not None


@pytest.mark.parametrize(
    "suffix, setting",
    [
        ("child_lock", "child_lock"),
        ("pet_waste_avoidance", "pet_waste"),
        ("voice_assistant", "voice"),
        ("deep_mop", "deep_mop"),
    ],
)
async def test_switch_services_reach_verified_setting_adapter(
    hass: HomeAssistant, platforms: SimpleNamespace, suffix: str, setting: str
) -> None:
    for enabled in (True, False):
        await hass.services.async_call(
            "switch",
            "turn_on" if enabled else "turn_off",
            {"entity_id": platforms.entities[suffix]},
            blocking=True,
        )
        client = platforms.session.client
        if setting == "deep_mop":
            client.async_set_deep_mop.assert_awaited_with(enabled)
        else:
            client.async_set_binary_setting.assert_awaited_with(setting, enabled)
    assert platforms.session.heartbeat.async_request_full_refresh.await_count == 2


async def test_number_service_rejects_out_of_range_before_transport(
    hass: HomeAssistant, platforms: SimpleNamespace
) -> None:
    target = {"entity_id": platforms.entities["water_flow"]}
    client = platforms.session.client
    await hass.services.async_call(
        "number", "set_value", {**target, "value": 1.5}, blocking=True
    )
    client.async_set_water_flow.assert_awaited_once_with(1.5)
    client.async_set_water_flow.reset_mock()
    with pytest.raises(ServiceValidationError):
        await hass.services.async_call(
            "number", "set_value", {**target, "value": 1.6}, blocking=True
        )
    client.async_set_water_flow.assert_not_awaited()


async def test_room_statistics_record_and_restore_native_values(
    hass: HomeAssistant, recorder_mock: Any, platforms: SimpleNamespace
) -> None:
    """Record converted states, persist native restore data, then reload offline."""
    restore = restore_state.async_get(hass)
    # Core's test fixture makes its initial restore store read-only. Use a
    # fresh native Store so this case exercises serialization and reloading.
    restore.store = RestoreStateData(hass).store
    await restore.async_load()
    registry = er.async_get(hass)
    for suffix in ("clean_duration", "last_cleaned"):
        entity = registry.async_get_or_create(
            "sensor",
            DOMAIN,
            platforms.serial + "_room_room-1_" + suffix,
            config_entry=platforms.entry,
            disabled_by=None,
        )
        if suffix == "clean_duration":
            registry.async_update_entity_options(
                entity.entity_id, "sensor", {"unit_of_measurement": "min"}
            )
    await hass.config_entries.async_forward_entry_setups(platforms.entry, ["sensor"])
    await hass.async_block_till_done()
    duration = registry.async_get_entity_id(
        "sensor", DOMAIN, platforms.serial + "_room_room-1_clean_duration"
    )
    last_cleaned = registry.async_get_entity_id(
        "sensor", DOMAIN, platforms.serial + "_room_room-1_last_cleaned"
    )
    assert duration is not None and last_cleaned is not None
    room = CleaningRoom("room-1", "Kitchen", "vacuum", "quick")
    await platforms.manager.ledger.async_mark_started(platforms.serial, "one", room)
    assert await platforms.manager.ledger.async_mark_completed(
        platforms.serial, "one", room, duration_seconds=1738
    )
    await hass.async_block_till_done()
    state = hass.states.get(duration)
    assert state.attributes["unit_of_measurement"] == "min"
    assert float(state.state) == pytest.approx(1738 / 60)
    recorded_last_cleaned = hass.states.get(last_cleaned).state
    await async_wait_recording_done(hass)
    history = await hass.async_add_executor_job(
        get_last_state_changes, hass, 1, duration
    )
    assert history[duration][0].state == state.state
    assert history[duration][0].attributes["unit_of_measurement"] == "min"
    assert duration in restore.entities
    await restore.async_dump_states()
    saved_restore = await restore.store.async_load()
    assert saved_restore and any(
        item["state"]["entity_id"] == duration for item in saved_restore
    ), saved_restore
    await hass.config_entries.async_unload_platforms(platforms.entry, ["sensor"])
    await hass.async_block_till_done()
    # A cold robot/history source must not erase the restore-backed values.
    platforms.entry.runtime_data.cleaning_plans = CleaningPlanManager(hass)
    await restore.async_load()
    assert restore.last_states[duration].extra_data.as_dict()["native_value"] == 1738
    await hass.config_entries.async_forward_entry_setups(platforms.entry, ["sensor"])
    await hass.async_block_till_done()
    assert float(hass.states.get(duration).state) == pytest.approx(1738 / 60)
    assert hass.states.get(last_cleaned).state == recorded_last_cleaned
    await hass.config_entries.async_unload_platforms(platforms.entry, ["sensor"])
    await hass.async_block_till_done()
