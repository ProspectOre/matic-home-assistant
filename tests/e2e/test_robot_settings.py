"""The robot's own settings, read and changed from Home Assistant."""

from __future__ import annotations

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError

from custom_components.matic_robot.client import hermes_commands

from .hermes_sim import SimulatedRobot
from .plan_run import PlanRun, state_becomes

WATER_FLOW = "number.simulated_matic_water_flow"
# Each switch with its channel, its state, and how the robot says off and on.
SWITCHES = {
    "child_lock": ("child_lock_enabled", b"\x08\x00", b"\x08\x01"),
    "deep_mop": ("deep_mop_override_setting", b"\x0a\x00", b"\x12\x00"),
    "pet_waste_avoidance": ("petwaste_enabled", b"\x08\x00", b"\x08\x01"),
    "voice_assistant": ("voice_enabled", b"\x08\x00", b"\x08\x01"),
}
NORMAL_FLOW = bytes.fromhex("0a050d0000803f")
FLOW_OF_1_5 = bytes.fromhex("0a050d0000c03f")
FLOW_OF_0_7 = bytes.fromhex("0a050d3333333f")


async def _robot_reports(plan: PlanRun, name: str, value: bytes) -> None:
    plan.robot.set_property(name, value)
    await plan.entry.runtime_data.session.heartbeat.async_request_full_refresh()
    await plan.hass.async_block_till_done()


@pytest.mark.parametrize("key", SWITCHES)
async def test_a_switch_changes_the_robot_and_follows_it(
    hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot, key: str
) -> None:
    channel, off, on = SWITCHES[key]
    entity_id = f"switch.simulated_matic_{key}"
    await _robot_reports(plan, f"{channel}_state", off)
    await state_becomes(hass, entity_id, "off")

    await plan.call("switch", "turn_on", entity_id=entity_id)
    await state_becomes(hass, entity_id, "on")
    await plan.call("switch", "turn_off", entity_id=entity_id)
    await state_becomes(hass, entity_id, "off")
    assert robot.received(f"{channel}_command") == [on, off]

    # Someone changes it in the Matic app.
    await _robot_reports(plan, f"{channel}_state", on)
    await state_becomes(hass, entity_id, "on")
    assert len(robot.received(f"{channel}_command")) == 2


async def test_water_flow_changes_the_robot_and_follows_it(
    hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot
) -> None:
    await _robot_reports(plan, "water_flow_override_state", NORMAL_FLOW)
    await state_becomes(hass, WATER_FLOW, "1.0")

    await plan.call("number", "set_value", entity_id=WATER_FLOW, value=1.5)
    await state_becomes(hass, WATER_FLOW, "1.5")
    with pytest.raises(ServiceValidationError):
        await plan.call("number", "set_value", entity_id=WATER_FLOW, value=1.6)
    assert robot.received("water_flow_override_command") == [FLOW_OF_1_5]

    # Someone changes it in the Matic app.
    await _robot_reports(plan, "water_flow_override_state", FLOW_OF_0_7)
    await state_becomes(hass, WATER_FLOW, "0.7")


async def test_a_setting_the_robot_does_not_take_is_not_shown_as_changed(
    hass: HomeAssistant,
    plan: PlanRun,
    robot: SimulatedRobot,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(hermes_commands, "_SETTING_READBACK_TIMEOUT_SECONDS", 0.05)
    await _robot_reports(plan, "water_flow_override_state", NORMAL_FLOW)
    monkeypatch.setattr(robot, "apply_command", lambda channel, payload: None)

    with pytest.raises(HomeAssistantError) as refused:
        await plan.call("number", "set_value", entity_id=WATER_FLOW, value=1.5)

    assert refused.value.translation_key == "setting_unconfirmed"
    assert robot.received("water_flow_override_command") == [FLOW_OF_1_5]
    await plan.poll()
    state = hass.states.get(WATER_FLOW)
    assert state is not None and state.state == "1.0"

    # One the robot keeps at another value shows that value at once.
    monkeypatch.setattr(
        robot,
        "apply_command",
        lambda channel, payload: robot.set_property(
            "water_flow_override_state", FLOW_OF_0_7
        ),
    )
    with pytest.raises(HomeAssistantError):
        await plan.call("number", "set_value", entity_id=WATER_FLOW, value=1.5)
    await state_becomes(hass, WATER_FLOW, "0.7")


async def test_the_default_mode_and_coverage_apply_to_the_next_start(
    hass: HomeAssistant, plan: PlanRun, robot: SimulatedRobot
) -> None:
    for name, option in (
        ("cleaning_mode", "vacuum"),
        ("coverage", "quick"),
    ):
        entity_id = f"select.simulated_matic_{name}"
        await plan.call("select", "select_option", entity_id=entity_id, option=option)
        await state_becomes(hass, entity_id, option)
    assert robot.received() == []

    await plan.call("vacuum", "start")

    assert robot.session is not None
    # Vacuum only, at Quick (setting 2), in every room.
    assert [set(visit.passes) for visit in robot.session.visits] == [{(0, 2)}] * 2
