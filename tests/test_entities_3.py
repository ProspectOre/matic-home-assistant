"""Entity behavior tests."""

from __future__ import annotations

import asyncio
import json
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import UUID

import pytest
from homeassistant.components.vacuum.const import VacuumActivity
from homeassistant.exceptions import ServiceValidationError

from custom_components.matic_robot import binary_sensor, button, camera, sensor, vacuum
from custom_components.matic_robot.client.commands import CleaningMode, CoverageSetting
from custom_components.matic_robot.client.models import RunProgress
from custom_components.matic_robot.entity import MaticEntity
from custom_components.matic_robot.slam_decoded_map import DecodedMap
from custom_components.matic_robot.slam_map_store import (
    CANDIDATE_CLASSIFICATION_SECONDS,
    SlamMapStore,
)
from custom_components.matic_robot.stores import CleaningHistory
from tests.entity_test_support import (
    _SESSION_KEY,
    _STRUCTURES,
    _TILES,
    INTEGRATION,
    _assert_current_coverage_call,
    _entry,
    _floor_plan,
    _session_record,
    _state,
)
from tests.session_fakes import managed_clean_rooms, set_operational
from tests.test_slam_map import synthetic_slam_entry, synthetic_structure_entry


async def test_camera_clamps_dimensions_and_renders_locally(hass) -> None:
    entity = camera.MaticMapCamera(_entry())
    entity.hass = hass
    with patch(
        "custom_components.matic_robot.camera.render_floor_plan",
        return_value=b"synthetic-png",
    ) as render:
        image = await entity.async_camera_image(width=1, height=9999)
        cached = await entity.async_camera_image(width=1, height=9999)

    assert image == b"synthetic-png"
    assert cached == image
    assert render.call_count == 1
    assert render.call_args.kwargs == {"width": 256, "height": 4096}
    assert entity.extra_state_attributes == {
        "matic_entry_id": "entry",
        "map_floor_coherent": True,
        "map_session_verified": True,
        "robot_location_source": "exact_pose",
        "source": "local_room_map",
    }
    assert entity._unrecorded_attributes == frozenset({"matic_entry_id"})

    with patch.object(entity, "async_write_ha_state") as write_state:
        await entity.async_added_to_hass()
        store = entity._store
        store.async_add_listener.assert_called_once_with(
            entity._async_handle_store_update
        )
        store.floor_plan_is_current.return_value = False
        entity._async_handle_store_update()
        entity._async_handle_store_update()
        store.floor_plan_is_current.return_value = True
        entity._async_handle_store_update()

    assert write_state.call_count == 2

    store.floor_plan_is_current.return_value = False
    with patch.object(MaticEntity, "_handle_store_update") as update_state:
        entity._handle_store_update()
    assert entity._published_floor_coherent is False
    update_state.assert_called_once_with()

    entry = _entry()
    entry.runtime_data.slam_map.floor_plan_is_current.return_value = False
    entry.runtime_data.slam_map.live_session_verified = False
    entity = camera.MaticMapCamera(entry)
    entity.hass = hass
    with patch(
        "custom_components.matic_robot.camera.render_floor_plan",
        return_value=b"transition-png",
    ) as transition_render:
        assert await entity.async_camera_image() == b"transition-png"

    transition_render.assert_called_once_with(
        None,
        None,
        None,
        width=1024,
        height=1024,
    )
    assert entity.extra_state_attributes == {
        "matic_entry_id": "entry",
        "map_floor_coherent": False,
        "map_session_verified": False,
        "robot_location_source": "unavailable",
        "source": "local_room_map",
    }


@pytest.mark.parametrize("revoke_then_recover", [False, True])
async def test_camera_discards_render_when_floor_changes_in_executor(
    hass, revoke_then_recover
) -> None:
    entry = _entry()
    store = entry.runtime_data.slam_map
    entity = camera.MaticMapCamera(entry)
    entity.hass = hass

    def render(floor_plan, _pose, _current_area, **_kwargs) -> bytes:
        if floor_plan is not None:
            if revoke_then_recover:
                entry.runtime_data.session.heartbeat.floor_read_generation = 2
            else:
                store.floor_plan_is_current.return_value = False
            return b"stale-floor"
        return b"map-unavailable"

    with patch(
        "custom_components.matic_robot.camera.render_floor_plan",
        side_effect=render,
    ) as renderer:
        assert await entity.async_camera_image() == b"map-unavailable"

    assert renderer.call_count == 2
    assert renderer.call_args_list[-1].args[:3] == (None, None, None)
    assert entity._cached_image_key is None
    assert entity._cached_image is None


