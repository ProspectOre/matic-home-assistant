"""Cleaning defaults resolved by direct services and saved plans."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from homeassistant.core import ServiceCall
from homeassistant.exceptions import ServiceValidationError

from custom_components.matic_robot.area_binding import binding_for_area
from custom_components.matic_robot.area_binding_formats import AREA_SCHEMA_VERSION
from custom_components.matic_robot.client import CleaningMode, CoverageSetting
from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.robot_controls import RobotControls
from custom_components.matic_robot.service_plans import validated_area_command
from tests import test_services as service_tests


def test_direct_clean_omissions_resolve_to_the_configured_robot_defaults() -> None:
    controls = RobotControls(
        SimpleNamespace(),
        SimpleNamespace(
            runtime_data=SimpleNamespace(
                cleaning_mode=CleaningMode.MOP,
                coverage_setting=CoverageSetting.HEAVY_DUTY,
            )
        ),
        None,
    )

    assert controls.clean_options({}) == {
        "cleaning_mode": CleaningMode.MOP,
        "coverage_setting": CoverageSetting.HEAVY_DUTY,
        "ordered": False,
    }


@pytest.mark.parametrize(("cleaning_mode", "coverage_setting"), [(1, None), (None, 1)])
def test_custom_area_rejects_non_string_setting_overrides(
    cleaning_mode, coverage_setting
) -> None:
    floor_plan = service_tests._area_floor_plan()
    area = {
        "circles": [{"x": 1.0, "y": 2.0, "radius": 0.35}],
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
        "schema_version": AREA_SCHEMA_VERSION,
        "map_binding": binding_for_area(
            floor_plan, [{"x": 1.0, "y": 2.0, "radius": 0.35}]
        ),
    }

    with pytest.raises(ServiceValidationError) as err:
        validated_area_command(area, floor_plan, cleaning_mode, coverage_setting)

    assert err.value.translation_key == "invalid_area"


async def test_save_plan_seeds_rooms_from_robot_defaults(hass) -> None:
    manager = service_tests.memory_manager(hass)
    floor_plan = service_tests._area_floor_plan()
    room = floor_plan.rooms[0]
    entry = SimpleNamespace(
        entry_id="entry-defaults",
        runtime_data=SimpleNamespace(
            session=service_tests._session(floor_plan=floor_plan),
            slam_map=SimpleNamespace(
                floor_plan_is_current=MagicMock(return_value=True)
            ),
            cleaning_mode=CleaningMode.MOP,
            coverage_setting=CoverageSetting.HEAVY_DUTY,
        ),
    )
    services = await service_tests._registered_services(hass, manager)
    call = ServiceCall(
        hass,
        DOMAIN,
        "save_plan",
        service_tests.SAVE_PLAN_SCHEMA(
            {
                "entity_id": ["vacuum.test"],
                "name": "New plan",
                "rooms": [{"room": room.id}],
            }
        ),
    )

    with patch(
        "custom_components.matic_robot.service_context.saved_plan_context",
        return_value=("vacuum.test", entry, "serial", {room.id: room.name}),
    ):
        saved = await service_tests._registered_handler(services, "save_plan")(call)

    assert saved["plan"]["rooms"] == [
        {
            "room_id": room.id,
            "cleaning_mode": "mop",
            "coverage_setting": "heavy_duty",
            "smart_stop": False,
            "smart_stop_threshold": 50,
        }
    ]


async def test_clean_area_reports_unknown_stale_and_missing_map(hass) -> None:
    manager = service_tests.memory_manager(hass)
    floor_plan = service_tests._area_floor_plan()
    await manager.catalog.async_save_area(
        "serial",
        "broken",
        {
            "schema_version": service_tests.AREA_SCHEMA_VERSION,
            "name": "Broken",
            "circles": [{}],
            "cleaning_mode": "vacuum",
            "coverage_setting": "standard",
            "map_binding": service_tests._area_binding(floor_plan),
        },
    )
    await manager.catalog.async_save_area(
        "serial",
        "invalid_settings",
        {
            "schema_version": service_tests.AREA_SCHEMA_VERSION,
            "name": "Invalid settings",
            "circles": [{"x": 1.0, "y": 2.0, "radius": 0.35}],
            "cleaning_mode": 5,
            "coverage_setting": "standard",
            "map_binding": service_tests._area_binding(floor_plan),
        },
    )
    services = await service_tests._registered_services(hass, manager)
    session = service_tests._session(floor_plan=floor_plan, refresh=AsyncMock())
    entry = SimpleNamespace(
        runtime_data=SimpleNamespace(
            cleaning_plans=manager,
            client=service_tests.robot_client(
                async_start_custom_coverage=AsyncMock(),
                async_get_active_cleaning_session_state=AsyncMock(return_value=False),
            ),
            session=session,
        )
    )
    context = ("vacuum.test", entry, "serial", {"office": "Office"})

    async def invoke(area: str) -> None:
        call = service_tests.ServiceCall(
            hass,
            service_tests.DOMAIN,
            "clean_area",
            service_tests.CLEAN_AREA_SERVICE_SCHEMA(
                {"entity_id": ["vacuum.test"], "area": area}
            ),
        )
        await service_tests._registered_handler(services, "clean_area")(call)

    with patch(
        "custom_components.matic_robot.service_context.saved_plan_context",
        return_value=context,
    ):
        with pytest.raises(ServiceValidationError) as unknown:
            await invoke("Missing")
        assert unknown.value.translation_key == "unknown_area"
        # The binding check reads the circles, so broken ones fail it.
        with pytest.raises(ServiceValidationError) as invalid:
            await invoke("Broken")
        assert invalid.value.translation_key == "area_map_changed"
        with pytest.raises(ServiceValidationError) as invalid_settings:
            await invoke("Invalid settings")
        assert invalid_settings.value.translation_key == "invalid_area"
        session.floor.value = None
        with pytest.raises(ServiceValidationError) as no_map:
            await invoke("Broken")
        assert no_map.value.translation_key == "room_plan_unavailable"
