"""Shared synthetic fixtures for the LLM tests."""

from __future__ import annotations

import asyncio
import json
import re
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

from homeassistant.components.homeassistant.const import DATA_EXPOSED_ENTITIES
from homeassistant.core import Context, State
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import llm

from custom_components.matic_robot.client.models import (
    CleaningSchedule,
    FloorPlan,
    RobotInfo,
    RobotOperationalState,
    RobotTelemetry,
)
from custom_components.matic_robot.const import DOMAIN
from tests.session_fakes import fake_session

_INTERNAL_TERMS = re.compile(
    r"\bmission|\bleg|\bnative|runner lock|reconciliation marker|opaque key|"
    r"allowlist|payload",
    re.IGNORECASE,
)


def _state(*, name: str = "Synthetic Robot", floor_plan: FloorPlan | None = None):
    return fake_session(
        session_active=True,
        info=RobotInfo(
            "synthetic-serial",
            name,
            "robot.invalid",
            16320,
            "192.0.2.1",
            "2001:db8::1",
            True,
            True,
            True,
            "synthetic-hardware",
        ),
        operational=RobotOperationalState(
            72,
            (1,),
            (207,),
            False,
            False,
            False,
            False,
            True,
            False,
            software_version="172.12",
            current_area="Study",
            previous_area="Kitchen",
        ),
        floor_plan=floor_plan,
        telemetry=RobotTelemetry(software_version="172.13"),
    )


def _entry(
    *,
    name: str = "Synthetic Robot",
    title: str = "Matic fallback",
    entry_id: str = "entry-one",
    floor_plan: FloorPlan | None = None,
):
    manager = MagicMock()
    manager.history.snapshot.return_value = {
        "active_plan": {
            "plan_id": "whole-home",
            "room_id": "study",
            "room": "Study",
            "status": "running",
        },
        "selected_plan": "whole-home",
        "selected_plan_name": "Whole home",
    }
    manager.catalog.plans.return_value = {
        "whole-home": {"name": "Whole home"},
        "saved": {"name": "Saved"},
    }
    manager.control.lock.return_value.locked.return_value = True
    manager.control.stop_pending.return_value = False
    manager.ledger.native.pending_reconciliation.return_value = {
        "plan_id": "whole-home",
        "room_id": "study",
        "room": "Study",
        "dispatched_at": "2026-08-25T20:00:00+00:00",
        "expires_at": "2026-08-25T20:12:00+00:00",
    }
    runtime = SimpleNamespace(
        session=_state(name=name, floor_plan=floor_plan),
        cleaning_plans=manager,
        slam_map=SimpleNamespace(floor_plan_is_current=MagicMock(return_value=True)),
        client=SimpleNamespace(async_get_cleaning_session_records=AsyncMock()),
    )
    return SimpleNamespace(
        entry_id=entry_id,
        title=title,
        runtime_data=runtime,
    )


class _HassStub(SimpleNamespace):
    """Use Home Assistant's identity semantics for cached helper lookups."""

    __eq__ = object.__eq__
    __hash__ = object.__hash__


def _vacuums(entry_id: str) -> list[SimpleNamespace]:
    """One registered vacuum per robot, exposed through `_EXPOSE_ALL`."""
    return [
        SimpleNamespace(domain="vacuum", entity_id=f"vacuum.{entry_id}", device_id=None)
    ]


_EXPOSE_ALL = SimpleNamespace(async_should_expose=lambda _assistant, _entity: True)


def _hass(*entries, user=None):
    user = user or SimpleNamespace(is_admin=True)
    return _HassStub(
        data={
            er.DATA_REGISTRY: SimpleNamespace(
                async_get_entity_id=MagicMock(return_value=None),
                entities=SimpleNamespace(get_entries_for_config_entry_id=_vacuums),
            ),
            DATA_EXPOSED_ENTITIES: _EXPOSE_ALL,
        },
        states=SimpleNamespace(get=MagicMock(return_value=None)),
        auth=SimpleNamespace(
            async_get_user=AsyncMock(return_value=user),
            async_get_users=AsyncMock(return_value=[]),
        ),
        bus=SimpleNamespace(async_listen=MagicMock(return_value=MagicMock())),
        async_create_task=lambda target, eager_start=True: asyncio.ensure_future(
            target
        ),
        config_entries=SimpleNamespace(
            async_loaded_entries=MagicMock(return_value=list(entries))
        ),
    )


def _context(user_id: str | None = "admin") -> llm.LLMContext:
    return llm.LLMContext(
        platform="mcp_server",
        context=Context(user_id=user_id) if user_id is not None else None,
        language="*",
        assistant="conversation",
        device_id=None,
    )


def _timing_hass():
    """Expose a renamed entity backed by the real producer's shared fixture."""
    entry = _entry()
    manager = entry.runtime_data.cleaning_plans
    fixture = Path(__file__).parent / "browser/fixtures/matic_current_room_timing.json"
    sample = json.loads(fixture.read_text())["attributes"] | {
        "matic_entry_id": entry.entry_id,
        "matic_metric": "current_room_active_time",
    }
    manager.history.snapshot.return_value["last_run"] = {
        "outcome": "running",
        "completed_room_count": 0,
    }
    manager.history.current_room.return_value = {
        key: sample[key] for key in ("run_id", "room_id", "room", "status")
    }
    hass = _hass(entry)
    registry = hass.data[er.DATA_REGISTRY]
    registry.async_get_entity_id.return_value = "sensor.renamed_clock"
    hass.states.get.return_value = State("sensor.renamed_clock", "35", sample)
    return hass, entry, sample