@pytest.mark.parametrize("photorealistic", [False, True])
@pytest.mark.parametrize("expire_in_render", [False, True])
async def test_camera_native_pose_expiry_invalidates_cached_marker(
    hass, photorealistic, expire_in_render
) -> None:
    entry = _entry()
    session = entry.runtime_data.session
    clock = SimpleNamespace(now=session.pose_on(session.floor.value).observed_at)
    entity_type = (
        camera.MaticPhotorealisticMapCamera if photorealistic else camera.MaticMapCamera
    )
    entity = entity_type(entry)
    entity.hass = hass

    def render(*args, **_kwargs):
        pose = args[2].pose if photorealistic else args[1]
        if pose is not None and expire_in_render:
            clock.now += 6.0
        return b"with-marker" if pose is not None else b"without-marker"

    renderer_name = (
        "_render_photorealistic_tiles" if photorealistic else "render_floor_plan"
    )
    with (
        patch(
            "custom_components.matic_robot.client.floor_plan.time.time",
            side_effect=lambda: clock.now,
        ),
        patch(
            f"custom_components.matic_robot.camera.{renderer_name}", side_effect=render
        ) as renderer,
    ):
        first = await entity.async_camera_image()
        assert first == (b"without-marker" if expire_in_render else b"with-marker")
        clock.now = session.pose_on(session.floor.value).observed_at + 6.0
        assert await entity.async_camera_image() == b"without-marker"
        assert await entity.async_camera_image() == b"without-marker"
        assert entity.extra_state_attributes["robot_location_source"] != "exact_pose"
    assert renderer.call_count == 2


async def test_photorealistic_camera_fetches_and_renders_local_tiles(hass) -> None:
    entry = _entry()
    store = entry.runtime_data.slam_map
    store.async_decoded_map.return_value = DecodedMap(1, None, _TILES, ())
    store.tile_count = 1
    store.structure_tile_count = 1
    store.map_complete = True
    store.revision = 1
    entity = camera.MaticPhotorealisticMapCamera(entry)
    entity.hass = hass
    assert entity.entity_registry_enabled_default is False
    with patch(
        "custom_components.matic_robot.camera._render_photorealistic_tiles",
        return_value=b"photorealistic-png",
    ) as render:
        image = await entity.async_camera_image(width=5000, height=3000)
        cached = await entity.async_camera_image(width=5000, height=3000)

    assert image == b"photorealistic-png"
    assert cached == image
    render.assert_called_once()
    assert render.call_args.kwargs["width"] == 4096
    assert render.call_args.kwargs["height"] == 3000
    assert entity.extra_state_attributes == {
        "matic_entry_id": "entry",
        "cached_tiles": 1,
        "structural_tiles": 1,
        "map_complete": True,
        "map_revision": 1,
        "map_floor_coherent": True,
        "map_session_verified": True,
        "robot_location_source": "exact_pose",
        "source": "local_robot_slam",
        "scene_url": "/api/matic_robot/slam_scene/entry",
    }
    assert entity._unrecorded_attributes == frozenset({"matic_entry_id"})

    with patch.object(entity, "async_write_ha_state") as write_state:
        await entity.async_added_to_hass()
        store.async_add_listener.assert_called_once_with(
            entity._async_handle_store_update
        )
        store.floor_plan_is_current.return_value = False
        entity._async_handle_store_update()
        entity._async_handle_store_update()
        store.floor_plan_is_current.return_value = True
        entity._async_handle_store_update()

    assert write_state.call_count == 2

    store.floor_plan_is_current.return_value = False
    with patch.object(MaticEntity, "_handle_store_update") as update_state:
        entity._handle_store_update()
    assert entity._published_floor_coherent is False
    update_state.assert_called_once_with()

    assert entity.extra_state_attributes["robot_location_source"] == "unavailable"


