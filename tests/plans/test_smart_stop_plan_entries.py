"""Per-entry Smart Stop preferences stay within their saved plan."""

from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import patch

import probatio
import pytest
from homeassistant.core import ServiceCall
from homeassistant.exceptions import ServiceValidationError

from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.plan_model import plan_entries
from custom_components.matic_robot.plan_views import _preview_steps
from custom_components.matic_robot.plans import CleaningPlanManager
from custom_components.matic_robot.service_editing import _async_save_plan
from custom_components.matic_robot.service_plans import normalize_saved_room
from custom_components.matic_robot.service_schemas import SAVE_PLAN_SCHEMA
from tests.plans.fakes import memory_manager


def _room(*, smart_stop=None, threshold=None):
    room = {
        "room_id": "room-kitchen",
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
    }
    if smart_stop is not None:
        room["smart_stop"] = smart_stop
    if threshold is not None:
        room["smart_stop_threshold"] = threshold
    return room


def _area(*, smart_stop=None):
    area = {
        "kind": "area",
        "area_id": "area-office",
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
    }
    if smart_stop is not None:
        area["smart_stop"] = smart_stop
    return area


def test_save_plan_schema_validates_per_entry_smart_stop_fields():
    base = {
        "entity_id": ["vacuum.test"],
        "name": "Home",
        "rooms": [{"room": "Kitchen"}],
    }
    parsed = SAVE_PLAN_SCHEMA(
        {
            **base,
            "rooms": [
                {"room": "Kitchen", "smart_stop": True, "smart_stop_threshold": 0},
                {"area": "Office", "smart_stop": False},
            ],
            "finish_current_room": True,
            "finish_current_room_threshold": 70,
        }
    )
    assert parsed["rooms"][0]["smart_stop_threshold"] == 0
    assert parsed["rooms"][1]["smart_stop"] is False

    for invalid in (True, -1, 101):
        with pytest.raises(probatio.Invalid):
            SAVE_PLAN_SCHEMA(
                {
                    **base,
                    "rooms": [{"room": "Kitchen", "smart_stop_threshold": invalid}],
                }
            )
    with pytest.raises(probatio.Invalid):
        SAVE_PLAN_SCHEMA(
            {**base, "rooms": [{"area": "Office", "smart_stop_threshold": 70}]}
        )


def test_plan_entries_rejects_invalid_area_smart_stop_type():
    with pytest.raises(ValueError, match="plan entries are invalid"):
        plan_entries(
            {
                "rooms": [],
                "entries": [{**_area(), "smart_stop": "enabled"}],
            },
            include_smart_stop=True,
        )


async def test_save_plan_action_keeps_per_entry_values_over_legacy_fallback(hass):
    manager = memory_manager(hass)
    entry = SimpleNamespace()
    context = (
        "vacuum.test",
        entry,
        "serial",
        {"room-kitchen": "Kitchen", "room-study": "Study"},
    )
    call = ServiceCall(
        hass,
        DOMAIN,
        "save_plan",
        SAVE_PLAN_SCHEMA(
            {
                "entity_id": ["vacuum.test"],
                "name": "Away",
                "rooms": [
                    {"room": "Kitchen"},
                    {
                        "room": "Study",
                        "smart_stop": False,
                        "smart_stop_threshold": 20,
                    },
                ],
                "finish_current_room": True,
                "finish_current_room_threshold": 70,
            }
        ),
    )

    with patch(
        "custom_components.matic_robot.service_context.saved_plan_context",
        return_value=context,
    ):
        result = await _async_save_plan(hass, manager, call, ["vacuum.test"])

    assert result["plan"]["rooms"][0]["smart_stop"] is True
    assert result["plan"]["rooms"][0]["smart_stop_threshold"] == 70
    assert result["plan"]["rooms"][1]["smart_stop"] is False
    assert result["plan"]["rooms"][1]["smart_stop_threshold"] == 20
    assert "finish_current_room" not in result["plan"]


def test_next_run_preview_projects_each_entries_smart_stop_settings():
    steps = _preview_steps(
        [
            {
                "kind": "room",
                "room_id": "room-kitchen",
                "name": "Kitchen",
                "cleaning_mode": "vacuum",
                "coverage_setting": "standard",
                "cadence": {},
            },
            {
                "kind": "area",
                "area_id": "area-office",
                "name": "Office",
                "cleaning_mode": "vacuum",
                "coverage_setting": "standard",
            },
        ],
        {
            "rooms": [_room(smart_stop=True, threshold=80)],
            "entries": [_area(smart_stop=True)],
        },
    )

    assert steps[0]["smart_stop"] is True
    assert steps[0]["smart_stop_threshold"] == 80
    assert steps[1]["smart_stop"] is True


@pytest.mark.parametrize("threshold", [True, -1, 101, 50.5])
def test_next_run_preview_uses_safe_threshold_for_malformed_storage(threshold):
    steps = _preview_steps(
        [
            {
                "kind": "room",
                "room_id": "room-kitchen",
                "name": "Kitchen",
                "cleaning_mode": "vacuum",
                "coverage_setting": "standard",
            }
        ],
        {"rooms": [_room(smart_stop=True, threshold=threshold)]},
    )

    assert steps[0]["smart_stop"] is True
    assert steps[0]["smart_stop_threshold"] == 50


