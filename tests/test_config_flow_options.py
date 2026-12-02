from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import probatio
import pytest
from homeassistant import config_entries
from homeassistant.data_entry_flow import FlowResultType
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.matic_robot.client.models import FloorPlan, Room
from custom_components.matic_robot.config_flow import (
    MaticRobotOptionsFlow,
)
from custom_components.matic_robot.const import (
    DOMAIN,
)
from custom_components.matic_robot.plan_repository import MetadataAdmissionClosedError
from custom_components.matic_robot.plans import CleaningPlanManager

pytestmark = pytest.mark.usefixtures("local_bluetooth_adapter")


async def _options_entry(hass, *, options: dict[str, object] | None = None):
    manager = CleaningPlanManager(hass)
    manager.repository.store = SimpleNamespace(
        async_load=AsyncMock(return_value=None), async_save=AsyncMock()
    )
    floor_plan = FloorPlan(
        mission_id=1,
        partition_protocol_id="partition",
        partition_id_wire=b"partition",
        rooms=(
            Room("room-1", "Kitchen", "one", b"one", ((0, 0), (1, 0), (1, 1))),
            Room("room-2", "Study", "two", b"two", ((1, 0), (2, 0), (2, 1))),
        ),
    )
    await manager.catalog.async_save_plan(
        "synthetic-serial",
        "whole_home",
        {
            "name": "Whole home",
            "enabled": True,
            "run_behavior": "intelligent",
            "rooms": [
                {
                    "room_id": "room-1",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                },
                {
                    "room_id": "room-2",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                },
            ],
            "return_to_base": True,
        },
    )
    entry = MockConfigEntry(
        domain=DOMAIN, data={}, options={} if options is None else options
    )
    entry.runtime_data = SimpleNamespace(
        session=SimpleNamespace(
            info=SimpleNamespace(serial_number="synthetic-serial"),
            floor=SimpleNamespace(value=floor_plan),
        ),
        cleaning_plans=manager,
    )
    entry.add_to_hass(hass)
    entry.mock_state(hass, config_entries.ConfigEntryState.LOADED)
    return entry, manager


async def test_options_flow_aborts_when_entry_is_not_loaded(hass) -> None:
    entry, _manager = await _options_entry(hass)
    entry.mock_state(hass, config_entries.ConfigEntryState.NOT_LOADED)

    result = await hass.config_entries.options.async_init(entry.entry_id)

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "entry_not_loaded"


@pytest.mark.parametrize(
    ("step", "payload"),
    [
        ("init", None),
        ("finish", None),
        ("native_cleanings", None),
        ("default_plan", {"plan": "whole_home"}),
        ("reset", None),
        ("reset_history", {"plan": "whole_home"}),
        ("confirm_reset_history", {}),
        ("confirm_reset_all_history", {}),
    ],
)
async def test_options_flow_guards_each_action_when_entry_unloads(
    hass, monkeypatch, step, payload
) -> None:
    entry, manager = await _options_entry(hass, options={"keep": "value"})
    entry.mock_state(hass, config_entries.ConfigEntryState.NOT_LOADED)
    flow = _direct_options_flow(hass, entry)
    flow._reset_plan_id = "whole_home"
    select_plan = AsyncMock()
    reset_history = AsyncMock()
    monkeypatch.setattr(manager.catalog, "async_select_plan", select_plan)
    monkeypatch.setattr(manager.ledger, "async_reset_history", reset_history)

    result = await getattr(flow, f"async_step_{step}")(payload)

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "entry_not_loaded"
    select_plan.assert_not_awaited()
    reset_history.assert_not_awaited()
    assert dict(entry.options) == {"keep": "value"}


async def test_options_flow_keeps_only_native_settings_and_maintenance(hass) -> None:
    entry, _manager = await _options_entry(hass)

    result = await hass.config_entries.options.async_init(entry.entry_id)

    assert result["type"] is FlowResultType.MENU
    assert result["step_id"] == "init"
    assert result["menu_options"] == [
        "native_cleanings",
        "photo_settings",
        "default_plan",
        "reset",
        "finish",
    ]
    assert result["description_placeholders"] == {"plan_count": "1"}