async def test_photorealistic_camera_withholds_a_restored_map_before_revalidation(
    hass,
) -> None:
    entry = _entry()
    store = entry.runtime_data.slam_map
    store.floor_plan_is_current.return_value = False
    store.async_decoded_map.return_value = DecodedMap(1, None, _TILES, _STRUCTURES)
    entity = camera.MaticPhotorealisticMapCamera(entry)
    entity.hass = hass

    with (
        patch(
            "custom_components.matic_robot.camera._render_photorealistic_tiles"
        ) as render,
        patch(
            "custom_components.matic_robot.camera.render_floor_plan",
            return_value=b"map-unavailable",
        ) as unavailable_render,
    ):
        assert await entity.async_camera_image() == b"map-unavailable"

    render.assert_not_called()
    unavailable_render.assert_called_once_with(
        None,
        None,
        None,
        width=1024,
        height=1024,
    )
    assert entity._cached_key is None
    assert entity._cached_image is None


@pytest.mark.parametrize("revoke_then_recover", [False, True])
async def test_photorealistic_camera_discards_render_when_floor_changes(
    hass, revoke_then_recover
) -> None:
    entry = _entry()
    store = entry.runtime_data.slam_map
    store.async_decoded_map.return_value = DecodedMap(1, None, _TILES, ())
    entity = camera.MaticPhotorealisticMapCamera(entry)
    entity.hass = hass

    def render(*_args, **_kwargs) -> bytes:
        if revoke_then_recover:
            entry.runtime_data.session.heartbeat.floor_read_generation = 2
        else:
            store.floor_plan_is_current.return_value = False
        return b"stale-floor"

    with (
        patch(
            "custom_components.matic_robot.camera._render_photorealistic_tiles",
            side_effect=render,
        ) as renderer,
        patch(
            "custom_components.matic_robot.camera.render_floor_plan",
            return_value=b"map-unavailable",
        ) as unavailable_renderer,
    ):
        assert await entity.async_camera_image() == b"map-unavailable"

    renderer.assert_called_once()
    unavailable_renderer.assert_called_once_with(
        None,
        None,
        None,
        width=1024,
        height=1024,
    )
    assert entity._cached_key is None
    assert entity._cached_image is None


async def test_photorealistic_camera_rechecks_cache_after_render_lock(hass) -> None:
    entry = _entry()
    entity = camera.MaticPhotorealisticMapCamera(entry)
    entity.hass = hass
    await entity._render_lock.acquire()
    task = hass.async_create_task(entity.async_camera_image())
    await asyncio.sleep(0)
    data = camera._map_view(entry.runtime_data.session)
    entity._cached_key = (
        entry.runtime_data.slam_map.revision,
        id(data.floor_plan),
        True,
        data.pose,
        data.current_area,
        1024,
        1024,
        camera._floor_render_identity(entry.runtime_data.slam_map, data, 0),
    )
    entity._cached_image = b"finished-by-first-request"
    entity._render_lock.release()

    assert await task == b"finished-by-first-request"


async def test_photorealistic_camera_rechecks_coherence_after_render_lock(
    hass,
) -> None:
    entry = _entry()
    store = entry.runtime_data.slam_map
    entity = camera.MaticPhotorealisticMapCamera(entry)
    entity.hass = hass
    await entity._render_lock.acquire()

    with (
        patch(
            "custom_components.matic_robot.camera._render_photorealistic_tiles"
        ) as render,
        patch(
            "custom_components.matic_robot.camera.render_floor_plan",
            return_value=b"map-unavailable",
        ) as unavailable_render,
    ):
        task = hass.async_create_task(entity.async_camera_image())
        await asyncio.sleep(0)
        store.floor_plan_is_current.return_value = False
        entity._render_lock.release()
        assert await task == b"map-unavailable"

    render.assert_not_called()
    unavailable_render.assert_called_once_with(
        None,
        None,
        None,
        width=1024,
        height=1024,
    )
    assert entity._cached_key is None
    assert entity._cached_image is None


