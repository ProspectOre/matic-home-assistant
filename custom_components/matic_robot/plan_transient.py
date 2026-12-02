"""Private, process-local plan and area definitions for one-time runs."""

from __future__ import annotations

from collections.abc import Mapping
from copy import deepcopy
from typing import Any, cast


class TransientDefinitions:
    """Hold unsaved run inputs only while their managed execution is alive."""

    def __init__(self) -> None:
        self._definitions: dict[str, dict[str, dict[str, Any]]] = {}

    def register(
        self,
        serial_number: str,
        plan_id: str,
        plan: Mapping[str, Any],
        areas: Mapping[str, Mapping[str, Any]],
    ) -> None:
        self._definitions.setdefault(serial_number, {})[plan_id] = {
            "plan": deepcopy(dict(plan)),
            "areas": {key: deepcopy(dict(value)) for key, value in areas.items()},
        }

    def release(self, serial_number: str, plan_id: str) -> None:
        definitions = self._definitions.get(serial_number)
        if definitions is None:
            return
        definitions.pop(plan_id, None)
        if not definitions:
            self._definitions.pop(serial_number, None)

    def area(self, serial_number: str, area_id: str) -> dict[str, Any] | None:
        """Return a private copy of one unsaved area definition."""
        for definition in self._definitions.get(serial_number, {}).values():
            area = definition["areas"].get(area_id)
            if area is not None:
                return cast(dict[str, Any], deepcopy(area))
        return None

    def plan(self, serial_number: str, plan_id: str) -> dict[str, Any] | None:
        """Return a private copy of one unsaved plan definition."""
        definition = self._definitions.get(serial_number, {}).get(plan_id)
        return (
            cast(dict[str, Any], deepcopy(definition["plan"]))
            if definition is not None
            else None
        )