async def test_options_flow_finish_preserves_existing_preferences(hass) -> None:
    entry, _manager = await _options_entry(
        hass, options={"existing_option": "preserved"}
    )

    result = await _start_options_step(hass, entry, "finish")

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"] == {"existing_option": "preserved"}


async def test_photo_settings_require_review_of_stale_blocked_rooms(
    hass,
) -> None:
    entry, _manager = await _options_entry(
        hass, options={"photo_no_photo_rooms": ["removed-room"]}
    )
    flow = _direct_options_flow(hass, entry)

    form = await flow.async_step_photo_settings()
    assert "removed-room" in _form_defaults(form)["photo_no_photo_rooms"]

    saved = await flow.async_step_photo_settings(
        {
            "photo_allow_unattended": True,
            "photo_no_photo_rooms": ["removed-room"],
            "photo_cooldown_minutes": 15,
        }
    )
    assert saved["type"] is FlowResultType.ABORT
    assert saved["reason"] == "photo_tour_rooms_unavailable"


async def test_finishing_keeps_saved_options_the_flow_does_not_edit(hass) -> None:
    """An option an older release saved stays for a downgrade to read."""
    options = {"live_workspace_transport": True, "keep": "value"}
    entry, _manager = await _options_entry(hass, options=dict(options))

    result = await hass.config_entries.options.async_init(entry.entry_id)

    assert result["menu_options"] == [
        "native_cleanings",
        "photo_settings",
        "default_plan",
        "reset",
        "finish",
    ]
    finished = await hass.config_entries.options.async_configure(
        result["flow_id"], {"next_step_id": "finish"}
    )
    assert finished["data"] == options


def _direct_options_flow(hass, entry) -> MaticRobotOptionsFlow:
    flow = MaticRobotOptionsFlow()
    flow.hass = hass
    flow.handler = entry.entry_id
    return flow


def _form_defaults(result) -> dict[str, object]:
    """Return concrete defaults from one options-flow form schema."""
    return {
        str(marker.schema): marker.default()
        for marker in result["data_schema"].schema
        if marker.default is not probatio.UNDEFINED
    }


async def _start_options_step(hass, entry, step: str):
    result = await hass.config_entries.options.async_init(entry.entry_id)
    assert result["type"] is FlowResultType.MENU
    if step in {"reset_history", "confirm_reset_all_history"}:
        result = await hass.config_entries.options.async_configure(
            result["flow_id"], {"next_step_id": "reset"}
        )
    return await hass.config_entries.options.async_configure(
        result["flow_id"], {"next_step_id": step}
    )


async def _add_second_plan(manager: CleaningPlanManager) -> None:
    await manager.catalog.async_save_plan(
        "synthetic-serial",
        "second_plan",
        {
            "name": "Second plan",
            "enabled": True,
            "run_behavior": "ordered",
            "rooms": [
                {
                    "room_id": "room-1",
                    "cleaning_mode": "vacuum",
                    "coverage_setting": "standard",
                }
            ],
            "return_to_base": True,
        },
    )


async def test_options_flow_sets_existing_plan_as_default(hass) -> None:
    entry, manager = await _options_entry(hass, options={"keep": "value"})
    await _add_second_plan(manager)

    form = await _start_options_step(hass, entry, "default_plan")
    assert form["step_id"] == "default_plan"
    result = await hass.config_entries.options.async_configure(
        form["flow_id"], {"plan": "second_plan"}
    )

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "default_plan_set"
    assert result["description_placeholders"] == {"plan_name": "Second plan"}
    assert dict(entry.options) == {"keep": "value"}
    assert (
        manager.history.snapshot("synthetic-serial")["selected_plan"] == "second_plan"
    )


async def test_options_flow_rejects_default_plan_removed_during_selection(hass) -> None:
    entry, manager = await _options_entry(hass)
    await _add_second_plan(manager)
    flow = _direct_options_flow(hass, entry)
    manager.repository.robot("synthetic-serial")["plans"].pop("whole_home")

    result = await flow.async_step_default_plan({"plan": "whole_home"})

    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {"base": "plan_unavailable"}