async def test_camera_publishes_session_changes_without_a_floor_change(hass) -> None:
    entry = _entry()
    store = entry.runtime_data.slam_map
    store.floor_plan_is_current.return_value = False
    store.live_session_verified = False
    entity = camera.MaticMapCamera(entry)
    entity.hass = hass

    with patch.object(entity, "async_write_ha_state") as write_state:
        await entity.async_added_to_hass()
        store.live_session_verified = True
        entity._async_handle_store_update()
        entity._async_handle_store_update()

    assert write_state.call_count == 1
    assert entity._published_floor_coherent is False
    assert entity._published_session_verified is True


def test_photorealistic_camera_passes_both_layers_to_renderer() -> None:
    with patch(
        "custom_components.matic_robot.camera.render_slam_map",
        return_value=b"rendered",
    ) as render:
        result = camera._render_photorealistic_tiles(
            _TILES,
            _STRUCTURES,
            camera._map_view(_state(floor_plan=_floor_plan())),
            floor_plan_coherent=True,
            width=640,
            height=480,
        )

    assert result == b"rendered"
    assert len(render.call_args.args[0]) == 1
    assert len(render.call_args.kwargs["structure_tiles"]) == 1
    assert render.call_args.kwargs["robot_position"] == (1, 2, "exact_pose")


def test_photorealistic_camera_withholds_mismatched_floor_overlays() -> None:
    with patch(
        "custom_components.matic_robot.camera.render_slam_map",
        return_value=b"rendered",
    ) as render:
        result = camera._render_photorealistic_tiles(
            _TILES,
            _STRUCTURES,
            camera._map_view(_state(floor_plan=_floor_plan())),
            floor_plan_coherent=False,
            width=640,
            height=480,
        )

    assert result == b"rendered"
    assert render.call_args.kwargs["floor_plan"] is None
    assert render.call_args.kwargs["robot_position"] is None


async def test_managed_vacuum_room_clean_requires_settings_readback() -> None:
    entry = _entry()
    session_id = "11111111-1111-4111-8111-111111111111"

    await managed_clean_rooms(entry, ["room-2"], token=7, session_id=session_id)

    coverage_call = entry.runtime_data.session.client.async_start_coverage.await_args
    assert coverage_call.args[1] == ["protocol-2"]
    _assert_current_coverage_call(
        coverage_call,
        {
            "cleaning_mode": CleaningMode.BOTH,
            "coverage_setting": CoverageSetting.STANDARD,
            "ordered": False,
            "require_settings_readback": True,
            "expected_idle_revision": None,
            "session_id": UUID(session_id),
        },
    )
    entry.runtime_data.cleaning_plans.control.managed_command.assert_called_once_with(
        "synthetic-serial", 7
    )


async def test_paused_vacuum_with_latched_warning_reports_paused_and_problem() -> None:
    """A latched warning must not turn a paused robot back into cleaning."""
    entry = _entry(paused=True)
    session = entry.runtime_data.session
    # Firmware keeps the mission flag set while paused; warning 326 is latched.
    set_operational(session, cleaning=True, error_codes=(326,))
    entity = vacuum.MaticVacuum(entry)

    assert entity.activity is VacuumActivity.PAUSED, entity.activity
    problem = next(
        description
        for description in binary_sensor.DESCRIPTIONS
        if description.key == "problem"
    )
    assert binary_sensor.MaticBinarySensor(entry, problem).is_on is True


def test_problem_sensor_names_the_current_errors() -> None:
    """The Problem sensor is where an automation reads the robot's error names."""
    entry = _entry()
    session = entry.runtime_data.session
    set_operational(session, error_codes=(220, 326))

    attributes = {
        description.key: binary_sensor.MaticBinarySensor(
            entry, description
        ).extra_state_attributes
        for description in binary_sensor.DESCRIPTIONS
    }

    assert attributes["problem"] == {
        "errors": ["Mopping water unavailable", "error_code_326"]
    }
    assert attributes["charging"] is None


