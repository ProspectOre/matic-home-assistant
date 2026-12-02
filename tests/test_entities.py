"""Entity behavior tests."""

from __future__ import annotations

import json
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from homeassistant.const import STATE_OFF, STATE_ON
from homeassistant.helpers import translation

from custom_components.matic_robot import (
    binary_sensor,
    button,
    camera,
    number,
    select,
    sensor,
    switch,
    update,
    vacuum,
)
from custom_components.matic_robot import calendar as calendar_platform
from custom_components.matic_robot import event as event_platform
from custom_components.matic_robot import image as image_platform
from custom_components.matic_robot.client.models import (
    CleaningSession,
    CuesIntent,
    CuesVoiceStatus,
    Room,
)
from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.entity import MaticEntity
from custom_components.matic_robot.plan_model import CleaningRoom
from custom_components.matic_robot.plans import CleaningPlanManager
from custom_components.matic_robot.stores import CleaningHistory
from tests.entity_test_support import (
    _entry,
    _floor_plan,
    _set_update_state,
    _update_entity,
)
from tests.frontend_sources import common_strings
from tests.session_fakes import set_operational


async def test_platform_setups_create_the_full_entity_surface(hass) -> None:
    entry = _entry()
    entities: list[object] = []
    platform_counts: dict[str, int] = {}

    async def add_platform(name: str, setup) -> None:
        added: list[object] = []
        await setup(hass, entry, lambda values: added.extend(values))
        platform_counts[name] = len(added)
        entities.extend(added)

    await add_platform("binary_sensor", binary_sensor.async_setup_entry)
    await add_platform("button", button.async_setup_entry)
    await add_platform("sensor", sensor.async_setup_entry)
    await add_platform("select", select.async_setup_entry)
    await add_platform("calendar", calendar_platform.async_setup_entry)
    await add_platform("camera", camera.async_setup_entry)
    await add_platform("event", event_platform.async_setup_entry)
    await add_platform("image", image_platform.async_setup_entry)
    await add_platform("number", number.async_setup_entry)
    await add_platform("switch", switch.async_setup_entry)
    await add_platform("update", update.async_setup_entry)
    await add_platform("vacuum", vacuum.async_setup_entry)

    # 54 fixed entities plus two statistics and one Wi-Fi sensor per mapped room.
    assert platform_counts == {
        "binary_sensor": 11,
        "button": 4,
        "calendar": 1,
        "camera": 2,
        "event": 2,
        "image": 1,
        "number": 1,
        "select": 4,
        "sensor": 27,
        "switch": 5,
        "update": 1,
        "vacuum": 1,
    }
    assert len(entities) == 60
    assert len({entity.unique_id for entity in entities}) == 60
    assert all(
        entity.device_info["manufacturer"] == "Matic"
        and entity.device_info["model"] == "Robot"
        and "model_id" not in entity.device_info
        for entity in entities
    )


async def test_renamed_entities_keep_their_entity_ids(hass) -> None:
    entry, entities = _entry(), []
    for platform in (button, sensor):
        await platform.async_setup_entry(
            hass, entry, lambda values: entities.extend(values)
        )
    by_key = {
        e.unique_id.split("_", 1)[1]: e for e in entities
    }  # unique_id is "<serial>_<key>"
    for key in (
        "run_selected_plan",
        "current_area",
        "cleaning_history",
        "last_run_duration",
        "local_cleaning_sessions",
        "firmware_compatibility",
    ):
        # entity.py slugifies the key, never the translated name
        assert by_key[key].suggested_object_id == key


async def test_room_statistics_sensors_follow_floor_plan_growth(hass) -> None:
    entry = _entry()
    session = entry.runtime_data.session
    added: list[object] = []

    await sensor.async_setup_entry(hass, entry, lambda values: added.extend(values))

    room_entities = [
        entity
        for entity in added
        if isinstance(
            entity, (sensor.MaticRoomDurationSensor, sensor.MaticRoomLastCleanedSensor)
        )
    ]
    assert len(room_entities) == 4
    assert all(
        entity.entity_description.entity_registry_enabled_default is False
        for entity in room_entities
    )
    assert room_entities[0].suggested_object_id == "kitchen_clean_duration"

    # The floor listener adds sensors for rooms that appear later, once.
    added.clear()
    session.floor.set(replace(session.floor.value, partition_id_wire=b"moved"))
    assert added == []

    new_room = Room("room-3", "Hall", "protocol-3", b"three", ((2, 2), (3, 3)))
    session.floor.set(
        replace(
            session.floor.value,
            rooms=(*session.floor.value.rooms, new_room),
        )
    )
    assert len(added) == 3


