"""Raise a Repair when an automation runs a plan without naming one of several."""

from __future__ import annotations

import hashlib

from homeassistant.components.automation.const import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.components.script.const import DOMAIN as SCRIPT_DOMAIN
from homeassistant.core import Context, HomeAssistant, ServiceCall, callback
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import issue_registry as ir

from .const import DOMAIN
from .repair_placeholders import automation_links, repair_placeholders

PLAN_NOT_NAMED = "plan_not_named"


@callback
def async_report_unnamed_plan(
    hass: HomeAssistant,
    call: ServiceCall,
    vacuum_entity_id: str,
    err: ServiceValidationError,
) -> None:
    """Raise the Repair unless a person made the call and sees the error.

    A later call that names its plan does not show that this one was fixed, so
    the Repair stays until someone confirms it or Home Assistant restarts.
    """
    callers = _callers(hass, call.context)
    vacuum = er.async_get(hass).async_get(vacuum_entity_id)
    if (call.context.user_id and not callers) or vacuum is None:
        return
    entry_id = str(vacuum.config_entry_id)
    action = f"{call.domain}.{call.service}"
    ir.async_create_issue(
        hass,
        DOMAIN,
        plan_not_named_issue_id(entry_id),
        is_fixable=True,
        is_persistent=False,
        severity=ir.IssueSeverity.ERROR,
        translation_key=PLAN_NOT_NAMED if callers else "plan_not_named_unknown_caller",
        translation_placeholders={
            **repair_placeholders(hass, entry_id),
            **(err.translation_placeholders or {}),
            "action": action,
            "callers": automation_links(hass, callers),
        },
    )


@callback
def async_delete_unnamed_plan_issue(hass: HomeAssistant, entry_id: str) -> None:
    """Delete the Repair when its config entry is removed."""
    ir.async_delete_issue(hass, DOMAIN, plan_not_named_issue_id(entry_id))


def plan_not_named_issue_id(entry_id: str) -> str:
    """Return a stable Repair key without exposing the config-entry ID."""
    digest = hashlib.sha256(entry_id.encode()).hexdigest()[:12]
    return f"{PLAN_NOT_NAMED}_{digest}"


def _callers(hass: HomeAssistant, context: Context) -> list[str]:
    """Return the automations and scripts running with a call's context."""
    return [
        state.entity_id
        for state in hass.states.async_all((AUTOMATION_DOMAIN, SCRIPT_DOMAIN))
        if state.context.id == context.id
    ]