async def test_vacuum_attributes_and_segments_survive_a_missing_floor_plan() -> None:
    entity = vacuum.MaticVacuum(_entry())
    assert entity.extra_state_attributes == {
        "matic_entry_id": "entry",
        "recharge_and_resume": False,
        "previous_area": None,
        "rooms": {"room-1": "Kitchen", "room-2": "Study"},
    }
    assert vacuum.MaticVacuum._unrecorded_attributes == frozenset(
        {"matic_entry_id", "rooms", "previous_area"}
    )

    bare_entry = _entry(with_floor_plan=False)
    set_operational(
        bare_entry.runtime_data.session, state_codes=(119, 131), cleaning=True
    )
    bare_entry.runtime_data.session.progress.set(RunProgress(900, 300))
    bare = vacuum.MaticVacuum(bare_entry)
    assert bare.extra_state_attributes == {
        "matic_entry_id": "entry",
        "recharge_and_resume": False,
        "previous_area": None,
        "rooms": {},
    }
    assert await bare.async_get_segments() == []


def test_vacuum_rejects_a_missing_or_empty_room_map() -> None:
    floor_plans = (None, replace(_floor_plan(), rooms=()))
    for floor_plan in floor_plans:
        entry = _entry(with_floor_plan=False)
        if floor_plan is not None:
            entry.runtime_data.session.floor.set(floor_plan)
        entity = vacuum.MaticVacuum(entry)
        with pytest.raises(ServiceValidationError) as raised:
            entity._commands.floor_plan()
        assert raised.value.translation_key == "room_plan_unavailable"


async def test_redo_last_clean_skips_a_clean_still_open() -> None:
    """The simulated robot writes history only when a clean ends, so the open
    record a real robot lists is faked here."""
    entry = _entry(idle=True)
    client = entry.runtime_data.session.client
    newest = _SESSION_KEY[:-1] + b"\x01"
    open_session = _SESSION_KEY[:-1] + b"\x02"
    still_open = _session_record(open_session, "2026-10-31T10:00:00", None)
    client.async_get_cleaning_session_records.return_value = (
        _session_record(_SESSION_KEY, "2026-10-29T10:00:00", "2026-10-29T11:00:00"),
        _session_record(newest, "2026-10-30T10:00:00", "2026-10-30T10:30:00"),
        still_open,
    )

    await vacuum.MaticVacuum(entry).async_send_command("redo last clean")

    client.async_redo_clean.assert_awaited_once_with(newest)

    client.async_get_cleaning_session_records.return_value = (still_open,)
    with pytest.raises(ServiceValidationError) as open_only:
        await vacuum.MaticVacuum(entry).async_redo_last_clean()
    assert open_only.value.translation_key == "redo_no_previous_clean"
    client.async_redo_clean.assert_awaited_once()


async def test_room_statistics_sensors_use_verified_managed_runs() -> None:
    """A verified managed run still populates room statistics."""
    entry = _entry()
    kitchen = entry.runtime_data.session.floor.value.rooms[0]
    entry.runtime_data.cleaning_plans.history.snapshot.return_value = {
        **entry.runtime_data.cleaning_plans.history.snapshot.return_value,
        "plan_history": {
            "whole_home": {
                "rooms": {
                    kitchen.id: {
                        "room_id": kitchen.id,
                        "last_started": "2026-01-01T08:00:00+00:00",
                        "last_completed": "2026-01-01T08:10:00+00:00",
                        "last_duration_seconds": 600,
                        "last_result": "completed",
                    }
                }
            }
        },
    }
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

    assert duration.native_value == 600
    assert last_cleaned.native_value is not None
    assert last_cleaned.native_value.isoformat() == "2026-01-01T08:10:00+00:00"