def _area_entry(area_id: str, cleaning_mode: str = "vacuum") -> dict[str, str]:
    return {
        "kind": "area",
        "area_id": area_id,
        "cleaning_mode": cleaning_mode,
        "coverage_setting": "quick",
    }


def _area_leg(index: int, area_id: str, name: str, mode: str, handoff: str):
    return {
        "leg": index,
        "custom_area": {
            "id": area_id,
            "name": name,
            "cleaning_mode": mode,
            "coverage_setting": "quick",
        },
        "cleaning_mode": mode,
        "coverage_setting": "quick",
        "handoff_after_leg": handoff,
    }


def _strings(category: str) -> dict[str, str]:
    """Flatten one strings.json category the way Home Assistant serves it."""
    strings = json.loads(
        (
            Path(__file__).parents[1] / "custom_components" / DOMAIN / "strings.json"
        ).read_text()
    )[category]
    return {
        f"component.{DOMAIN}.{category}.{key}"
        + (".message" if isinstance(value, dict) else ""): (
            value["message"] if isinstance(value, dict) else value
        )
        for key, value in strings.items()
    }


def _text(category: str, key: str, **placeholders: str) -> str:
    suffix = ".message" if category == "exceptions" else ""
    return _strings(category)[f"component.{DOMAIN}.{category}.{key}{suffix}"].format(
        **placeholders
    )


_READY_PROJECTION = {
    "map_floor_coherent": True,
    "map_session_verified": True,
    "map_complete": True,
    "map_truncated": False,
    "map_health": "healthy",
    "runner_locked": False,
    "stop_settle_pending": False,
    "plan_running": False,
    "native_reconciliation_pending": False,
    "native_session_active": False,
}


def _control_hass(
    *,
    state: str | None = "docked",
    attributes: dict[str, Any] | None = None,
    projection: dict[str, Any] | None = None,
    plans: dict[str, dict[str, Any]] | None = None,
    floor_plan: FloorPlan | None = None,
):
    """Build an administrator, one robot and the panel's facts about it."""
    entry = _entry(floor_plan=floor_plan)
    manager = entry.runtime_data.cleaning_plans
    saved = plans if plans is not None else {"home": {"name": "Home", "enabled": True}}

    def plan(_serial: str, reference: str | None = None) -> dict[str, Any]:
        reference = reference or "home"
        for plan_id, value in saved.items():
            if reference in (plan_id, value["name"]):
                return {"id": plan_id, **value}
        raise KeyError(reference)

    manager.catalog.plans.return_value = saved
    manager.catalog.plan.side_effect = plan
    hass = _hass(entry)
    hass.config = SimpleNamespace(language="en")
    hass.services = SimpleNamespace(async_call=AsyncMock())
    hass.states = SimpleNamespace(
        get=MagicMock(
            return_value=None
            if state is None
            else State("vacuum.robot", state, attributes or {})
        )
    )
    hass.async_create_background_task = lambda target, name: asyncio.ensure_future(
        target
    )
    registry = SimpleNamespace(
        async_get_entity_id=MagicMock(return_value="vacuum.robot"),
        entities=SimpleNamespace(get_entries_for_config_entry_id=_vacuums),
    )
    patches = (
        patch(
            "custom_components.matic_robot.llm_control.er.async_get",
            return_value=registry,
        ),
        patch(
            "custom_components.matic_robot.llm_control.catalog_entry_projection",
            return_value={**_READY_PROJECTION, **(projection or {})},
        ),
        patch(
            "custom_components.matic_robot.llm_control.translation.async_get_translations",
            AsyncMock(
                side_effect=lambda _hass, _lang, category, _domains: _strings(category)
            ),
        ),
    )
    return hass, registry, patches


async def _run(hass, patches, tool, args: dict[str, Any], context=None):
    with patches[0], patches[1], patches[2]:
        return await tool.async_call(
            hass, llm.ToolInput(tool.name, args), context or _context()
        )


def _refused(result: llm.ToolResult, category: str, key: str, **placeholders: str):
    assert result.error is True
    assert result.data == {
        "done": False,
        "reason": _text(category, key, **placeholders),
    }


def _schedule(**changes: Any) -> CleaningSchedule:
    values: dict[str, Any] = {
        "name": "Weekday mornings",
        "weekdays": ("monday", "wednesday"),
        "minute_of_day": 9 * 60 + 30,
        "timezone": None,
        "ordered": True,
        "enabled": True,
        "room_ids": ("room-study", "room-gone"),
        "cleaning_mode": "vacuum_and_mop",
    }
    values.update(changes)
    return CleaningSchedule(**values)


def _with_telemetry(entry: Any, **changes: Any) -> None:
    telemetry = entry.runtime_data.session.telemetry
    telemetry.set(replace(telemetry.value, **changes))