async def test_bag_alerts_are_exposed_but_bag_statistics_stay_latent(
    hass,
) -> None:
    # Owner decision 2026-10-30: the natively mapped bag alerts (205, 206)
    # get binary sensors. 0.6 deleted the unregistered full/replacement
    # statistics.
    entry = _entry()
    session = entry.runtime_data.session
    set_operational(session, bag_full=True, bag_missing=False)
    added: list[object] = []

    await binary_sensor.async_setup_entry(
        hass, entry, lambda values: added.extend(values)
    )
    assert len(added) == len(binary_sensor.DESCRIPTIONS)
    assert {
        entity.entity_description.key: entity.is_on
        for entity in added
        if entity.entity_description.key.startswith("bag_")
    } == {"bag_full": True, "bag_missing": False}

    added.clear()
    await sensor.async_setup_entry(hass, entry, lambda values: added.extend(values))
    # The bag pass is a purchase, not a bag-full statistic.
    assert not any(
        entity.entity_description.key.startswith("bag_")
        and entity.entity_description.key != "bag_pass_expires"
        for entity in added
    )


async def test_cues_event_entity_records_live_event(hass) -> None:
    entry = _entry()
    entity = event_platform.MaticCuesEventEntity(entry)
    entity.hass = hass
    entity.entity_id = "event.test_robot_cues"
    entity.async_write_ha_state = MagicMock()

    await entity.async_added_to_hass()
    set_operational(
        entry.runtime_data.session,
        cues_voice_status=CuesVoiceStatus.CLASSIFIED,
        cues_voice_intent=CuesIntent.CLEAN_ALL,
    )

    assert entity.state_attributes["event_type"] == "intent_classified"
    assert entity.state_attributes["intent"] == "clean_all"
    assert entity._unrecorded_attributes == frozenset({"intent"})
    entity.async_write_ha_state.assert_called_once_with()


async def test_room_sensors_wait_for_a_floor_plan(hass) -> None:
    entry = _entry(with_floor_plan=False)
    added: list[object] = []

    await sensor.async_setup_entry(hass, entry, lambda values: added.extend(values))

    assert not [
        entity
        for entity in added
        if isinstance(
            entity, (sensor.MaticRoomDurationSensor, sensor.MaticRoomLastCleanedSensor)
        )
    ]


