"""The default plan and area of 0.5 become buttons, and what is lost is named."""

from __future__ import annotations

from typing import Any

import pytest
from homeassistant.core import CoreState, HomeAssistant
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import issue_registry as ir
from homeassistant.setup import async_setup_component
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.default_plan_upgrade import (
    async_delete_defaults_issue,
    async_upgrade_default_entities,
    defaults_removed_issue_id,
)
from custom_components.matic_robot.plans import CleaningPlanManager

SERIAL = "synthetic-serial"
BY_INTEGRATION = er.RegistryEntryDisabler.INTEGRATION
BY_USER = er.RegistryEntryDisabler.USER


@pytest.fixture
def entry(hass: HomeAssistant) -> MockConfigEntry:
    entry = MockConfigEntry(
        domain=DOMAIN, title="Test robot", data={"serial_number": SERIAL}
    )
    entry.add_to_hass(hass)
    return entry


@pytest.fixture
async def plans(hass: HomeAssistant) -> CleaningPlanManager:
    """Two plans and two areas, with the second of each the default 0.5 stored."""
    plans = CleaningPlanManager(hass)
    await plans.async_load()
    for item_id in ("one", "two"):
        await plans.catalog.async_save_plan(
            SERIAL, item_id, {"name": f"Plan {item_id}", "rooms": []}
        )
        await plans.catalog.async_save_area(
            SERIAL, item_id, {"name": f"Area {item_id}"}
        )
    _select(plans, "two", "two")
    return plans


def _select(plans: CleaningPlanManager, plan_id: Any, area_id: Any) -> None:
    plans.repository.robot(SERIAL).update(selected_plan=plan_id, selected_area=area_id)


def _register(
    hass: HomeAssistant,
    entry: MockConfigEntry,
    domain: str,
    key: str,
    disabled_by: er.RegistryEntryDisabler | None = None,
) -> str:
    return (
        er.async_get(hass)
        .async_get_or_create(
            domain,
            DOMAIN,
            f"{SERIAL}_{key}",
            suggested_object_id=f"old_{key}",
            config_entry=entry,
            disabled_by=disabled_by,
        )
        .entity_id
    )


def _button(hass: HomeAssistant, key: str) -> er.RegistryEntry | None:
    registry = er.async_get(hass)
    entity_id = registry.async_get_entity_id("button", DOMAIN, f"{SERIAL}_{key}")
    return registry.async_get(entity_id) if entity_id else None


def _issue(hass: HomeAssistant, entry: MockConfigEntry) -> ir.IssueEntry | None:
    return ir.async_get(hass).async_get_issue(
        DOMAIN, defaults_removed_issue_id(entry.entry_id)
    )


@pytest.mark.parametrize("disabled_by", [None, BY_USER])
async def test_an_old_button_becomes_its_defaults_button(
    hass: HomeAssistant,
    entry: MockConfigEntry,
    plans: CleaningPlanManager,
    disabled_by: er.RegistryEntryDisabler | None,
) -> None:
    run = _register(hass, entry, "button", "run_selected_plan", disabled_by)
    clean = _register(hass, entry, "button", "clean_selected_area", disabled_by)

    await async_upgrade_default_entities(hass, entry, plans.catalog)

    for key, entity_id in (("run_plan_two", run), ("clean_area_two", clean)):
        button = _button(hass, key)
        assert button is not None
        assert button.entity_id == entity_id
        assert button.disabled_by is disabled_by
    assert _button(hass, "run_selected_plan") is None
    assert (
        not {"selected_plan", "selected_area"} & plans.repository.robot(SERIAL).keys()
    )
    # Everything that used the buttons still works, so nothing is reported.
    assert _issue(hass, entry) is None

    # The next start finds nothing to do.
    await async_upgrade_default_entities(hass, entry, plans.catalog)
    assert _button(hass, "run_plan_two") is not None


async def test_buttons_never_turned_on_make_way_for_enabled_ones(
    hass: HomeAssistant, entry: MockConfigEntry, plans: CleaningPlanManager
) -> None:
    for domain, key in (
        ("button", "run_selected_plan"),
        ("button", "clean_selected_area"),
        ("select", "saved_cleaning_plan"),
        ("select", "custom_cleaning_area"),
    ):
        _register(hass, entry, domain, key, BY_INTEGRATION)
    _register(hass, entry, "sensor", "next_cleaning_room")

    await async_upgrade_default_entities(hass, entry, plans.catalog)

    assert not er.async_entries_for_config_entry(er.async_get(hass), entry.entry_id)
    assert _issue(hass, entry) is None


