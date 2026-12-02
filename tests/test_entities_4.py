"""Entity behavior tests."""

from __future__ import annotations

import json

from custom_components.matic_robot import binary_sensor, button, number, select, sensor
from tests.entity_test_support import INTEGRATION, _entry
from tests.session_fakes import set_operational


def test_enum_sensors_list_every_translated_state() -> None:
    strings = json.loads((INTEGRATION / "strings.json").read_text())["entity"]
    descriptions = {
        description.key: description
        for description in (
            sensor.FIRMWARE_COMPATIBILITY_DESCRIPTION,
            *sensor.STATE_DESCRIPTIONS,
        )
    }
    expected = {
        "wifi_state": 6,
        "firmware_compatibility": 5,
        "cues_voice_status": 6,
        "cues_gesture_status": 6,
        "cleaning_phase": 3,
    }
    enums = {
        key: description
        for key, description in descriptions.items()
        if description.device_class == "enum"
    }
    assert {key: len(value.options or ()) for key, value in enums.items()} == expected
    for key, description in enums.items():
        assert list(strings["sensor"][key]["state"]) == list(description.options or ())
        expected_category = None if key == "cleaning_phase" else "diagnostic"
        assert description.entity_category == expected_category
    assert descriptions["coverage_time"].device_class == "duration"
    assert descriptions["coverage_time"].native_unit_of_measurement == "s"


def test_rarely_useful_entities_are_off_by_default() -> None:
    assert {
        description.key
        for description in binary_sensor.DESCRIPTIONS
        if description.entity_registry_enabled_default is False
    } == {
        "cleaning",
        "low_charge",
        "bag_full",
        "bag_missing",
        "matter_pairing_mode",
        "ssh_tunnel_permission",
        "diagnostic_upload",
        "following_person",
        "maintenance_suggested",
    }
    assert (
        number.WATER_FLOW_DESCRIPTION.native_unit_of_measurement
        == "\N{MULTIPLICATION SIGN}"
    )
    entry = _entry()
    assert button.MaticPlanButton(entry).entity_registry_enabled_default is True
    assert button.MaticAreaButton(entry).entity_registry_enabled_default is False
    assert select.MaticSavedPlanSelect(entry).entity_registry_enabled_default is True
    assert select.MaticCustomAreaSelect(entry).entity_registry_enabled_default is False
    for entity in (
        select.MaticCleaningModeSelect(entry),
        select.MaticCoverageSettingSelect(entry),
    ):
        assert entity.entity_registry_enabled_default is True
        assert entity.entity_category == "config"


def test_robot_alert_sensor_names_known_codes_and_keeps_unknown_ones() -> None:
    entry = _entry()
    session = entry.runtime_data.session
    set_operational(session, error_codes=(304, 206))
    session.health.unknown_alert_codes = {
        "304": {"first_seen": "2026-10-30T03:00:00+00:00", "last_seen": "now"}
    }
    alert = sensor.MaticRobotAlertSensor(entry)

    assert alert.unique_id.endswith("_robot_alert")
    assert alert.native_value == "bag_full"
    assert alert.extra_state_attributes == {
        "alerts": ["unknown", "bag_full"],
        "codes": [304, 206],
        "unknown_codes_seen": {
            "304": {"first_seen": "2026-10-30T03:00:00+00:00", "last_seen": "now"}
        },
    }
    assert alert.entity_description.options == [
        "none",
        "bag_missing",
        "bag_full",
        "unknown",
    ]