async def test_room_statistics_sensors_apply_and_restore_sessions() -> None:
    entry = _entry()
    kitchen = entry.runtime_data.session.floor.value.rooms[0]
    study = entry.runtime_data.session.floor.value.rooms[1]

    duration = sensor.MaticRoomDurationSensor(entry, kitchen)
    last_cleaned = sensor.MaticRoomLastCleanedSensor(entry, kitchen)
    with (
        patch.object(MaticEntity, "async_added_to_hass", AsyncMock()),
        patch.object(
            sensor.MaticRoomDurationSensor,
            "async_get_last_sensor_data",
            AsyncMock(return_value=None),
        ),
        patch.object(
            sensor.MaticRoomLastCleanedSensor,
            "async_get_last_sensor_data",
            AsyncMock(return_value=None),
        ),
    ):
        await duration.async_added_to_hass()
        await last_cleaned.async_added_to_hass()

    # The robot's own session cannot prove a room was finished, so an
    # unverified session leaves room statistics empty rather than claiming a
    # clean that may have been a stop after one minute.
    assert duration.native_value is None
    assert last_cleaned.native_value is None

    # A room the latest session did not include keeps its restored value.
    stored = SimpleNamespace(native_value=120)
    stored_when = SimpleNamespace(
        native_value=sensor.dt_util.parse_datetime("2025-12-31T10:00:00+00:00")
    )
    study_duration = sensor.MaticRoomDurationSensor(entry, study)
    study_last = sensor.MaticRoomLastCleanedSensor(entry, study)
    with (
        patch.object(MaticEntity, "async_added_to_hass", AsyncMock()),
        patch.object(
            sensor.MaticRoomDurationSensor,
            "async_get_last_sensor_data",
            AsyncMock(return_value=stored),
        ),
        patch.object(
            sensor.MaticRoomLastCleanedSensor,
            "async_get_last_sensor_data",
            AsyncMock(return_value=stored_when),
        ),
    ):
        await study_duration.async_added_to_hass()
        await study_last.async_added_to_hass()

    assert study_duration.native_value == 120
    assert study_last.native_value == stored_when.native_value

    # Native or external runs that did not prove completion cannot overwrite
    # the last trusted room statistics, even when they report room timing.
    session = entry.runtime_data.session
    session.history.set(
        CleaningHistory(
            CleaningSession(
                "2026-01-02T08:00:00+00:00",
                "2026-01-02T08:05:00+00:00",
                300,
                ("Kitchen",),
                (("Kitchen", 300),),
                None,
            ),
            CleaningSession(
                "2026-01-02T08:00:00+00:00",
                "2026-01-02T08:05:00+00:00",
                300,
                ("Kitchen",),
                (("Kitchen", 300),),
                None,
            ),
        )
    )
    duration._async_apply_session()
    last_cleaned._async_apply_session()
    assert duration.native_value is None
    assert last_cleaned.native_value is None

    # A partially completed native run proves nothing either: the robot marks
    # the room it was stopped in the same way it marks a finished one.
    session.history.set(
        CleaningHistory(
            CleaningSession(
                "2026-01-03T08:00:00+00:00",
                "2026-01-03T08:10:00+00:00",
                600,
                ("Kitchen", "Study"),
                (("Kitchen", 420), ("Study", 180)),
                False,
                completed_rooms=("Kitchen",),
            ),
            CleaningSession(
                "2026-01-03T08:00:00+00:00",
                "2026-01-03T08:10:00+00:00",
                600,
                ("Kitchen", "Study"),
                (("Kitchen", 420), ("Study", 180)),
                False,
                completed_rooms=("Kitchen",),
            ),
        )
    )
    duration._async_apply_session()
    last_cleaned._async_apply_session()
    study_duration._async_apply_session()
    study_last._async_apply_session()
    assert duration.native_value is None
    assert last_cleaned.native_value is None
    assert study_duration.native_value == 120
    assert study_last.native_value == stored_when.native_value

    # A history store update re-applies the latest session.
    session.history.set(
        CleaningHistory(
            CleaningSession(
                "2026-01-01T08:00:01+00:00",
                "2026-01-01T08:10:00+00:00",
                600,
                ("Kitchen",),
                (("Kitchen", 600),),
                True,
            ),
            CleaningSession(
                "2026-01-01T08:00:01+00:00",
                "2026-01-01T08:10:00+00:00",
                600,
                ("Kitchen",),
                (("Kitchen", 600),),
                True,
            ),
        )
    )
    fresh = sensor.MaticRoomDurationSensor(entry, kitchen)
    fresh.async_write_ha_state = MagicMock()
    fresh._handle_store_update()
    assert fresh.native_value is None

    # A remap retires statistics entities whose stable room id disappeared,
    # without erasing their restored values.
    entry.runtime_data.session.floor.set(
        replace(entry.runtime_data.session.floor.value, rooms=(study,))
    )
    assert duration.available is False
    assert study_duration.available is True


def test_managed_room_statistics_ignore_transit_and_cancelled_rooms() -> None:
    entry = _entry()
    session = entry.runtime_data.session
    history = entry.runtime_data.cleaning_plans
    history.history.snapshot.return_value["plan_history"] = {
        "handoff": {
            "rooms": {
                "retired": {"room_id": "retired"},
                "room-1": {
                    "room_id": "room-1",
                    "last_started": "2026-01-01T08:00:00+00:00",
                    "last_completed": "2026-01-01T08:06:00+00:00",
                    "last_duration_seconds": 360,
                    "last_result": "completed",
                },
                "room-2": {
                    "room_id": "room-2",
                    "last_started": "2026-01-01T08:06:00+00:00",
                    "last_result": "cancelled",
                },
            }
        }
    }
    session.history.set(
        CleaningHistory(
            CleaningSession(
                "2026-01-01T08:00:00+00:00",
                "2026-01-01T08:10:00+00:00",
                600,
                ("Kitchen", "Study"),
                (("Kitchen", 400), ("Study", 200)),
                True,
            ),
            CleaningSession(
                "2026-01-01T08:00:00+00:00",
                "2026-01-01T08:10:00+00:00",
                600,
                ("Kitchen", "Study"),
                (("Kitchen", 400), ("Study", 200)),
                True,
            ),
        )
    )

    kitchen = session.floor.value.rooms[0]
    study = session.floor.value.rooms[1]
    assert sensor.MaticRoomDurationSensor(entry, kitchen)._room_session_result()[1] == (
        "2026-01-01T08:06:00+00:00",
        360,
    )
    study_duration = sensor.MaticRoomDurationSensor(entry, study)
    study_last = sensor.MaticRoomLastCleanedSensor(entry, study)
    study_duration._attr_native_value = 200
    study_last._attr_native_value = sensor.dt_util.parse_datetime(
        "2026-01-01T08:10:00+00:00"
    )
    study_duration._async_apply_session()
    study_last._async_apply_session()
    assert study_duration.native_value is None
    assert study_last.native_value is None


