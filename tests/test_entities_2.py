"""Entity behavior tests."""

from __future__ import annotations

import json
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, call, patch

import pytest
from homeassistant.components.camera import async_get_image
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util import dt as dt_util

from custom_components.matic_robot import (
    binary_sensor,
    button,
    camera,
    number,
    select,
    sensor,
    switch,
    vacuum,
)
from custom_components.matic_robot.client.commands import CleaningMode, CoverageSetting
from custom_components.matic_robot.client.exceptions import CannotConnectError
from custom_components.matic_robot.entity import MaticEntity
from custom_components.matic_robot.plan_model import CleaningRoom
from custom_components.matic_robot.plans import CleaningPlanManager
from custom_components.matic_robot.stores import CleaningHistory
from tests.entity_test_support import _entry
from tests.session_fakes import set_operational


def test_sensor_and_binary_sensor_values() -> None:
    entry = _entry()
    assert MaticEntity(entry).suggested_object_id is None
    battery = sensor.MaticBatterySensor(entry)
    assert battery.native_value == 82
    assert battery.suggested_object_id == "battery"
    history = sensor.MaticCleaningHistorySensor(entry)
    assert history.available is True
    assert history.native_value == 0
    assert history.extra_state_attributes["plan_running"] is False
    assert history.extra_state_attributes["last_completed_by_room"] == {}
    assert "plans" in sensor.MaticCleaningHistorySensor._unrecorded_attributes
    assert "last_run" in sensor.MaticCleaningHistorySensor._unrecorded_attributes
    active_plan = sensor.MaticActiveCleaningPlanSensor(entry)
    next_room = sensor.MaticNextCleaningRoomSensor(entry)
    assert active_plan.native_value is None
    assert active_plan.extra_state_attributes is None
    assert next_room.native_value == "Kitchen"
    next_preview = next_room.extra_state_attributes
    assert next_preview is not None
    assert next_preview["preview"]["rooms"][0]["name"] == "Kitchen"
    assert [
        binary_sensor.MaticBinarySensor(entry, description).is_on
        for description in binary_sensor.DESCRIPTIONS
    ] == [
        False,
        True,
        False,
        False,
        None,
        None,
        False,
        None,
        None,
        None,
        None,
    ]
    assert {
        description.key
        for description in sensor.STATE_DESCRIPTIONS
        if description.entity_registry_enabled_default is False
    } == {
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
    assert vacuum.MaticVacuum(entry).suggested_object_id is None

    no_map_next = sensor.MaticNextCleaningRoomSensor(_entry(with_floor_plan=False))
    assert no_map_next.native_value is None

    compatibility = sensor.MaticFirmwareCompatibilitySensor(entry)
    assert compatibility.native_value == "baseline"
    assert compatibility.available is True
    assert compatibility.extra_state_attributes["endpoint_count"] == 40
    assert "firmware_report" in compatibility._unrecorded_attributes
    assert [
        sensor.MaticStateSensor(entry, description).native_value
        for description in sensor.STATE_DESCRIPTIONS
    ] == [
        None,
        None,
        None,
        "connected",
        7,
        600,
        None,
        None,
        None,
        600,
        -45,
        None,
    ]

    state_sensors = {
        description.key: sensor.MaticStateSensor(entry, description)
        for description in sensor.STATE_DESCRIPTIONS
    }
    assert state_sensors["current_area"].extra_state_attributes == {
        "matic_entry_id": "entry",
        "matic_metric": "current_area",
        "previous_area": None,
    }
    # Matic Map finds the sensors it shows by entry and key.
    for key in ("cleaning_phase", "run_progress", "time_remaining"):
        assert state_sensors[key].extra_state_attributes == {
            "matic_entry_id": "entry",
            "matic_metric": key,
        }
    assert {"matic_entry_id", "matic_metric"} <= (
        sensor.MaticStateSensor._unrecorded_attributes
    )
    wifi = state_sensors["wifi_state"].extra_state_attributes
    assert wifi is not None
    assert wifi["known_networks"] == 1
    assert wifi["ssid"] == "Test LAN"
    assert "networks" not in wifi
    assert "ssid" in sensor.MaticStateSensor._unrecorded_attributes
    sessions = state_sensors["local_cleaning_sessions"].extra_state_attributes
    assert sessions is not None
    assert sessions["latest_duration_seconds"] == 600
    assert sessions["latest_rooms"] == ["Kitchen"]
    assert sessions["latest_completed_rooms"] == ["Kitchen"]
    assert sessions["latest_room_durations"] == {"Kitchen": 600}
    assert sessions["latest_stop_reason"] is None
    assert state_sensors["coverage_time"].extra_state_attributes is None


def test_session_attributes_require_a_recorded_session() -> None:
    entry = _entry()
    session = entry.runtime_data.session
    session.history.set(CleaningHistory(None, None))
    description = next(
        description
        for description in sensor.STATE_DESCRIPTIONS
        if description.key == "local_cleaning_sessions"
    )

    assert sensor.MaticStateSensor(entry, description).extra_state_attributes is None


def test_next_room_preview_hides_stale_plan_errors() -> None:
    for error in (KeyError("room-1"), ValueError("plan references retired rooms")):
        entry = _entry()
        entry.runtime_data.cleaning_plans.planning.preview = MagicMock(
            side_effect=error
        )
        next_room = sensor.MaticNextCleaningRoomSensor(entry)

        assert next_room.native_value is None
        assert next_room.extra_state_attributes is None

    entry = _entry()
    entry.runtime_data.slam_map.floor_plan_is_current.return_value = False
    entry.runtime_data.cleaning_plans.planning.preview = MagicMock()
    next_room = sensor.MaticNextCleaningRoomSensor(entry)
    assert next_room.native_value is None
    entry.runtime_data.cleaning_plans.planning.preview.assert_not_called()


def test_plan_entities_preview_custom_areas_on_the_current_map() -> None:
    entry = _entry()
    floor = entry.runtime_data.session.floor.value
    preview = entry.runtime_data.cleaning_plans.planning.preview
    next_room = sensor.MaticNextCleaningRoomSensor(entry)
    plan_button = button.MaticPlanButton(entry)

    # A plan can start with a custom area, or hold areas alone.
    preview.return_value = {
        "rooms": [{"name": "Kitchen", "room_id": "room-1"}],
        "entries": [
            {"kind": "area", "area_id": "rug", "name": "Rug"},
            {"kind": "room", "room_id": "room-1", "name": "Kitchen"},
        ],
    }
    assert next_room.native_value == "Rug"
    assert plan_button.available is True
    assert all(call.kwargs["floor_plan"] is floor for call in preview.call_args_list)
    preview.return_value = {
        "rooms": [],
        "entries": [{"kind": "area", "area_id": "mat", "name": "Mat"}],
    }
    assert next_room.native_value == "Mat"
    # Previews without entries keep their room order.
    preview.return_value = {"rooms": [{"name": "Study", "room_id": "room-2"}]}
    assert next_room.native_value == "Study"
    preview.return_value = {"rooms": [], "entries": []}
    assert next_room.native_value is None


async def test_storage_backed_sensors_track_history_and_stay_available() -> None:
    entry = _entry()
    history = entry.runtime_data.cleaning_plans
    history_sensor = sensor.MaticCleaningHistorySensor(entry)
    plan_sensor = sensor.MaticActiveCleaningPlanSensor(entry)

    with patch.object(MaticEntity, "async_added_to_hass", AsyncMock()):
        for entity in (history_sensor, plan_sensor):
            entity.async_write_ha_state = MagicMock()
            await entity.async_added_to_hass()

    assert history.repository.async_add_listener.call_count == 2
    for entity, listener_call in zip(
        (history_sensor, plan_sensor),
        history.repository.async_add_listener.call_args_list,
        strict=True,
    ):
        serial, listener = listener_call.args
        assert serial == "synthetic-serial"
        listener()
        entity.async_write_ha_state.assert_called_once()

    entry.runtime_data.session.error.set(CannotConnectError("offline"))
    assert history_sensor.available is True
    assert plan_sensor.available is True


async def test_current_room_entities_share_live_sample_and_close_on_unload(
    hass,
) -> None:
    """One local timer drives all metrics, with identity and offline fences."""
    entry = _entry()
    entry.entry_id = "synthetic-entry"
    manager = CleaningPlanManager(hass)
    manager.repository.store.async_save = AsyncMock()
    entry.runtime_data.cleaning_plans = manager
    session = entry.runtime_data.session
    set_operational(session, current_area="The Kitchen")
    room = CleaningRoom("room-kitchen", "Kitchen", "vacuum", "standard")
    base = dt_util.utcnow()
    with patch("custom_components.matic_robot.plans.dt_util.utcnow", return_value=base):
        await manager.ledger.async_begin_run(
            "synthetic-serial",
            "daily",
            "partial-1",
            3,
            trigger="user",
            service="run_selected_plan",
        )
        await manager.ledger.async_mark_started(
            "synthetic-serial", "daily", room, run_id="partial-1"
        )
        await manager.ledger.async_mark_resumed("synthetic-serial", "daily", room)
    record = manager.repository.robot("synthetic-serial")["rotations"]["daily"][
        "rooms"
    ][room.room_id]
    record["duration_history_seconds"] = [100, 100, 100]
    record["duration_profiles"] = {
        f"{record['cleaning_mode']}:{record['coverage_setting']}": {
            "duration_history_seconds": [100, 100, 100],
            "duration_samples": 3,
        }
    }
    cancel_timer = MagicMock()
    with patch.object(
        sensor, "async_track_time_interval", return_value=cancel_timer
    ) as timer:
        publisher = sensor._RoomTimingPublisher(hass, entry)
    timer.assert_called_once_with(
        hass, publisher.refresh, timedelta(seconds=5), cancel_on_shutdown=True
    )
    entities = [
        sensor.MaticCurrentRoomTimingSensor(entry, description, publisher, field)
        for description, field in zip(
            sensor.CURRENT_ROOM_TIMING_DESCRIPTIONS,
            ("active_elapsed_seconds", "expected_seconds", "estimated_percent"),
            strict=True,
        )
    ]
    remove_listeners = []
    with patch.object(MaticEntity, "async_added_to_hass", AsyncMock()):
        for entity in entities:
            entity.async_write_ha_state = MagicMock()
            entity.async_on_remove = remove_listeners.append
            await entity.async_added_to_hass()
    with patch(
        "custom_components.matic_robot.plans.dt_util.utcnow",
        return_value=base + timedelta(seconds=35),
    ):
        publisher.refresh()
    assert [entity.native_value for entity in entities] == [35, 100, 35]
    attributes = entities[-1].extra_state_attributes
    assert (
        attributes
        == json.loads(
            (
                Path(__file__).parent
                / "browser/fixtures/matic_current_room_timing.json"
            ).read_text()
        )["attributes"]
    )
    assert len({id(entity._publisher.data) for entity in entities}) == 1
    for entity in entities:
        entity.async_write_ha_state.assert_called_once()

    # A timer sample is the same read-only producer as an immediate manager event.
    with patch(
        "custom_components.matic_robot.plans.dt_util.utcnow",
        return_value=base + timedelta(seconds=35),
    ):
        publisher.refresh()
        for entity in entities:
            entity.async_write_ha_state.assert_called_once()
        await manager.ledger.async_mark_suspended(
            "synthetic-serial", "daily", room, "paused"
        )
        assert publisher.data is None  # Source/manager disagree during the handoff.
        set_operational(session, paused=True, cleaning=False)
    with patch(
        "custom_components.matic_robot.plans.dt_util.utcnow",
        return_value=base + timedelta(hours=1),
    ):
        publisher.refresh()
        assert [entity.native_value for entity in entities] == [35, 100, 35]
        session.error.set(CannotConnectError("offline"))
        assert all(entity.native_value is None for entity in entities)
        assert all(not entity.available for entity in entities)
        session.error.set(None)
        set_operational(session, current_area="Study")
        publisher.refresh()
        assert publisher.data is None
        set_operational(session, current_area="Kitchen")
        publisher.refresh()
        assert publisher.data is not None
        async with manager.control.lock("synthetic-serial"):
            await manager.control.async_replace_managed_motion("synthetic-serial")
            assert (
                manager.control.cancellation_reason("synthetic-serial")
                == "motion_replaced"
            )
            assert publisher.data is None  # Clear immediately, without a timer tick.
        manager.control.prepare_run("synthetic-serial")
        publisher.refresh()
        assert publisher.data is not None
        manager.repository.robot("synthetic-serial")["last_run"]["run_id"] = (
            "replacement"
        )
        publisher.refresh()
        assert publisher.data is None
        set_operational(session, paused=False, cleaning=False)
        publisher.refresh()
        assert publisher.data is None
    for remove in remove_listeners:
        remove()
    assert publisher._listeners == set()
    close = entry.async_on_unload.call_args.args[0]
    close()
    cancel_timer.assert_called_once()
    assert session.state._listeners == session.error._listeners == []
    with patch.object(manager.history, "current_room_timing") as read:
        publisher.refresh()
        read.assert_not_called()


async def test_firmware_sensor_tracks_background_snapshot_completion() -> None:
    entry = _entry()
    tracker = entry.runtime_data.firmware_tracker
    entity = sensor.MaticFirmwareCompatibilitySensor(entry)
    entity.async_write_ha_state = MagicMock()

    with patch.object(MaticEntity, "async_added_to_hass", AsyncMock()):
        await entity.async_added_to_hass()

    robot_id, listener = tracker.async_add_listener.call_args.args
    assert robot_id == "entry"
    listener()
    entity.async_write_ha_state.assert_called_once()


async def test_verified_setting_entities_write_and_refresh() -> None:
    entry = _entry()
    session = entry.runtime_data.session
    switches = [
        switch.MaticSettingSwitch(entry, description)
        for description in switch.DESCRIPTIONS
    ]

    assert [entity.is_on for entity in switches] == [
        False,
        True,
        False,
        False,
    ]
    assert all(entity.available for entity in switches)
    assert [entity.extra_state_attributes for entity in switches] == [
        {"matic_entry_id": entry.entry_id, "matic_setting": description.key}
        for description in switch.DESCRIPTIONS
    ]

    await switches[0].async_turn_on()
    await switches[1].async_turn_off()
    await switches[2].async_turn_on()
    await switches[3].async_turn_on()

    assert session.client.async_set_binary_setting.await_args_list == [
        call("child_lock", True),
        call("pet_waste", False),
        call("voice", True),
    ]
    session.client.async_set_deep_mop.assert_awaited_once_with(True)

    water_flow = number.MaticWaterFlowNumber(entry)
    assert water_flow.native_value == 1.0
    assert water_flow.available is True
    await water_flow.async_set_native_value(1.4)
    session.client.async_set_water_flow.assert_awaited_once_with(1.4)
    assert session.heartbeat.async_request_full_refresh.await_count == 5


@pytest.mark.parametrize("entity_kind", ["switch", "number"])
async def test_setting_confirmation_failure_uses_safe_translation(
    entity_kind: str,
) -> None:
    entry = _entry()
    session = entry.runtime_data.session
    if entity_kind == "switch":
        entity = switch.MaticSettingSwitch(entry, switch.DESCRIPTIONS[-1])
        session.client.async_set_deep_mop.side_effect = CannotConnectError(
            "private transport detail"
        )
        operation = entity.async_turn_on()
    else:
        entity = number.MaticWaterFlowNumber(entry)
        session.client.async_set_water_flow.side_effect = CannotConnectError(
            "private transport detail"
        )
        operation = entity.async_set_native_value(1.4)

    with pytest.raises(HomeAssistantError) as error:
        await operation

    assert error.value.translation_domain == "matic_robot"
    assert error.value.translation_key == "setting_unconfirmed"
    assert error.value.__suppress_context__ is True
    session.heartbeat.async_request_full_refresh.assert_not_awaited()


async def test_saved_plan_select_and_native_button() -> None:
    entry = _entry()
    plan_select = select.MaticSavedPlanSelect(entry)

    assert plan_select.options == ["Whole home"]
    assert plan_select.current_option == "Whole home"
    await plan_select.async_select_option("Whole home")
    entry.runtime_data.cleaning_plans.catalog.async_select_plan.assert_awaited_once_with(
        "synthetic-serial", "whole_home"
    )

    plan_button = button.MaticPlanButton(entry)
    assert plan_button.available is True
    local_hass = SimpleNamespace(services=SimpleNamespace(async_call=AsyncMock()))
    plan_button.hass = local_hass
    with patch.object(
        plan_button, "_vacuum_entity_id", return_value="vacuum.test_robot"
    ):
        await plan_button.async_press()
    local_hass.services.async_call.assert_awaited_once_with(
        "matic_robot",
        "run_selected_plan",
        {"entity_id": "vacuum.test_robot"},
        blocking=True,
    )

    registry_entry = SimpleNamespace(
        domain="vacuum", platform="matic_robot", entity_id="vacuum.test_robot"
    )
    with (
        patch("custom_components.matic_robot.occupancy.er.async_get"),
        patch(
            "custom_components.matic_robot.occupancy.er.async_entries_for_config_entry",
            return_value=[registry_entry],
        ),
    ):
        assert plan_button._vacuum_entity_id() == "vacuum.test_robot"

    with (
        patch("custom_components.matic_robot.occupancy.er.async_get"),
        patch(
            "custom_components.matic_robot.occupancy.er.async_entries_for_config_entry",
            return_value=[],
        ),
        pytest.raises(HomeAssistantError, match="unavailable"),
    ):
        plan_button._vacuum_entity_id()


async def test_custom_area_select_and_native_button() -> None:
    entry = _entry()
    history = entry.runtime_data.cleaning_plans
    area_select = select.MaticCustomAreaSelect(entry)

    assert area_select.options == ["Litter box"]
    assert area_select.current_option == "Litter box"
    await area_select.async_select_option("Litter box")
    history.catalog.async_select_area.assert_awaited_once_with(
        "synthetic-serial", "litter_box"
    )
    area_select.async_write_ha_state = MagicMock()
    with patch.object(MaticEntity, "async_added_to_hass", AsyncMock()):
        await area_select.async_added_to_hass()
    serial, listener = history.repository.async_add_listener.call_args.args
    assert serial == "synthetic-serial"
    listener()
    area_select.async_write_ha_state.assert_called_once()

    area_button = button.MaticAreaButton(entry)
    assert area_button.available is True
    local_hass = SimpleNamespace(services=SimpleNamespace(async_call=AsyncMock()))
    area_button.hass = local_hass
    with patch.object(
        area_button, "_vacuum_entity_id", return_value="vacuum.test_robot"
    ):
        await area_button.async_press()
    local_hass.services.async_call.assert_awaited_once_with(
        "matic_robot",
        "clean_area",
        {"entity_id": "vacuum.test_robot", "area": "litter_box"},
        blocking=True,
    )

    history.catalog.area.side_effect = KeyError(None)
    assert area_button.available is False
    assert button.MaticAreaButton(_entry(with_floor_plan=False)).available is False

    history.catalog.area.side_effect = None
    entry.runtime_data.slam_map.floor_plan_is_current.return_value = False
    assert area_button.available is False
    entry.runtime_data.slam_map.floor_plan_is_current.return_value = True
    area_button.async_write_ha_state = MagicMock()
    with patch.object(MaticEntity, "async_added_to_hass", AsyncMock()):
        await area_button.async_added_to_hass()
    serial, listener = history.repository.async_add_listener.call_args.args
    assert serial == "synthetic-serial"
    listener()
    area_button.async_write_ha_state.assert_called_once()
    floor_listener = entry.runtime_data.slam_map.async_add_listener.call_args.args[0]
    area_button.async_write_ha_state.reset_mock()
    floor_listener()
    area_button.async_write_ha_state.assert_not_called()
    entry.runtime_data.slam_map.floor_plan_is_current.return_value = False
    floor_listener()
    floor_listener()
    area_button.async_write_ha_state.assert_called_once()
    with patch.object(MaticEntity, "_handle_store_update") as parent_update:
        area_button._handle_store_update()
    parent_update.assert_called_once_with()

    registry_entry = SimpleNamespace(
        domain="vacuum", platform="matic_robot", entity_id="vacuum.test_robot"
    )
    with (
        patch("custom_components.matic_robot.occupancy.er.async_get"),
        patch(
            "custom_components.matic_robot.occupancy.er.async_entries_for_config_entry",
            return_value=[registry_entry],
        ),
    ):
        assert area_button._vacuum_entity_id() == "vacuum.test_robot"
    with (
        patch("custom_components.matic_robot.occupancy.er.async_get"),
        patch(
            "custom_components.matic_robot.occupancy.er.async_entries_for_config_entry",
            return_value=[],
        ),
        pytest.raises(HomeAssistantError, match="unavailable"),
    ):
        area_button._vacuum_entity_id()


async def test_plan_button_disables_an_impossible_run_and_refreshes() -> None:
    entry = _entry()
    history = entry.runtime_data.cleaning_plans
    start_button = button.MaticPlanButton(entry)

    entry.runtime_data.session.error.set(CannotConnectError("offline"))
    assert start_button.available is False
    entry.runtime_data.session.error.set(None)

    history.planning.preview.side_effect = KeyError("missing")
    assert start_button.available is False
    history.planning.preview.side_effect = None
    entry.runtime_data.slam_map.floor_plan_is_current.return_value = False
    assert start_button.available is False
    entry.runtime_data.slam_map.floor_plan_is_current.return_value = True
    assert button.MaticPlanButton(_entry(with_floor_plan=False)).available is False

    start_button.async_write_ha_state = MagicMock()
    with patch.object(MaticEntity, "async_added_to_hass", AsyncMock()):
        await start_button.async_added_to_hass()
    serial, listener = history.repository.async_add_listener.call_args.args
    assert serial == "synthetic-serial"
    listener()
    start_button.async_write_ha_state.assert_called_once()
    floor_listener = entry.runtime_data.slam_map.async_add_listener.call_args.args[0]
    start_button.async_write_ha_state.reset_mock()
    floor_listener()
    start_button.async_write_ha_state.assert_not_called()
    entry.runtime_data.slam_map.floor_plan_is_current.return_value = False
    floor_listener()
    floor_listener()
    start_button.async_write_ha_state.assert_called_once()
    with patch.object(MaticEntity, "_handle_store_update") as parent_update:
        start_button._handle_store_update()
    parent_update.assert_called_once_with()


async def test_saved_plan_select_rerenders_when_plans_change() -> None:
    entry = _entry()
    history = entry.runtime_data.cleaning_plans
    plan_select = select.MaticSavedPlanSelect(entry)
    plan_select.async_write_ha_state = MagicMock()

    with patch.object(MaticEntity, "async_added_to_hass", AsyncMock()):
        await plan_select.async_added_to_hass()

    serial, listener = history.repository.async_add_listener.call_args.args
    assert serial == "synthetic-serial"
    listener()
    plan_select.async_write_ha_state.assert_called_once()


async def test_selects_update_next_clean_preferences(hass) -> None:
    entry = _entry()
    mode = select.MaticCleaningModeSelect(entry)
    coverage = select.MaticCoverageSettingSelect(entry)
    mode.hass = hass
    coverage.hass = hass
    mode.async_write_ha_state = MagicMock()
    coverage.async_write_ha_state = MagicMock()
    hass.config_entries.async_update_entry = MagicMock(
        side_effect=lambda config_entry, **changes: setattr(
            config_entry, "options", changes["options"]
        )
    )

    await mode.async_select_option(CleaningMode.VACUUM.value)
    await coverage.async_select_option(CoverageSetting.HEAVY_DUTY.value)

    assert mode.current_option == CleaningMode.VACUUM.value
    assert coverage.current_option == CoverageSetting.HEAVY_DUTY.value
    assert entry.options == {
        "cleaning_mode": CleaningMode.VACUUM.value,
        "coverage_setting": CoverageSetting.HEAVY_DUTY.value,
    }
    mode.async_write_ha_state.assert_called_once()
    coverage.async_write_ha_state.assert_called_once()


@pytest.mark.parametrize(
    "camera_type", [camera.MaticMapCamera, camera.MaticPhotorealisticMapCamera]
)
async def test_camera_snapshot_keeps_png_type_and_skips_jpeg_scaling(
    hass, camera_type
) -> None:
    """Home Assistant must serve our PNG without feeding it to its JPEG scaler."""
    entity = camera_type(_entry())
    entity.hass = hass
    png = b"\x89PNG\r\n\x1a\nsynthetic-image"
    with (
        patch(
            "homeassistant.components.camera.get_camera_from_entity_id",
            return_value=entity,
        ),
        patch.object(entity, "async_camera_image", return_value=png) as render,
        patch("homeassistant.components.camera.scale_jpeg_camera_image") as scale,
    ):
        result = await async_get_image(hass, "camera.test_robot", width=320, height=240)
    assert result.content_type == "image/png"
    assert result.content == png
    render.assert_awaited_once_with(width=320, height=240)
    scale.assert_not_called()
