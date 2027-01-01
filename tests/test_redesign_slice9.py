"""Regressions for slice 9's Home Assistant entity defaults and device link."""

from __future__ import annotations

from types import SimpleNamespace

from homeassistant.helpers import entity_registry as er

from custom_components.matic_robot import binary_sensor, button, camera, sensor
from custom_components.matic_robot.const import DOMAIN, MATIC_MAP_URL_PATH
from custom_components.matic_robot.entity import MaticEntity
from custom_components.matic_robot.repair_placeholders import map_deep_link
from tests.ha_versions import device_field
from tests.test_entities import _entry


def test_device_page_opens_its_robot_without_a_configured_server_url() -> None:
    entry = _entry()
    entry.entry_id = "second/robot & floor"
    assert device_field(MaticEntity(entry).device_info, "configuration_url") == (
        f"homeassistant://{MATIC_MAP_URL_PATH}#robot/second%2Frobot%20%26%20floor"
    )


def test_device_page_stays_on_the_current_server_even_with_a_public_url() -> None:
    entry = _entry()
    entry.hass = SimpleNamespace(
        config=SimpleNamespace(
            external_url="https://public.example/",
            internal_url="http://ha.example:8123/nested/",
        )
    )
    assert device_field(MaticEntity(entry).device_info, "configuration_url") == (
        f"homeassistant://{MATIC_MAP_URL_PATH}#robot/{entry.entry_id}"
    )


def test_repair_deep_links_encode_ids_and_use_the_supported_routes() -> None:
    assert map_deep_link("plans", "plan/one & two") == (
        "/matic-map#plans/plan%2Fone%20%26%20two"
    )
    assert map_deep_link("room", "room/one & two") == (
        "/matic-map#room/room%2Fone%20%26%20two"
    )


def test_new_install_sensor_defaults_match_the_device_page_scope() -> None:
    all_sensors = (
        sensor.BATTERY_DESCRIPTION,
        sensor.ROBOT_ALERT_DESCRIPTION,
        sensor.HISTORY_DESCRIPTION,
        sensor.ACTIVE_PLAN_DESCRIPTION,
        *sensor.CURRENT_ROOM_TIMING_DESCRIPTIONS,
        sensor.FIRMWARE_COMPATIBILITY_DESCRIPTION,
        sensor.ROOM_DURATION_DESCRIPTION,
        sensor.ROOM_LAST_CLEANED_DESCRIPTION,
        *sensor.STATE_DESCRIPTIONS,
    )
    assert {
        description.key
        for description in all_sensors
        if description.entity_registry_enabled_default
    } == {"battery", "robot_alert", "cleaning_history", "current_area"}
    assert {
        description.key
        for description in all_sensors
        if not description.entity_registry_enabled_default
    } == {
        "active_cleaning_plan",
        "current_room_active_time",
        "current_room_expected_duration",
        "current_room_estimated_progress",
        "firmware_compatibility",
        "room_clean_duration",
        "room_last_cleaned",
        "cues_voice_status",
        "cues_gesture_status",
        "cleaning_phase",
        "run_progress",
        "time_remaining",
        "wifi_state",
        "local_cleaning_sessions",
        "coverage_time",
        "last_run_duration",
        "wifi_signal",
        "bag_pass_expires",
    }


def test_day_one_binary_controls_and_camera_defaults() -> None:
    assert {
        description.key
        for description in binary_sensor.DESCRIPTIONS
        if description.entity_registry_enabled_default
    } == {"charging", "problem"}
    assert button.MaticPlanButton.entity_registry_enabled_default
    assert button.MaticAreaButton.entity_registry_enabled_default
    assert camera.MaticMapCamera(_entry()).entity_registry_enabled_default
    assert not camera.MaticPhotorealisticMapCamera(
        _entry()
    ).entity_registry_enabled_default


async def test_new_defaults_do_not_rewrite_existing_registry_choices(hass) -> None:
    entry = _entry()
    registry = er.async_get(hass)
    existing = registry.async_get_or_create(
        "sensor",
        DOMAIN,
        "synthetic-serial_cleaning_phase",
        disabled_by=er.RegistryEntryDisabler.USER,
    )

    added: list[object] = []
    await sensor.async_setup_entry(hass, entry, added.extend)

    assert added
    assert registry.async_get(existing.entity_id) == existing
    assert registry.async_get(existing.entity_id).disabled_by is (
        er.RegistryEntryDisabler.USER
    )
