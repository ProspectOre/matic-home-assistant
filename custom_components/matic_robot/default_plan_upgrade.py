"""Move the default plan and custom area of 0.5 to the buttons that replace them.

0.5 stored one default plan and one default custom area, with a button and a
selector for each. 0.6 has a button per plan and per area. Each old button the
user turned on or off becomes its default's button and keeps its entity ID.
"""

from __future__ import annotations

import hashlib

from homeassistant.components.automation import automations_with_entity
from homeassistant.components.script import scripts_with_entity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.start import async_at_started

from .const import (
    AREA_BUTTON_KEY,
    CONF_SERIAL_NUMBER,
    DOMAIN,
    PLAN_BUTTON_KEY,
)
from .plan_catalog import PlanCatalog
from .repair_placeholders import automation_links, repair_placeholders

DEFAULTS_REMOVED = "default_plan_removed"

# Entities 0.6 removed with the defaults. The first two were off in 0.5 until
# someone turned them on; the sensor was on, so it counts only where it is used.
_SELECTORS = ("saved_cleaning_plan", "custom_cleaning_area")
_NEXT_ROOM = "next_cleaning_room"


async def async_upgrade_default_entities(
    hass: HomeAssistant, entry: ConfigEntry, catalog: PlanCatalog
) -> None:
    """Convert the old buttons, delete the other old entities, and report both.

    A 0.5 release started after 0.6 stores defaults and registers its entities
    again, so this runs at every start and finds nothing on most.
    """
    serial_number = str(entry.data[CONF_SERIAL_NUMBER])
    plan_id, area_id = await catalog.async_take_selection(serial_number)
    registry = er.async_get(hass)
    removed = [
        entity_id
        for key, item_id, new_key in (
            ("run_selected_plan", plan_id, PLAN_BUTTON_KEY),
            ("clean_selected_area", area_id, AREA_BUTTON_KEY),
        )
        if (
            entity_id := _convert_button(
                registry,
                f"{serial_number}_{key}",
                f"{serial_number}_{new_key}_{item_id}" if item_id else None,
            )
        )
    ]
    removed += [
        entity_id
        for key in _SELECTORS
        if (entity_id := _remove(registry, "select", f"{serial_number}_{key}"))
    ]
    next_room = _remove(registry, "sensor", f"{serial_number}_{_NEXT_ROOM}")
    if not removed and next_room is None:
        return

    @callback
    def report(hass: HomeAssistant) -> None:
        if hass.config_entries.async_get_entry(entry.entry_id) is not None:
            _report_removed(hass, entry.entry_id, removed, next_room)

    # Automations and scripts may load after this entry does. Setup may also
    # fail while the robot is offline, and its retry finds nothing to report,
    # so this doesn't end with the entry's setup.
    async_at_started(hass, report)


def _convert_button(
    registry: er.EntityRegistry, unique_id: str, new_unique_id: str | None
) -> str | None:
    """Give an old button its item's identity, or remove it.

    Return the entity ID of an enabled button that was removed. A button that
    was never turned on is removed too, so the new one starts enabled.
    """
    entity_id = registry.async_get_entity_id("button", DOMAIN, unique_id)
    if entity_id is None:
        return None
    entry = registry.entities[entity_id]
    if (
        new_unique_id is None
        or entry.disabled_by is er.RegistryEntryDisabler.INTEGRATION
        or registry.async_get_entity_id("button", DOMAIN, new_unique_id)
    ):
        return _remove(registry, "button", unique_id)
    registry.async_update_entity(entity_id, new_unique_id=new_unique_id)
    return None


def _remove(registry: er.EntityRegistry, domain: str, unique_id: str) -> str | None:
    """Remove an old entity; return its ID when it was enabled."""
    entity_id = registry.async_get_entity_id(domain, DOMAIN, unique_id)
    if entity_id is None:
        return None
    enabled = registry.entities[entity_id].disabled_by is None
    registry.async_remove(entity_id)
    return entity_id if enabled else None


@callback
def _report_removed(
    hass: HomeAssistant, entry_id: str, removed: list[str], next_room: str | None
) -> None:
    """Name what still uses the removed entities."""
    used_by = {
        entity_id: [
            *automations_with_entity(hass, entity_id),
            *scripts_with_entity(hass, entity_id),
        ]
        for entity_id in (*removed, *([next_room] if next_room else ()))
    }
    reported = [
        entity_id for entity_id in used_by if entity_id in removed or used_by[entity_id]
    ]
    if not reported:
        return
    callers = sorted({user for users in used_by.values() for user in users})
    ir.async_create_issue(
        hass,
        DOMAIN,
        defaults_removed_issue_id(entry_id),
        is_fixable=True,
        # The old entities are gone at the next start, so nothing could raise
        # it again before someone has read it.
        is_persistent=True,
        severity=ir.IssueSeverity.WARNING,
        translation_key=(
            DEFAULTS_REMOVED if callers else "default_plan_removed_unused"
        ),
        translation_placeholders={
            **repair_placeholders(hass, entry_id),
            "entities": "\n".join(f"- `{entity_id}`" for entity_id in reported),
            "callers": automation_links(hass, callers),
        },
    )


@callback
def async_delete_defaults_issue(hass: HomeAssistant, entry_id: str) -> None:
    """Delete the Repair when its config entry is removed."""
    ir.async_delete_issue(hass, DOMAIN, defaults_removed_issue_id(entry_id))


def defaults_removed_issue_id(entry_id: str) -> str:
    """Return a stable Repair key without exposing the config-entry ID."""
    digest = hashlib.sha256(entry_id.encode()).hexdigest()[:12]
    return f"{DEFAULTS_REMOVED}_{digest}"
