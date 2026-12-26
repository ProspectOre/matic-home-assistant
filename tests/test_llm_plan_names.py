"""Assistant plan tools name the plans when a request names none of several."""

import pytest
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import llm

from custom_components.matic_robot.client.floor_plan import FloorPlan, Room
from custom_components.matic_robot.llm_control import (
    MaticResetScheduleTool,
    MaticRunPlanTool,
)
from custom_components.matic_robot.llm_plan import (
    MaticGetPlanReadinessTool,
    MaticGetPlanTool,
)
from tests.test_llm import _context, _control_hass, _entry, _hass, _run


@pytest.mark.parametrize(
    ("tool", "args"),
    [
        (MaticRunPlanTool(), {}),
        (MaticResetScheduleTool(), {"schedule": "mop", "scope": "plan"}),
        (MaticGetPlanTool(), {}),
        (MaticGetPlanReadinessTool(), {}),
    ],
)
async def test_plan_tools_name_the_plans_when_none_was_named(tool, args) -> None:
    room = Room("kitchen", "Kitchen", "k", b"k", ((0, 0), (1, 0), (0, 1)))
    hass, _registry, patches = _control_hass(
        plans={
            "day": {"name": "Weekday", "enabled": True},
            "end": {"name": "Weekend", "enabled": False},
        },
        floor_plan=FloorPlan(1, "partition", b"partition", (room,)),
    )
    with pytest.raises(HomeAssistantError) as raised:
        await _run(hass, patches, tool, args)
    assert raised.value.translation_key == "llm_plan_required"
    assert str(raised.value) == (
        "The robot has several plans. Name one of them, then try again: "
        "Weekday, Weekend"
    )
    hass.services.async_call.assert_not_awaited()


async def test_plan_readiness_fails_closed_without_a_saved_plan() -> None:
    entry = _entry(
        floor_plan=FloorPlan(
            1,
            "partition",
            b"partition",
            (Room("kitchen", "Kitchen", "k", b"k", ((0, 0), (1, 0), (0, 1))),),
        )
    )
    manager = entry.runtime_data.cleaning_plans
    manager.catalog.plans.return_value = {}

    result = await MaticGetPlanReadinessTool().async_call(
        _hass(entry), llm.ToolInput("MaticGetPlanReadiness", {}), _context()
    )

    assert result.data == {
        "read_only": True,
        "status": "unavailable",
        "map_status": "ready",
        "can_preview": False,
        "plan": {"id": None, "name": None},
        "areas": [],
        "message": "The robot has no saved plan.",
    }


async def test_assist_resolves_a_plan_name_before_a_matching_id() -> None:
    hass, _registry, patches = _control_hass(
        plans={
            "kitchen": {"name": "Morning", "enabled": True},
            "other": {"name": "Kitchen", "enabled": True},
        }
    )

    async def call(_domain, service, _data, **_kwargs):
        return {"preview_token": "a" * 64} if service == "preview_plan" else None

    hass.services.async_call.side_effect = call
    result = await _run(hass, patches, MaticRunPlanTool(), {"plan": "kitchen"})
    assert result.data == {"started": True, "plan": "Kitchen"}
    assert [
        call.args[2]["plan"] for call in hass.services.async_call.await_args_list
    ] == ["other", "other"]