async def test_entry_settings_are_plan_local_and_survive_partial_replacement(hass):
    manager = memory_manager(hass)
    manager.repository.robot("serial")["areas"]["area-office"] = {"name": "Office"}

    await manager.catalog.async_save_plan(
        "serial",
        "morning",
        {
            "name": "Morning",
            "rooms": [_room(smart_stop=True, threshold=80)],
            "entries": [
                {"kind": "room", "room_id": "room-kitchen"},
                _area(smart_stop=True),
            ],
        },
    )
    await manager.catalog.async_save_plan(
        "serial",
        "evening",
        {
            "name": "Evening",
            "rooms": [_room()],
            "entries": [{"kind": "room", "room_id": "room-kitchen"}, _area()],
        },
        select=False,
    )

    before_edit = deepcopy(manager.catalog.plan("serial", "morning"))
    await manager.catalog.async_save_plan(
        "serial",
        "morning",
        {
            **before_edit,
            "name": "Morning renamed",
            "rooms": [
                {
                    "room_id": "room-kitchen",
                    "cleaning_mode": "mop",
                    "coverage_setting": "standard",
                }
            ],
            "entries": [
                {"kind": "room", "room_id": "room-kitchen"},
                {
                    "kind": "area",
                    "area_id": "area-office",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                },
            ],
        },
    )

    morning = manager.catalog.plan("serial", "morning")
    evening = manager.catalog.plan("serial", "evening")
    assert morning["rooms"][0]["smart_stop"] is True
    assert morning["rooms"][0]["smart_stop_threshold"] == 80
    assert plan_entries(morning, include_smart_stop=True)[1]["smart_stop"] is True
    assert evening["rooms"][0]["smart_stop"] is False
    assert evening["rooms"][0]["smart_stop_threshold"] == 50
    assert plan_entries(evening, include_smart_stop=True)[1]["smart_stop"] is False


async def test_smart_stop_settings_round_trip_through_plan_storage(hass):
    manager = CleaningPlanManager(hass)
    await manager.async_load()
    manager.repository.robot("serial")["areas"]["area-office"] = {"name": "Office"}

    await manager.catalog.async_save_plan(
        "serial",
        "morning",
        {
            "name": "Morning",
            "rooms": [_room(smart_stop=True, threshold=80)],
            "entries": [
                {"kind": "room", "room_id": "room-kitchen"},
                _area(smart_stop=True),
            ],
        },
    )

    reloaded = CleaningPlanManager(hass)
    await reloaded.async_load()
    saved = reloaded.catalog.plan("serial", "morning")
    assert (
        saved["rooms"][0]["smart_stop"],
        saved["rooms"][0]["smart_stop_threshold"],
    ) == (
        True,
        80,
    )
    assert plan_entries(saved, include_smart_stop=True)[1]["smart_stop"] is True


async def test_legacy_plan_save_fields_fill_only_unspecified_entry_fields(hass):
    manager = memory_manager(hass)
    manager.repository.robot("serial")["areas"]["area-office"] = {"name": "Office"}

    await manager.catalog.async_save_plan(
        "serial",
        "legacy",
        {
            "name": "Legacy",
            "finish_current_room": True,
            "finish_current_room_threshold": 65,
            "rooms": [
                _room(),
                {
                    **_room(),
                    "room_id": "room-study",
                    "smart_stop": False,
                },
            ],
            "entries": [
                {"kind": "room", "room_id": "room-kitchen"},
                {"kind": "room", "room_id": "room-study"},
                _area(),
            ],
        },
    )

    saved = manager.catalog.plan("serial", "legacy")
    assert saved["rooms"][0]["smart_stop"] is True
    assert saved["rooms"][0]["smart_stop_threshold"] == 65
    assert saved["rooms"][1]["smart_stop"] is False
    assert saved["rooms"][1]["smart_stop_threshold"] == 65
    assert plan_entries(saved, include_smart_stop=True)[2]["smart_stop"] is True
    assert "finish_current_room" not in saved
    assert "finish_current_room_threshold" not in saved


async def test_legacy_plan_defaults_and_partial_legacy_pair(hass):
    manager = memory_manager(hass)
    await manager.catalog.async_save_plan(
        "serial", "legacy-off", {"name": "Off", "rooms": [_room()]}
    )
    await manager.catalog.async_save_plan(
        "serial",
        "legacy-threshold",
        {
            "name": "Threshold only",
            "finish_current_room_threshold": 0,
            "rooms": [_room()],
        },
        select=False,
    )

    default = manager.catalog.plan("serial", "legacy-off")["rooms"][0]
    threshold = manager.catalog.plan("serial", "legacy-threshold")["rooms"][0]
    assert (default["smart_stop"], default["smart_stop_threshold"]) == (False, 50)
    assert (threshold["smart_stop"], threshold["smart_stop_threshold"]) == (False, 0)


def test_off_map_room_smart_stop_settings_are_preserved_and_immutable() -> None:
    stored = {
        "room_id": "room-off-map",
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
        "smart_stop": True,
        "smart_stop_threshold": 70,
    }
    preserved = normalize_saved_room(
        {
            "room": "room-off-map",
            "cleaning_mode": "vacuum",
            "coverage_setting": "standard",
        },
        {},
        kept={"room-off-map": stored},
    )
    assert preserved["smart_stop"] is True
    assert preserved["smart_stop_threshold"] == 70

    with pytest.raises(ServiceValidationError) as raised:
        normalize_saved_room(
            {
                "room": "room-off-map",
                "cleaning_mode": "vacuum",
                "coverage_setting": "standard",
                "smart_stop": False,
            },
            {},
            kept={"room-off-map": stored},
        )
    assert raised.value.translation_key == "plan_room_off_map_settings"
