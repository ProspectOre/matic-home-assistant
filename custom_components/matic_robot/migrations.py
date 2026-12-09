"""Pre-1.0 migrations to the integration's canonical data model.

0.6 updates from 0.5.4. Older data steps through 0.5.4 first, which migrates
it on load; 0.6 refuses it with a Repair and writes none of it.

Two saved versions tell 0.6 what ran last. The config entry is 1.3 in every
0.5 release and 1.2 in 0.4. The plan file is 1.13 from 0.5.1 on, 1.12 in 0.5.0
and 1.5 in 0.4. So 0.6 refuses an entry below 1.3 here and a plan file below
1.13 in `async_setup`, before anything else loads. It cannot tell 0.5.1 to
0.5.3 from 0.5.4, nor 0.5.0 from 0.5.4 when no plan file was ever saved; it
reads those like 0.5.4's, since no other store changed version within 0.5.
"""

from __future__ import annotations

import logging

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import issue_registry as ir

from .const import CONF_SERIAL_NUMBER, DOMAIN

_LOGGER = logging.getLogger(__name__)

MINIMUM_UPGRADE_VERSION = "0.5.4"
# The config entry minor version every 0.5 release writes.
MINIMUM_ENTRY_MINOR_VERSION = 3
UPGRADE_ISSUE_ID = "upgrade_through_0_5_4"

# Entities removed as duplicates; each release's notes name the replacements.
# 0.6 provides none of them, so an entry found at any start is deleted: a 0.5
# release started after 0.6 registers them again.
REMOVED_IN_0_6 = (
    ("binary_sensor", "paused"),
    ("binary_sensor", "returning"),
    ("binary_sensor", "fully_charged"),
    ("sensor", "activity"),
    ("sensor", "rooms"),
    ("sensor", "update_state"),
    ("sensor", "update_channel"),
    ("sensor", "scheduled_cleanings"),
    ("sensor", "protocol_version"),
    ("sensor", "dock_detections"),
    ("sensor", "sink_summon_locations"),
    ("button", "intelligent_clean"),
    ("button", "clean_entire_plan"),
    ("button", "stop_intelligent_cleaning"),
)


async def async_migrate_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Accept the config entry 0.5.4 stored and refuse an older one."""
    if entry.version > 1:
        return False
    if entry.minor_version < MINIMUM_ENTRY_MINOR_VERSION:
        async_create_upgrade_issue(hass)
        return False
    # 0.5 saves minor version 3. No release saved 4.
    if entry.minor_version < 5:
        hass.config_entries.async_update_entry(entry, minor_version=5)
    return True


def async_create_upgrade_issue(hass: HomeAssistant) -> None:
    """Ask the user to install 0.5.4 first; no store has been written."""
    ir.async_create_issue(
        hass,
        DOMAIN,
        UPGRADE_ISSUE_ID,
        is_fixable=False,
        severity=ir.IssueSeverity.ERROR,
        translation_key=UPGRADE_ISSUE_ID,
        translation_placeholders={"version": MINIMUM_UPGRADE_VERSION},
    )


@callback
def async_remove_retired_entities(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Delete the registry entries of entities 0.6 no longer provides."""
    serial_number = entry.data[CONF_SERIAL_NUMBER]
    registry = er.async_get(hass)
    for domain, key in REMOVED_IN_0_6:
        if entity_id := registry.async_get_entity_id(
            domain, DOMAIN, f"{serial_number}_{key}"
        ):
            _LOGGER.info("Removing retired entity %s", entity_id)
            registry.async_remove(entity_id)
