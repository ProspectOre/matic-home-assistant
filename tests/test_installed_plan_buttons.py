"""Installed-host checks for plan buttons intentionally disabled by Matic."""

from __future__ import annotations

import json
from typing import Any

import pytest

from scripts.installed_check import CheckFailed, InstalledCheck, Options
from tests.test_installed_check import EntityCheckHomeAssistant, _candidate


class PlanButtonHost(EntityCheckHomeAssistant):
    """A renamed run button, with the plan independently readable."""

    def __init__(self) -> None:
        super().__init__("87")
        self.registry[0]["config_entry_id"] = "robot_entry"
        self.button: dict[str, Any] = {
            "platform": "matic_robot",
            "disabled_by": None,
            "config_entry_id": "robot_entry",
            "translation_key": "run_plan",
            "unique_id": "serial_run_plan_evening",
            "entity_id": "button.renamed",
        }
        self.registry.append(self.button)
        self.button_state: dict[str, Any] = {
            "entity_id": self.button["entity_id"],
            "state": "unavailable",
            "attributes": {"plan_id": "evening", "plan_enabled": False},
        }
        self.states.append(self.button_state)
        self.status = 200
        self.body = b'{"plans":[{"id":"evening","enabled":false}]}'
        self.reads = 0

    async def get(self, path: str) -> tuple[int, bytes]:
        assert path == "/api/matic_robot/plans/robot_entry"
        self.reads += 1
        return self.status, self.body


async def test_entities_verify_a_disabled_plan_on_the_same_robot() -> None:
    ha = PlanButtonHost()
    check = InstalledCheck(ha, _candidate(), Options())  # type: ignore[arg-type]
    result = await check.entities()
    assert result["checked"] == result["enabled"] == 3
    assert result["disabled_plan_buttons"] == 1
    assert ha.reads == 1
    assert "evening" not in json.dumps(result)


@pytest.mark.parametrize(
    ("status", "body"),
    [
        (403, b'{"plans":[{"id":"evening","enabled":false}]}'),
        (200, b"not JSON"),
        (200, b"[]"),
        (200, b'{"plans":null}'),
        (200, b'{"plans":[null]}'),
        (200, b'{"plans":[{"id":"evening"}]}'),
        (200, b'{"plans":[{"id":"morning","enabled":false}]}'),
        (200, b'{"plans":[{"id":"evening","enabled":true}]}'),
        (200, b'{"plans":[{"id":"evening","enabled":0}]}'),
        (
            200,
            b'{"plans":[{"id":"evening","enabled":false},{"id":"evening","enabled":false}]}',
        ),
    ],
)
async def test_unavailable_button_needs_one_disabled_plan(
    status: int, body: bytes
) -> None:
    ha = PlanButtonHost()
    ha.status, ha.body = status, body
    check = InstalledCheck(ha, _candidate(), Options())  # type: ignore[arg-type]
    with pytest.raises(CheckFailed, match=r"button\.renamed"):
        await check.entities()


@pytest.mark.parametrize(
    ("field", "wrong"),
    [
        ("config_entry_id", "other"),
        ("unique_id", "other_run_plan_evening"),
        ("translation_key", "restart"),
        ("attributes", None),
        ("attributes", {"plan_id": "evening", "plan_enabled": 0}),
        ("attributes", {"plan_id": "evening", "plan_enabled": True}),
        ("attributes", {"plan_id": "other", "plan_enabled": False}),
        ("attributes", {"plan_enabled": False}),
        ("entry", "../other"),
        ("entry", None),
        ("missing", True),
    ],
)
async def test_reject_unconfirmed_buttons_before_reading_plans(
    field: str, wrong: Any
) -> None:
    ha = PlanButtonHost()
    if field == "entry":
        ha.registry[0]["config_entry_id"] = ha.button["config_entry_id"] = wrong
    elif field == "missing":
        ha.states.remove(ha.button_state)
    elif field == "attributes":
        ha.button_state[field] = wrong
    else:
        ha.button[field] = wrong
    check = InstalledCheck(ha, _candidate(), Options())  # type: ignore[arg-type]
    with pytest.raises(CheckFailed, match=r"button\.renamed"):
        await check.entities()
    assert ha.reads == 0