@pytest.mark.parametrize("step", ["default_plan", "reset_history"])
async def test_options_flow_recovers_from_stale_plan_input(hass, step) -> None:
    entry, _manager = await _options_entry(hass)
    flow = _direct_options_flow(hass, entry)

    result = await getattr(flow, f"async_step_{step}")({"plan": "removed-plan"})

    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == step
    assert result["errors"] == {"base": "plan_unavailable"}
    assert _form_defaults(result)["plan"] == "whole_home"


@pytest.mark.parametrize(
    "step", ["default_plan", "reset", "reset_history", "confirm_reset_all_history"]
)
async def test_options_flow_returns_to_settings_when_no_plans_exist(hass, step) -> None:
    entry, manager = await _options_entry(hass, options={"keep": "value"})
    manager.repository.robot("synthetic-serial")["plans"].clear()
    flow = _direct_options_flow(hass, entry)

    result = await getattr(flow, f"async_step_{step}")()

    assert result["type"] is FlowResultType.MENU
    assert result["step_id"] == "init"
    assert result["menu_options"] == [
        "native_cleanings",
        "photo_settings",
        "finish",
    ]
    assert result["description_placeholders"]["plan_count"] == "0"
    assert dict(entry.options) == {"keep": "value"}


async def test_options_flow_refreshes_default_choices_after_manager_keyerror(
    hass, monkeypatch
) -> None:
    entry, manager = await _options_entry(hass)
    await _add_second_plan(manager)
    flow = _direct_options_flow(hass, entry)

    async def deleted_during_admission(_serial_number, plan_id):
        manager.repository.robot("synthetic-serial")["plans"].pop(plan_id)
        raise KeyError(plan_id)

    monkeypatch.setattr(manager.catalog, "async_select_plan", deleted_during_admission)
    result = await flow.async_step_default_plan({"plan": "whole_home"})

    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "default_plan"
    assert result["errors"] == {"base": "plan_unavailable"}
    assert _form_defaults(result)["plan"] == "second_plan"


async def _seed_two_plan_history(manager: CleaningPlanManager) -> None:
    await _add_second_plan(manager)
    manager.repository.robot("synthetic-serial")["rotations"] = {
        "whole_home": {"rooms": {"room-1": {}}},
        "second_plan": {"rooms": {"room-1": {}}},
    }


async def test_options_flow_resets_one_named_plan_after_confirmation(hass) -> None:
    entry, manager = await _options_entry(hass, options={"keep": "value"})
    await _seed_two_plan_history(manager)

    choose = await _start_options_step(hass, entry, "reset_history")
    confirmation = await hass.config_entries.options.async_configure(
        choose["flow_id"], {"plan": "whole_home"}
    )
    assert confirmation["step_id"] == "confirm_reset_history"
    assert confirmation["description_placeholders"] == {"plan_name": "Whole home"}
    assert confirmation["data_schema"] is None

    result = await hass.config_entries.options.async_configure(
        confirmation["flow_id"], {}
    )
    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "history_reset"
    assert result["description_placeholders"] == {"plan_name": "Whole home"}
    assert set(manager.history.snapshot("synthetic-serial")["plan_history"]) == {
        "second_plan"
    }
    assert dict(entry.options) == {"keep": "value"}


async def test_options_flow_resets_all_plans_after_confirmation(hass) -> None:
    entry, manager = await _options_entry(hass, options={"keep": "value"})
    await _seed_two_plan_history(manager)

    confirmation = await _start_options_step(hass, entry, "confirm_reset_all_history")
    assert confirmation["type"] is FlowResultType.FORM
    assert confirmation["step_id"] == "confirm_reset_all_history"
    assert confirmation["data_schema"] is None

    result = await hass.config_entries.options.async_configure(
        confirmation["flow_id"], {}
    )
    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "all_history_reset"
    assert result["description_placeholders"] is None
    assert manager.history.snapshot("synthetic-serial")["plan_history"] == {}
    assert dict(entry.options) == {"keep": "value"}


