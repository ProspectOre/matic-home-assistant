"""Matic LLM robot control tools."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import llm

from custom_components.matic_robot.client.models import FloorPlan, Room
from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.llm_control import (
    MaticCleanRoomsTool,
    MaticGoToRoomTool,
    MaticResetScheduleTool,
    MaticRunPlanTool,
    MaticSendToSinkTool,
    MaticStopCleaningTool,
    _async_refusal,
)
from custom_components.matic_robot.robot_controls import RobotControls
from tests.llm_support import (
    _context,
    _control_hass,
    _refused,
    _run,
    _strings,
    _text,
)


@pytest.mark.parametrize(
    ("state", "attributes", "projection", "reason"),
    [
        (None, None, {}, "v4_reason_clean_rooms_verification"),
        ("unavailable", None, {}, "v4_reason_clean_rooms_verification"),
        (
            "docked",
            None,
            {"map_session_verified": False},
            "v4_reason_clean_rooms_verification",
        ),
        ("docked", None, {"map_truncated": True}, "v4_reason_clean_rooms_verification"),
        (
            "docked",
            None,
            {"map_health": "limited"},
            "v4_reason_clean_rooms_verification",
        ),
        (
            "docked",
            None,
            {"stop_settle_pending": True},
            "v4_reason_stop_settle_pending",
        ),
        ("docked", None, {"runner_locked": True}, "v4_reason_robot_operation_waiting"),
        ("docked", None, {"plan_running": True}, "v4_reason_robot_operation_waiting"),
        (
            "docked",
            None,
            {"native_reconciliation_pending": True},
            "v4_reason_robot_operation_waiting",
        ),
        (
            "docked",
            None,
            {"native_session_active": True},
            "v4_reason_robot_operation_waiting",
        ),
        ("cleaning", None, {}, "v4_reason_robot_operation_waiting"),
        (
            "docked",
            {"recharge_and_resume": True, "charging": True},
            {},
            "v4_reason_robot_operation_waiting",
        ),
    ],
)
async def test_start_tools_refuse_with_the_strip_reason(
    state, attributes, projection, reason
) -> None:
    for tool, args in (
        (MaticRunPlanTool(), {}),
        (MaticCleanRoomsTool(), {"rooms": ["Kitchen"]}),
    ):
        hass, _registry, patches = _control_hass(
            state=state, attributes=attributes, projection=projection
        )
        _refused(await _run(hass, patches, tool, args), "common", reason)
        hass.services.async_call.assert_not_awaited()


async def test_write_tools_fail_closed_for_non_administrators() -> None:
    for tool in (
        MaticRunPlanTool(),
        MaticCleanRoomsTool(),
        MaticStopCleaningTool(),
        MaticResetScheduleTool(),
        MaticGoToRoomTool(),
        MaticSendToSinkTool(),
    ):
        hass, _registry, patches = _control_hass()
        hass.auth.async_get_user.return_value = SimpleNamespace(is_admin=False)
        with pytest.raises(
            HomeAssistantError,
            match="Only a Home Assistant administrator can use the robot tools",
        ) as err:
            await _run(
                hass,
                patches,
                tool,
                {"rooms": ["Kitchen"], "schedule": "mop", "room": "Kitchen"},
            )
        assert err.value.translation_key == "llm_admin_required"
        hass.services.async_call.assert_not_awaited()


async def test_write_tools_need_the_robot_vacuum_entity() -> None:
    hass, registry, patches = _control_hass()
    registry.async_get_entity_id.return_value = None
    with pytest.raises(HomeAssistantError, match="The robot is unavailable"):
        await _run(hass, patches, MaticStopCleaningTool(), {})


async def test_run_plan_previews_then_runs_on_the_panel_action() -> None:
    hass, registry, patches = _control_hass()

    async def call(domain, service, data, **kwargs):
        if service == "preview_plan":
            return {"preview_token": "a" * 64}
        return None

    hass.services.async_call.side_effect = call
    context = _context()
    result = await _run(hass, patches, MaticRunPlanTool(), {}, context)
    assert result.error is False
    assert result.data == {"started": True, "plan": "Home"}
    registry.async_get_entity_id.assert_called_once_with(
        "vacuum", DOMAIN, "synthetic-serial_vacuum"
    )
    assert [call.args[:3] for call in hass.services.async_call.await_args_list] == [
        (DOMAIN, "preview_plan", {"entity_id": "vacuum.robot", "plan": "home"}),
        (
            DOMAIN,
            "run_selected_plan",
            {"entity_id": "vacuum.robot", "plan": "home", "preview_token": "a" * 64},
        ),
    ]
    for awaited in hass.services.async_call.await_args_list:
        assert awaited.kwargs["context"] is context.context
        assert awaited.kwargs["blocking"] is True
    assert hass.services.async_call.await_args_list[0].kwargs["return_response"]


async def test_run_plan_reports_quick_outcomes_and_refusals() -> None:
    preview = AsyncMock(return_value={"preview_token": "b" * 64})

    async def finished(domain, service, data, **kwargs):
        return await preview() if service == "preview_plan" else None

    hass, _registry, patches = _control_hass()
    hass.services.async_call.side_effect = finished
    result = await _run(hass, patches, MaticRunPlanTool(), {"plan": "Home"})
    assert result.data == {"started": True, "plan": "Home"}

    async def refused(domain, service, data, **kwargs):
        if service == "preview_plan":
            return await preview()
        raise ServiceValidationError(
            "busy", translation_domain=DOMAIN, translation_key="plan_already_running"
        )

    hass, _registry, patches = _control_hass()
    hass.services.async_call.side_effect = refused
    _refused(
        await _run(hass, patches, MaticRunPlanTool(), {}),
        "exceptions",
        "plan_already_running",
    )

    async def broken(domain, service, data, **kwargs):
        if service == "preview_plan":
            return await preview()
        raise RuntimeError("synthetic")

    hass, _registry, patches = _control_hass()
    hass.services.async_call.side_effect = broken
    with pytest.raises(RuntimeError, match="synthetic"):
        await _run(hass, patches, MaticRunPlanTool(), {})

    hass, _registry, patches = _control_hass()
    with pytest.raises(HomeAssistantError, match="No plan is named Missing"):
        await _run(hass, patches, MaticRunPlanTool(), {"plan": "Missing"})
    hass, _registry, patches = _control_hass(plans={})
    _refused(
        await _run(hass, patches, MaticRunPlanTool(), {}),
        "exceptions",
        "unknown_plan",
        plan="",
    )
    hass.services.async_call.assert_not_awaited()
    hass, _registry, patches = _control_hass(
        plans={"home": {"name": "Home", "enabled": False}}
    )
    _refused(
        await _run(hass, patches, MaticRunPlanTool(), {}),
        "common",
        "v4_reason_run_plan_paused",
    )

    hass, _registry, patches = _control_hass()
    hass.services.async_call.side_effect = ServiceValidationError(
        "The cleaning request is invalid: plan has no rooms",
        translation_domain=DOMAIN,
        translation_key="invalid_plan",
        translation_placeholders={"error": "plan has no rooms"},
    )
    _refused(
        await _run(hass, patches, MaticRunPlanTool(), {}),
        "exceptions",
        "invalid_plan",
        error="plan has no rooms",
    )
    hass, _registry, patches = _control_hass()
    hass.services.async_call.side_effect = HomeAssistantError("raw private text")
    _refused(
        await _run(hass, patches, MaticRunPlanTool(), {}),
        "exceptions",
        "robot_command_failed",
    )


async def test_action_errors_relay_their_translated_reason() -> None:
    hass, _registry, patches = _control_hass()
    hass.services.async_call.side_effect = ServiceValidationError(
        "The saved-plan preview is stale; refresh it before starting",
        translation_domain=DOMAIN,
        translation_key="plan_preview_changed",
    )
    result = await _run(hass, patches, MaticRunPlanTool(), {})
    assert result.data["reason"] == (
        "The plan changed after you previewed it. Preview it again, then run the plan."
    )
    hass, _registry, patches = _control_hass()
    hass.services.async_call.side_effect = ServiceValidationError(
        "room cadence cannot reset while its plan is running",
        translation_domain=DOMAIN,
        translation_key="cadence_reset_blocked",
    )
    result = await _run(
        hass, patches, MaticResetScheduleTool(), {"schedule": "mop", "scope": "plan"}
    )
    assert result.data["reason"] == (
        "This room schedule progress is in use by a running plan. Wait for the run "
        "to finish, then try again."
    )


async def test_clean_rooms_previews_the_sequence_then_runs_it() -> None:
    hass, _registry, patches = _control_hass()

    async def call(domain, service, data, **kwargs):
        if service == "preview_room_sequence":
            return {
                "preview_token": "d" * 64,
                "blocker": None,
                "rooms": [{"name": "Kitchen"}, {"name": "Study"}],
            }
        return None

    hass.services.async_call.side_effect = call
    result = await _run(
        hass,
        patches,
        MaticCleanRoomsTool(),
        {"rooms": ["kitchen", "Study"], "cleaning_mode": "mop"},
    )
    assert result.data == {"started": True, "rooms": ["Kitchen", "Study"]}
    sequence = {
        "entity_id": "vacuum.robot",
        "rooms": [
            {"room": "kitchen", "cleaning_mode": "mop"},
            {"room": "Study", "cleaning_mode": "mop"},
        ],
        "use_room_schedule": True,
        "override_room_schedule": False,
        "return_to_base": True,
    }
    assert [call.args[:3] for call in hass.services.async_call.await_args_list] == [
        (DOMAIN, "preview_room_sequence", sequence),
        (DOMAIN, "clean_room_sequence", {**sequence, "preview_token": "d" * 64}),
    ]

    for blocked in (
        {"preview_token": None, "blocker": "shared_schedule_unavailable", "rooms": []},
        {"preview_token": "e" * 64, "blocker": None, "rooms": []},
    ):
        hass, _registry, patches = _control_hass()
        hass.services.async_call.return_value = blocked
        _refused(
            await _run(hass, patches, MaticCleanRoomsTool(), {"rooms": ["Kitchen"]}),
            "common",
            "v4_reason_room_preview_blocked",
        )
        assert hass.services.async_call.await_args.args[1] == "preview_room_sequence"
        assert (
            hass.services.async_call.await_args.args[2]["rooms"][0]["cleaning_mode"]
            == "vacuum"
        )

    hass, _registry, patches = _control_hass()
    hass.services.async_call.side_effect = ServiceValidationError(
        "Unknown Matic rooms: Attic",
        translation_domain=DOMAIN,
        translation_key="unknown_rooms",
        translation_placeholders={"rooms": "Attic"},
    )
    _refused(
        await _run(hass, patches, MaticCleanRoomsTool(), {"rooms": ["Attic"]}),
        "exceptions",
        "unknown_rooms",
        rooms="Attic",
    )


@pytest.mark.parametrize(
    ("state", "projection", "category", "reason"),
    [
        ("unavailable", {}, "exceptions", "llm_robot_unavailable"),
        ("cleaning", {"stop_settle_pending": True}, "common", "v4_reason_stop"),
        ("docked", {}, "exceptions", "llm_nothing_to_stop"),
    ],
)
async def test_stop_refuses_like_the_panel(state, projection, category, reason) -> None:
    hass, _registry, patches = _control_hass(state=state, projection=projection)
    _refused(await _run(hass, patches, MaticStopCleaningTool(), {}), category, reason)
    hass.services.async_call.assert_not_awaited()


@pytest.mark.parametrize(
    ("state", "attributes", "projection"),
    [
        ("cleaning", None, {}),
        ("paused", None, {}),
        ("returning", None, {}),
        ("docked", {"recharge_and_resume": True, "charging": True}, {}),
        ("docked", None, {"runner_locked": True}),
        ("docked", None, {"plan_running": True}),
        ("docked", None, {"native_session_active": True}),
    ],
)
async def test_stop_sends_the_panel_stop(state, attributes, projection) -> None:
    hass, _registry, patches = _control_hass(
        state=state, attributes=attributes, projection=projection
    )
    result = await _run(hass, patches, MaticStopCleaningTool(), {})
    assert result.data == {"stop_sent": True}
    hass.services.async_call.assert_awaited_once()
    assert hass.services.async_call.await_args.args == (
        DOMAIN,
        "stop_intelligent_cleaning",
        {"entity_id": "vacuum.robot", "include_unmanaged": True},
    )

    hass, _registry, patches = _control_hass(
        state=state, attributes=attributes, projection=projection
    )
    hass.services.async_call.side_effect = ServiceValidationError(
        "changed", translation_domain=DOMAIN, translation_key="managed_run_changed"
    )
    _refused(
        await _run(hass, patches, MaticStopCleaningTool(), {}),
        "exceptions",
        "managed_run_changed",
    )


@pytest.mark.parametrize(
    ("state", "projection", "category", "reason"),
    [
        ("unavailable", {}, "exceptions", "llm_robot_unavailable"),
        (None, {}, "exceptions", "llm_robot_unavailable"),
        (
            "cleaning",
            {"stop_settle_pending": True},
            "common",
            "v4_reason_stop_settle_pending",
        ),
        (
            "docked",
            {"map_complete": False},
            "common",
            "v4_reason_clean_rooms_verification",
        ),
    ],
)
async def test_navigation_tools_refuse_like_the_action(
    state, projection, category, reason
) -> None:
    for tool, args in (
        (MaticGoToRoomTool(), {"room": "Kitchen"}),
        (MaticSendToSinkTool(), {}),
    ):
        hass, _registry, patches = _control_hass(state=state, projection=projection)
        _refused(await _run(hass, patches, tool, args), category, reason)
        hass.services.async_call.assert_not_awaited()


@pytest.mark.parametrize("state", ["docked", "cleaning", "paused"])
async def test_navigation_tools_send_the_robot_actions(state) -> None:
    hass, _registry, patches = _control_hass(state=state)
    result = await _run(hass, patches, MaticGoToRoomTool(), {"room": "Kitchen"})
    assert result.data == {"sent": True, "room": "Kitchen"}
    assert hass.services.async_call.await_args.args == (
        DOMAIN,
        "go_to_room",
        {"entity_id": "vacuum.robot", "room": "Kitchen"},
    )

    hass, _registry, patches = _control_hass(state=state)
    with patch.object(RobotControls, "async_sink_summon") as sink_summon:
        result = await _run(hass, patches, MaticSendToSinkTool(), {})
    assert result.data == {"sent": True}
    sink_summon.assert_awaited_once_with()
    hass.services.async_call.assert_not_awaited()


@pytest.mark.parametrize(
    ("key", "placeholders"),
    [
        ("unknown_rooms", {"rooms": "Attic"}),
        ("ambiguous_room", {"room": "Attic"}),
        ("go_to_room_task_changed", None),
    ],
)
async def test_go_to_room_relays_the_action_refusal(key, placeholders) -> None:
    hass, _registry, patches = _control_hass()
    hass.services.async_call.side_effect = ServiceValidationError(
        "refused",
        translation_domain=DOMAIN,
        translation_key=key,
        translation_placeholders=placeholders,
    )
    _refused(
        await _run(hass, patches, MaticGoToRoomTool(), {"room": "Attic"}),
        "exceptions",
        key,
        **(placeholders or {}),
    )


async def test_send_to_sink_relays_the_action_refusal() -> None:
    hass, _registry, patches = _control_hass()
    refusal = ServiceValidationError(
        "refused",
        translation_domain=DOMAIN,
        translation_key="sink_location_unavailable",
    )
    with patch.object(RobotControls, "async_sink_summon", side_effect=refusal):
        result = await _run(hass, patches, MaticSendToSinkTool(), {})
    _refused(result, "exceptions", "sink_location_unavailable")


async def test_reset_schedule_uses_the_panel_reset() -> None:
    floor_plan = FloorPlan(
        1,
        "partition",
        b"partition",
        (
            Room("kitchen", "Kitchen", "kitchen", b"kitchen", ()),
            Room("study", "Study", "study", b"study", ()),
        ),
    )
    hass, _registry, patches = _control_hass(floor_plan=floor_plan)
    result = await _run(
        hass,
        patches,
        MaticResetScheduleTool(),
        {"room": "kitchen", "schedule": "mop"},
    )
    assert result.data == {
        "reset": True,
        "plan": "Home",
        "room": "Kitchen",
        "schedule": "mop",
    }
    assert hass.services.async_call.await_args.args == (
        DOMAIN,
        "reset_room_cadence",
        {
            "entity_id": "vacuum.robot",
            "plan": "home",
            "modes": ["mop"],
            "room_id": "kitchen",
        },
    )
    assert hass.services.async_call.await_args.kwargs["return_response"] is True

    hass, _registry, patches = _control_hass(floor_plan=floor_plan)
    result = await _run(
        hass,
        patches,
        MaticResetScheduleTool(),
        {"plan": "Home", "schedule": "coverage", "scope": "plan"},
    )
    assert result.data == {
        "reset": True,
        "plan": "Home",
        "room": None,
        "schedule": "coverage",
    }
    assert "room_id" not in hass.services.async_call.await_args.args[2]

    hass, _registry, patches = _control_hass(floor_plan=floor_plan)
    with pytest.raises(HomeAssistantError, match="Name the room to reset"):
        await _run(hass, patches, MaticResetScheduleTool(), {"schedule": "mop"})
    with pytest.raises(HomeAssistantError, match="No room is named Attic"):
        await _run(
            hass,
            patches,
            MaticResetScheduleTool(),
            {"room": "Attic", "schedule": "mop"},
        )
    with pytest.raises(HomeAssistantError, match="No plan is named Missing"):
        await _run(
            hass,
            patches,
            MaticResetScheduleTool(),
            {"plan": "Missing", "schedule": "mop", "scope": "plan"},
        )
    hass.services.async_call.assert_not_awaited()
    hass, _registry, patches = _control_hass(plans={}, floor_plan=floor_plan)
    _refused(
        await _run(
            hass,
            patches,
            MaticResetScheduleTool(),
            {"schedule": "mop", "scope": "plan"},
        ),
        "exceptions",
        "unknown_plan",
        plan="",
    )
    hass.services.async_call.assert_not_awaited()

    for state, projection, reason in (
        ("cleaning", {}, "v4_reason_robot_operation_waiting"),
        ("docked", {"map_complete": False}, "v4_reason_clean_rooms_verification"),
    ):
        hass, _registry, patches = _control_hass(
            state=state, projection=projection, floor_plan=floor_plan
        )
        _refused(
            await _run(
                hass,
                patches,
                MaticResetScheduleTool(),
                {"room": "Kitchen", "schedule": "mop"},
            ),
            "common",
            reason,
        )


@pytest.mark.parametrize(
    ("tool", "args"),
    [
        (MaticRunPlanTool(), {"plan": "home"}),
        (
            MaticResetScheduleTool(),
            {"plan": "home", "schedule": "mop", "scope": "plan"},
        ),
    ],
)
async def test_plan_tools_refuse_a_name_two_plans_share(tool, args) -> None:
    hass, _registry, patches = _control_hass(
        plans={
            "home-a": {"name": "Home", "enabled": True},
            "home-b": {"name": "Home", "enabled": True},
        }
    )
    with pytest.raises(HomeAssistantError) as raised:
        await _run(hass, patches, tool, args)
    assert raised.value.translation_key == "llm_plan_ambiguous"
    assert (
        str(raised.value)
        == "More than one plan is named home. Use the plan's ID instead."
    )
    hass.services.async_call.assert_not_awaited()


async def test_refusals_use_the_conversation_language() -> None:
    hass, _registry, patches = _control_hass(state="cleaning")
    hass.config.language = "de"
    context = _context()
    context.language = "fr"
    translations = AsyncMock(return_value=_strings("common"))
    with (
        patches[0],
        patches[1],
        patch(
            "custom_components.matic_robot.llm_control.translation.async_get_translations",
            translations,
        ),
    ):
        await MaticRunPlanTool().async_call(
            hass, llm.ToolInput("MaticRunPlan", {}), context
        )
        context.language = "*"
        await MaticRunPlanTool().async_call(
            hass, llm.ToolInput("MaticRunPlan", {}), context
        )
    assert [call.args[1] for call in translations.await_args_list] == ["fr", "de"]


async def test_refusal_text_comes_from_the_integration_translations(hass) -> None:
    result = await _async_refusal(hass, _context(), "common", "v4_reason_stop")
    assert result.data["reason"] == _text("common", "v4_reason_stop")
    result = await _async_refusal(
        hass, _context(), "exceptions", "unknown_plan", {"plan": "Attic"}
    )
    assert result.data["reason"] == _text("exceptions", "unknown_plan", plan="Attic")