@pytest.mark.parametrize("selected", [None, "deleted", ["damaged"]])
async def test_an_enabled_button_with_no_default_is_removed_and_named(
    hass: HomeAssistant,
    entry: MockConfigEntry,
    plans: CleaningPlanManager,
    selected: Any,
) -> None:
    _select(plans, selected, None)
    entity_id = _register(hass, entry, "button", "run_selected_plan")

    await async_upgrade_default_entities(hass, entry, plans.catalog)

    assert er.async_get(hass).async_get(entity_id) is None
    issue = _issue(hass, entry)
    assert issue is not None
    assert issue.translation_key == "default_plan_removed_unused"
    assert issue.translation_placeholders is not None
    assert issue.translation_placeholders["entities"] == f"- `{entity_id}`"


async def test_going_back_and_upgrading_again_keeps_the_plans_button(
    hass: HomeAssistant, entry: MockConfigEntry, plans: CleaningPlanManager
) -> None:
    """0.5 registers its button again beside the one 0.6 converted."""
    kept = _register(hass, entry, "button", "run_plan_two")
    again = _register(hass, entry, "button", "run_selected_plan", BY_INTEGRATION)

    await async_upgrade_default_entities(hass, entry, plans.catalog)

    button = _button(hass, "run_plan_two")
    assert button is not None and button.entity_id == kept
    assert er.async_get(hass).async_get(again) is None


async def test_the_repair_names_what_still_uses_the_removed_entities(
    hass: HomeAssistant, entry: MockConfigEntry, plans: CleaningPlanManager
) -> None:
    """The report waits for automations and scripts, which load after it."""
    selector = _register(hass, entry, "select", "saved_cleaning_plan")
    sensor = _register(hass, entry, "sensor", "next_cleaning_room")
    hass.set_state(CoreState.starting)
    await async_upgrade_default_entities(hass, entry, plans.catalog)
    assert _issue(hass, entry) is None

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "nightly",
                    "alias": "Nightly clean",
                    "triggers": {"trigger": "event", "event_type": "synthetic"},
                    "actions": {
                        "action": "select.select_option",
                        "target": {"entity_id": selector},
                        "data": {"option": "Plan one"},
                    },
                },
                {
                    "alias": "Announce",
                    "triggers": {"trigger": "state", "entity_id": sensor},
                    "actions": [],
                },
            ]
        },
    )
    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "choose": {
                    "alias": "Choose a plan",
                    "sequence": [
                        {
                            "action": "select.select_next",
                            "target": {"entity_id": selector},
                        }
                    ],
                }
            }
        },
    )
    hass.set_state(CoreState.running)
    await hass.async_start()
    await hass.async_block_till_done()

    issue = _issue(hass, entry)
    assert issue is not None and issue.is_persistent
    assert issue.translation_key == "default_plan_removed"
    assert issue.translation_placeholders is not None
    assert issue.translation_placeholders["name"] == "Test robot"
    assert issue.translation_placeholders["entities"].splitlines() == [
        f"- `{selector}`",
        f"- `{sensor}`",
    ]
    assert issue.translation_placeholders["callers"].splitlines() == [
        "- Announce (`automation.announce`)",
        "- [Nightly clean](/config/automation/edit/nightly)",
        "- [Choose a plan](/config/script/edit/choose)",
    ]

    async_delete_defaults_issue(hass, entry.entry_id)
    assert _issue(hass, entry) is None


async def test_a_robot_removed_before_start_is_not_reported(
    hass: HomeAssistant, entry: MockConfigEntry, plans: CleaningPlanManager
) -> None:
    _register(hass, entry, "select", "saved_cleaning_plan")
    hass.set_state(CoreState.starting)
    await async_upgrade_default_entities(hass, entry, plans.catalog)
    await hass.config_entries.async_remove(entry.entry_id)

    await hass.async_start()
    await hass.async_block_till_done()

    assert _issue(hass, entry) is None