async def test_options_flow_refreshes_reset_choices_after_manager_keyerror(
    hass, monkeypatch
) -> None:
    entry, manager = await _options_entry(hass)
    await _add_second_plan(manager)
    flow = _direct_options_flow(hass, entry)
    flow._reset_plan_id = "whole_home"

    async def deleted_during_reset(_serial_number, plan_id):
        assert plan_id == "whole_home"
        manager.repository.robot("synthetic-serial")["plans"].pop(plan_id)
        raise KeyError(plan_id)

    monkeypatch.setattr(manager.ledger, "async_reset_history", deleted_during_reset)
    result = await flow.async_step_confirm_reset_history({})

    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "reset_history"
    assert result["errors"] == {"base": "plan_unavailable"}
    assert _form_defaults(result)["plan"] == "second_plan"
    assert flow._reset_plan_id is None


@pytest.mark.parametrize("step", ["default_plan", "confirm_reset_history"])
async def test_options_flow_returns_to_settings_if_raced_plan_was_last(
    hass, monkeypatch, step
) -> None:
    entry, manager = await _options_entry(hass, options={"keep": "value"})
    flow = _direct_options_flow(hass, entry)
    if step == "confirm_reset_history":
        flow._reset_plan_id = "whole_home"

    async def deleted_during_commit(_serial_number, plan_id):
        manager.repository.robot("synthetic-serial")["plans"].pop(plan_id)
        raise KeyError(plan_id)

    method = "async_select_plan" if step == "default_plan" else "async_reset_history"
    monkeypatch.setattr(
        manager.catalog if step == "default_plan" else manager.ledger,
        method,
        deleted_during_commit,
    )
    payload = {"plan": "whole_home"} if step == "default_plan" else {}
    result = await getattr(flow, f"async_step_{step}")(payload)

    assert result["type"] is FlowResultType.MENU
    assert result["step_id"] == "init"
    assert result["menu_options"] == [
        "native_cleanings",
        "photo_settings",
        "finish",
    ]
    assert result["description_placeholders"]["plan_count"] == "0"
    assert flow._reset_plan_id is None
    assert dict(entry.options) == {"keep": "value"}


async def test_options_flow_returns_to_settings_when_reset_plan_disappears(
    hass,
) -> None:
    entry, manager = await _options_entry(hass)
    flow = _direct_options_flow(hass, entry)
    flow._reset_plan_id = "whole_home"
    manager.repository.robot("synthetic-serial")["plans"].clear()

    result = await flow.async_step_confirm_reset_history()

    assert result["type"] is FlowResultType.MENU
    assert result["step_id"] == "init"
    assert result["menu_options"] == [
        "native_cleanings",
        "photo_settings",
        "finish",
    ]
    assert flow._reset_plan_id is None


async def test_options_flow_handles_manager_unloading_during_default_change(
    hass, monkeypatch
) -> None:
    entry, manager = await _options_entry(hass)
    flow = _direct_options_flow(hass, entry)

    async def closing(*args):
        raise MetadataAdmissionClosedError("unloading")

    monkeypatch.setattr(manager.catalog, "async_select_plan", closing)
    result = await flow.async_step_default_plan({"plan": "whole_home"})

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "entry_not_loaded"


async def test_options_flow_handles_manager_unloading_during_history_reset(
    hass, monkeypatch
) -> None:
    entry, manager = await _options_entry(hass)
    flow = _direct_options_flow(hass, entry)
    flow._reset_plan_id = "whole_home"

    async def closing(*args):
        raise MetadataAdmissionClosedError("unloading")

    monkeypatch.setattr(manager.ledger, "async_reset_history", closing)
    result = await flow.async_step_confirm_reset_history({})

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "entry_not_loaded"


@pytest.mark.parametrize("step", ["default_plan", "confirm_reset_history"])
async def test_options_flow_aborts_if_entry_unloads_after_manager_write(
    hass, monkeypatch, step
) -> None:
    entry, manager = await _options_entry(hass)
    flow = _direct_options_flow(hass, entry)

    async def unload_after_write(*args):
        entry.mock_state(hass, config_entries.ConfigEntryState.NOT_LOADED)

    method = "async_select_plan" if step == "default_plan" else "async_reset_history"
    monkeypatch.setattr(
        manager.catalog if step == "default_plan" else manager.ledger,
        method,
        unload_after_write,
    )
    if step == "confirm_reset_history":
        flow._reset_plan_id = "whole_home"
    payload = {"plan": "whole_home"} if step == "default_plan" else {}

    result = await getattr(flow, f"async_step_{step}")(payload)

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "entry_not_loaded"


