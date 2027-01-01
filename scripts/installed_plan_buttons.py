"""Read-only cross-checks for unavailable Run buttons on the installed host."""

from __future__ import annotations

import json
import re
from collections.abc import Mapping
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from scripts.installed_check import HomeAssistant


async def disabled_plan_buttons(
    ha: HomeAssistant,
    entry_id: object,
    serial: str | None,
    unavailable: set[str],
    registry: Mapping[str, dict[str, Any]],
    states: Mapping[str, dict[str, Any]],
) -> set[str]:
    """Verify the identity and saved plan behind each unavailable Run button."""
    if (
        not serial
        or not isinstance(entry_id, str)
        or not re.fullmatch(r"[A-Za-z0-9_-]+", entry_id)
    ):
        return set()
    buttons: dict[str, str] = {}
    for entity_id in unavailable:
        item = registry[entity_id]
        attrs = states[entity_id].get("attributes")
        if not (
            entity_id.startswith("button.")
            and item.get("translation_key") == "run_plan"
            and item.get("config_entry_id") == entry_id
            and isinstance(attrs, dict)
            and attrs.get("plan_enabled") is False
        ):
            continue
        plan_id = attrs.get("plan_id")
        if (
            isinstance(plan_id, str)
            and plan_id
            and item.get("unique_id") == f"{serial}_run_plan_{plan_id}"
        ):
            buttons[entity_id] = plan_id
    if not buttons:
        return set()
    status, body = await ha.get(f"/api/matic_robot/plans/{entry_id}")
    if status != 200:
        return set()
    try:
        data = json.loads(body)
    except ValueError:
        return set()
    plans = data.get("plans") if isinstance(data, dict) else None
    if not isinstance(plans, list) or not all(isinstance(plan, dict) for plan in plans):
        return set()
    # Duplicates are ambiguous even if one copy says it is disabled.
    disabled: dict[str, bool] = {}
    for plan in plans:
        key = plan.get("id")
        if not isinstance(key, str) or not key:
            return set()
        disabled[key] = key not in disabled and plan.get("enabled") is False
    return {button for button, key in buttons.items() if disabled.get(key)}