def test_room_statistics_apply_newer_verified_plan_history() -> None:
    entry = _entry()
    history = entry.runtime_data.cleaning_plans
    snapshot = history.history.snapshot.return_value
    snapshot["last_completed_by_room"] = {
        "room-1": {
            "name": "Kitchen",
            "at": "2026-01-04T08:10:00+00:00",
            "duration_seconds": 510,
            "runs": 2,
        }
    }
    kitchen = entry.runtime_data.session.floor.value.rooms[0]
    duration = sensor.MaticRoomDurationSensor(entry, kitchen)
    last_cleaned = sensor.MaticRoomLastCleanedSensor(entry, kitchen)
    duration.async_write_ha_state = MagicMock()
    last_cleaned.async_write_ha_state = MagicMock()

    duration._handle_plan_data_update()
    last_cleaned._handle_plan_data_update()

    assert duration.native_value == 510
    assert last_cleaned.native_value is not None
    assert last_cleaned.native_value.isoformat() == "2026-01-04T08:10:00+00:00"
    duration.async_write_ha_state.assert_called_once()
    last_cleaned.async_write_ha_state.assert_called_once()


def test_room_statistics_sensors_skip_unmatched_sessions() -> None:
    entry = _entry(with_floor_plan=False)
    room = _floor_plan().rooms[0]
    assert sensor.MaticRoomDurationSensor(entry, room)._room_session_result()[1] is None

    entry = _entry()
    session = entry.runtime_data.session
    session.floor.set(replace(session.floor.value, rooms=()))
    assert sensor.MaticRoomDurationSensor(entry, room)._room_session_result()[1] is None

    entry = _entry()
    session = entry.runtime_data.session
    session.history.set(CleaningHistory(None, None))
    assert sensor.MaticRoomDurationSensor(entry, room)._room_session_result()[1] is None

    entry = _entry()
    study = entry.runtime_data.session.floor.value.rooms[1]
    entity = sensor.MaticRoomLastCleanedSensor(entry, study)
    entity._async_apply_session()
    assert entity.native_value is None

    entry = _entry()
    session = entry.runtime_data.session
    kitchen = session.floor.value.rooms[0]
    session.history.set(
        CleaningHistory(
            CleaningSession(
                "2026-01-02T08:00:00+00:00",
                "2026-01-02T08:05:00+00:00",
                300,
                ("Kitchen",),
                (),
                True,
                completed_rooms=("Kitchen",),
            ),
            CleaningSession(
                "2026-01-02T08:00:00+00:00",
                "2026-01-02T08:05:00+00:00",
                300,
                ("Kitchen",),
                (),
                True,
                completed_rooms=("Kitchen",),
            ),
        )
    )
    assert not sensor.MaticRoomDurationSensor(entry, kitchen)._room_session_result()[1]


async def test_update_entity_mirrors_robot_managed_ota_state(hass) -> None:
    entity, session = _update_entity(hass)

    assert entity.installed_version == "v178.8"
    assert entity.latest_version == entity.installed_version
    assert entity.state == STATE_OFF
    assert entity.release_summary is None
    assert entity.extra_state_attributes == {
        "update_state": "idle",
        "update_channel": "stable",
    }

    _set_update_state(session, "available")
    assert entity.latest_version == "Newer than v178.8"
    assert entity.release_summary == update.FIRMWARE_RELEASE_SUMMARY
    assert entity.state == STATE_ON

    _set_update_state(session, "complete")
    assert entity.latest_version == entity.installed_version
    assert entity.state == STATE_OFF