@pytest.mark.parametrize("step", ["default_plan", "confirm_reset_history"])
async def test_options_flow_aborts_on_raced_plan_removal_during_unload(
    hass, monkeypatch, step
) -> None:
    entry, manager = await _options_entry(hass)
    flow = _direct_options_flow(hass, entry)

    async def remove_while_unloading(*args):
        entry.mock_state(hass, config_entries.ConfigEntryState.NOT_LOADED)
        raise KeyError("whole_home")

    method = "async_select_plan" if step == "default_plan" else "async_reset_history"
    monkeypatch.setattr(
        manager.catalog if step == "default_plan" else manager.ledger,
        method,
        remove_while_unloading,
    )
    if step == "confirm_reset_history":
        flow._reset_plan_id = "whole_home"
    payload = {"plan": "whole_home"} if step == "default_plan" else {}

    result = await getattr(flow, f"async_step_{step}")(payload)

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "entry_not_loaded"


@pytest.mark.parametrize("step", ["default_plan", "confirm_reset_history"])
async def test_options_flow_propagates_manager_persistence_failures(
    hass, monkeypatch, step
) -> None:
    entry, manager = await _options_entry(hass)
    flow = _direct_options_flow(hass, entry)

    async def fail_to_persist(*args):
        raise OSError("store failed")

    method = "async_select_plan" if step == "default_plan" else "async_reset_history"
    monkeypatch.setattr(
        manager.catalog if step == "default_plan" else manager.ledger,
        method,
        fail_to_persist,
    )
    if step == "confirm_reset_history":
        flow._reset_plan_id = "whole_home"
    payload = {"plan": "whole_home"} if step == "default_plan" else {}

    with pytest.raises(OSError, match="store failed"):
        await getattr(flow, f"async_step_{step}")(payload)


@pytest.mark.parametrize("unload_after_write", [False, True])
async def test_options_flow_all_history_reset_aborts_when_entry_unloads(
    hass, monkeypatch, unload_after_write
) -> None:
    entry, manager = await _options_entry(hass)
    flow = _direct_options_flow(hass, entry)

    async def reset(serial_number):
        assert serial_number == "synthetic-serial"
        if not unload_after_write:
            raise MetadataAdmissionClosedError("unloading")
        entry.mock_state(hass, config_entries.ConfigEntryState.NOT_LOADED)

    monkeypatch.setattr(manager.ledger, "async_reset_history", reset)
    result = await flow.async_step_confirm_reset_all_history({})

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "entry_not_loaded"


async def test_photo_settings_abort_when_entry_is_not_loaded(hass) -> None:
    entry, _manager = await _options_entry(hass)
    entry.mock_state(hass, config_entries.ConfigEntryState.NOT_LOADED)
    flow = _direct_options_flow(hass, entry)

    result = await flow.async_step_photo_settings()

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "entry_not_loaded"


async def test_photo_settings_abort_if_entry_unloads_before_save(
    hass, monkeypatch
) -> None:
    entry, _manager = await _options_entry(hass)
    flow = _direct_options_flow(hass, entry)
    monkeypatch.setattr(flow, "_is_loaded", MagicMock(side_effect=[True, False]))

    result = await flow.async_step_photo_settings(
        {
            "photo_allow_unattended": True,
            "photo_no_photo_rooms": [],
            "photo_cooldown_minutes": 15,
        }
    )

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "entry_not_loaded"


async def test_app_cleaning_option_defaults_on_and_preserves_other_settings(hass):
    entry, _manager = await _options_entry(hass, options={"keep": "value"})
    flow = _direct_options_flow(hass, entry)
    form = await flow.async_step_native_cleanings()
    assert form["data_schema"]({}) == {"include_native_cleanings": True}
    saved = await flow.async_step_native_cleanings({"include_native_cleanings": False})
    assert saved["data"] == {"keep": "value", "include_native_cleanings": False}