def test_native_session_exposes_unrecorded_per_mode_outcomes():
    from custom_components.matic_robot.client.models import CleaningModeResult

    entry = _entry()
    session = entry.runtime_data.session
    latest = session.history.value.latest_session
    session.history.set(
        CleaningHistory(
            replace(
                latest,
                rooms=("Study", "Store", "Unknown"),
                mode_results=(
                    CleaningModeResult("Study", "mop", "partial", 20),
                    CleaningModeResult("Store", "mop", "unattempted", 0),
                    CleaningModeResult("Unknown", "mop", None, None),
                ),
            ),
            replace(
                latest,
                rooms=("Study", "Store", "Unknown"),
                mode_results=(
                    CleaningModeResult("Study", "mop", "partial", 20),
                    CleaningModeResult("Store", "mop", "unattempted", 0),
                    CleaningModeResult("Unknown", "mop", None, None),
                ),
            ),
        )
    )
    description = next(
        item
        for item in sensor.STATE_DESCRIPTIONS
        if item.key == "local_cleaning_sessions"
    )
    attributes = sensor.MaticStateSensor(entry, description).extra_state_attributes
    assert attributes["latest_rooms"] == ["Study"]
    assert attributes["latest_mode_results"][:1] == [
        {
            "room": "Study",
            "cleaning_mode": "mop",
            "status": "partial",
            "duration_seconds": 20,
        }
    ]
    assert "latest_mode_results" in sensor.MaticStateSensor._unrecorded_attributes


@pytest.mark.parametrize("structural_first", [False, True])
async def test_idle_map_pages_do_not_toggle_floor_bound_buttons(
    hass, structural_first: bool
) -> None:
    """Unknown map replays fail closed until active evidence is refreshed."""
    entry = _entry(idle=True)
    store = SlamMapStore(hass, "synthetic-idle-buttons")
    entry.runtime_data.slam_map = store
    await store.async_add(synthetic_slam_entry(mission_id=7))
    await store.async_add_structure(synthetic_structure_entry(mission_id=7))
    buttons = [button.MaticAreaButton(entry), button.MaticPlanButton(entry)]
    writes: list[tuple[int, bool]] = []
    with patch.object(MaticEntity, "async_added_to_hass", AsyncMock()):
        for index, entity in enumerate(buttons):
            entity.async_write_ha_state = MagicMock(
                side_effect=lambda index=index, entity=entity: writes.append(
                    (index, entity.available)
                )
            )
            await entity.async_added_to_hass()
    assert all(entity.available for entity in buttons)
    add = store.async_add_structure if structural_first else store.async_add
    fixture = synthetic_structure_entry if structural_first else synthetic_slam_entry
    with patch(
        "custom_components.matic_robot.slam_map_store.monotonic", return_value=0
    ):
        for page_x in range(100):
            await add(fixture(mission_id=2, page_x=page_x))
    assert sorted(writes) == [(index, False) for index in range(2)]
    with patch(
        "custom_components.matic_robot.slam_map_store.monotonic",
        return_value=CANDIDATE_CLASSIFICATION_SECONDS + 1,
    ):
        await store.async_add(synthetic_slam_entry(mission_id=7))
        await store.async_add_structure(synthetic_structure_entry(mission_id=7))
        assert all(entity.available for entity in buttons)
        assert sorted(writes[2:]) == [(index, True) for index in range(2)]
        writes.clear()
        for page_x in range(100):
            await add(fixture(mission_id=2, page_x=page_x))
        assert sorted(writes) == [(index, False) for index in range(2)]
        assert not any(entity.available for entity in buttons)
        # Independent active-layer evidence restores the current floor.
        await store.async_add(synthetic_slam_entry(mission_id=7))
        await store.async_add_structure(synthetic_structure_entry(mission_id=7))
        assert all(entity.available for entity in buttons)
        writes.clear()
        # Fresh content from the alternative floor disables every action.
        await add(fixture(mission_id=2, page_x=100))
        assert sorted(writes) == [(index, False) for index in range(2)]
        assert not any(entity.available for entity in buttons)
    await store.async_shutdown()


def test_unnamed_robot_device_uses_the_translated_fallback_name() -> None:
    entry = _entry()
    session = entry.runtime_data.session
    assert MaticEntity(entry).device_info["name"] == "Test Robot"

    session.info = replace(session.info, name="", hostname="matic-ab12.local.")
    device = MaticEntity(entry).device_info
    assert "name" not in device
    assert device["translation_key"] == "robot"
    assert device["translation_placeholders"] == {"suffix": "ab12"}
    strings = json.loads((INTEGRATION / "strings.json").read_text())
    assert strings["device"]["robot"]["name"] == "Matic (Unofficial) {suffix}"