async def test_pending_firmware_reads_the_loaded_translation(hass) -> None:
    """The marker comes from Home Assistant's cache, which core fills at setup."""
    await translation.async_load_integrations(hass, {DOMAIN})
    entity, session = _update_entity(hass)
    _set_update_state(session, "available")
    common = common_strings()
    assert common["pending_firmware_version"] == update.PENDING_FIRMWARE_VERSION
    assert (
        common["pending_firmware_version_unknown"]
        == update.PENDING_FIRMWARE_VERSION_UNKNOWN
    )
    assert common["firmware_release_summary"] == update.FIRMWARE_RELEASE_SUMMARY
    assert entity.latest_version == "Newer than v178.8"

    hass.config.language = "de"
    german = {
        update.PENDING_FIRMWARE_VERSION_KEY: "Neuer als {installed}",
        update.PENDING_FIRMWARE_VERSION_UNKNOWN_KEY: "Neuere Firmware",
        update.FIRMWARE_RELEASE_SUMMARY_KEY: "Der Roboter aktualisiert sich selbst.",
    }
    with patch.object(
        update.translation, "async_get_cached_translations", return_value=german
    ) as cached:
        assert entity.latest_version == "Neuer als v178.8"
        assert entity.release_summary == "Der Roboter aktualisiert sich selbst."
        assert entity.state == STATE_ON
        cached.assert_called_with(hass, "de", "common", DOMAIN)
        unknown, unknown_session = _update_entity(hass, None)
        _set_update_state(unknown_session, "available")
        assert unknown.latest_version == "Neuere Firmware"


async def test_a_skip_lasts_until_the_installed_version_or_language_changes(
    hass,
) -> None:
    """The documented Skip behaviour (docs/entities.md)."""
    entity, session = _update_entity(hass)
    _set_update_state(session, "available")
    with patch.object(entity, "async_write_ha_state"):
        await entity.async_skip()
    assert entity.state == STATE_OFF

    # A second pending update before any install keeps the same marker.
    _set_update_state(session, "idle")
    _set_update_state(session, "available")
    assert entity.state == STATE_OFF

    hass.config.language = "de"
    german = {update.PENDING_FIRMWARE_VERSION_KEY: "Neuer als {installed}"}
    with patch.object(
        update.translation, "async_get_cached_translations", return_value=german
    ):
        assert entity.state == STATE_ON
    hass.config.language = "en"

    session.telemetry.set(replace(session.telemetry.value, software_version="v179.0"))
    assert entity.latest_version == "Newer than v179.0"
    assert entity.state == STATE_ON


async def test_pending_firmware_without_an_installed_version(hass) -> None:
    entity, session = _update_entity(hass, None)
    _set_update_state(session, "available")

    assert entity.installed_version is None
    assert entity.latest_version == "Newer firmware"
    assert entity.state is None


@pytest.mark.parametrize("active", [False, True])
async def test_history_payload_matches_the_panel_contract(hass, active) -> None:
    """Use a real manager snapshot for the shared browser payload contract."""
    payload = json.loads(
        (
            Path(__file__).parent
            / "browser/fixtures"
            / (
                "matic_active_cleaning_history.json"
                if active
                else "matic_cleaning_history.json"
            )
        ).read_text(encoding="utf-8")
    )
    entry = _entry()
    entry.entry_id = payload["matic_entry_id"]
    manager = CleaningPlanManager(hass)
    manager.repository.store.async_save = AsyncMock()
    robot = manager.repository.robot("synthetic-serial")
    robot["plans"] = {
        "daily": {
            "name": "Daily",
            "enabled": True,
            "rooms": [
                {
                    "room_id": "room-kitchen",
                    "smart_stop": True,
                    "smart_stop_threshold": 50,
                },
                {},
                {},
            ],
        }
    }
    await manager.ledger.async_begin_run(
        "synthetic-serial",
        "daily",
        "partial-1",
        3,
        trigger="user",
        service="run_selected_plan",
    )
    if active:
        await manager.ledger.async_mark_started(
            "synthetic-serial",
            "daily",
            CleaningRoom("room-kitchen", "Kitchen", "vacuum", "standard"),
            run_id="partial-1",
        )
    else:
        assert await manager.ledger.async_finish_run(
            "synthetic-serial",
            "partial-1",
            "failed",
            "partial_native_result",
            1,
            terminal_activity="docked",
        )
    entry.runtime_data.cleaning_plans = manager
    history = sensor.MaticCleaningHistorySensor(entry)
    attributes = history.extra_state_attributes
    assert attributes["matic_entry_id"] == payload["matic_entry_id"]
    if not active:
        assert attributes["plans"] == payload["plans"]
    expected_run = payload["run"]
    if active:
        expected_run = {**expected_run, "smart_stop_enabled": True}
    assert attributes["run"] == expected_run
    assert isinstance(attributes["plans"], dict)
    assert {"matic_entry_id", "run"} <= history._unrecorded_attributes
