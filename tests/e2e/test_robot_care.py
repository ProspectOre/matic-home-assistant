"""Update and restart the robot, play its songs and answer its brush roll questions."""

from __future__ import annotations

import asyncio
from collections.abc import Callable

import pytest
from homeassistant.components.repairs.const import DOMAIN as REPAIRS
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import issue_registry as ir
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import MockConfigEntry

from custom_components.matic_robot import update
from custom_components.matic_robot.client import send_once
from custom_components.matic_robot.const import DOMAIN
from tests.ha_versions import repairs_flows

from .hermes_sim import Phase, RunningSimulator, SimulatedRobot
from .plan_run import poll
from .sim_care import UPDATE_FAILED, UPDATE_IDLE, update_available, update_progress
from .sim_mission import SimFloor

pytestmark = pytest.mark.usefixtures("frontend", "fast_empty_reads", "quick_readback")

FIRMWARE = "update.simulated_matic_firmware"
RESTART = "button.simulated_matic_restart"
MUSIC = "select.simulated_matic_holiday_music"


@pytest.fixture
def quick_readback(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(send_once, "READBACK_TIMEOUT_SECONDS", 1.5)
    monkeypatch.setattr(send_once, "READBACK_INTERVAL_SECONDS", 0.05)
    monkeypatch.setattr(update, "FOLLOW_INTERVAL_SECONDS", 0.05)


@pytest.fixture
def robot(floor: SimFloor) -> SimulatedRobot:
    robot = SimulatedRobot()
    robot.set_floor(floor)
    robot.set_property("update_state", update_available())
    return robot


async def _until(hass: HomeAssistant, met: Callable[[], bool]) -> None:
    async with asyncio.timeout(5):
        while not met():  # noqa: ASYNC110
            await asyncio.sleep(0.02)
    await hass.async_block_till_done()


async def _install(hass: HomeAssistant) -> None:
    await hass.services.async_call(
        "update", "install", {"entity_id": FIRMWARE}, blocking=True
    )


async def _press_restart(hass: HomeAssistant) -> None:
    await hass.services.async_call(
        "button", "press", {"entity_id": RESTART}, blocking=True
    )


async def test_installing_an_update_shows_its_progress_to_the_end(
    hass: HomeAssistant, loaded_entry: MockConfigEntry, robot: SimulatedRobot
) -> None:
    waiting = hass.states.get(FIRMWARE)
    assert waiting.state == "on"
    assert waiting.attributes["latest_version"] == "v200.1"
    assert waiting.attributes["in_progress"] is False

    await _install(hass)

    assert robot.received("update_command") == [b"\x0a\x00"]
    state = hass.states.get(FIRMWARE)
    assert state.attributes["in_progress"] is True
    robot.set_property("update_state", update_progress(200, 50))
    await _until(
        hass,
        lambda: hass.states.get(FIRMWARE).attributes["update_percentage"] == 25,
    )
    # The robot names the release only while it waits.
    assert hass.states.get(FIRMWARE).attributes["latest_version"] == "v200.1"

    # A robot that stops answering while it restarts keeps the progress shown.
    robot.unsupported.add("update_state")
    await asyncio.sleep(0.2)
    assert hass.states.get(FIRMWARE).attributes["in_progress"] is True

    robot.unsupported.clear()
    robot.set_property("update_state", UPDATE_IDLE)
    await _until(hass, lambda: hass.states.get(FIRMWARE).state == "off")
    assert hass.states.get(FIRMWARE).attributes["in_progress"] is False


async def test_a_failed_update_can_be_installed_again(
    hass: HomeAssistant, loaded_entry: MockConfigEntry, robot: SimulatedRobot
) -> None:
    robot.set_property("update_state", UPDATE_FAILED)
    await loaded_entry.runtime_data.session.heartbeat.async_request_full_refresh()
    state = hass.states.get(FIRMWARE)
    assert state.state == "on"
    assert state.attributes["latest_version"] == "v200.1"

    await _install(hass)
    assert hass.states.get(FIRMWARE).attributes["in_progress"] is True


async def test_an_update_the_robot_does_not_start_is_reported(
    hass: HomeAssistant, loaded_entry: MockConfigEntry, robot: SimulatedRobot
) -> None:
    robot.care.ignore = True
    with pytest.raises(HomeAssistantError) as refused:
        await _install(hass)
    assert refused.value.translation_key == "robot_command_unconfirmed"
    # It is sent once, whatever the robot shows.
    assert len(robot.received("update_command")) == 1


async def test_restart(
    hass: HomeAssistant, loaded_entry: MockConfigEntry, robot: SimulatedRobot
) -> None:
    await _press_restart(hass)
    assert robot.received("reboot_command") == [b"\x0a\x00"]


async def test_a_restart_that_ends_the_link_counts_as_one(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    simulator: RunningSimulator,
) -> None:
    real = robot.apply_command

    def apply_command(channel: str, payload: bytes) -> None:
        real(channel, payload)
        robot.state_codes = ()
        robot.unsupported.add("kabuki_state")

    robot.apply_command = apply_command
    await _press_restart(hass)
    assert len(robot.received("reboot_command")) == 1


async def test_a_robot_parked_by_go_to_room_can_restart(
    hass: HomeAssistant, loaded_entry: MockConfigEntry, robot: SimulatedRobot
) -> None:
    """The robot waits where Go to room left it, and still reports that drive."""
    robot.state_codes = (104, 109, 212)
    robot._refresh_state()
    await _press_restart(hass)
    assert robot.received("reboot_command") == [b"\x0a\x00"]


async def test_a_restart_the_robot_ignores_is_reported(
    hass: HomeAssistant, loaded_entry: MockConfigEntry, robot: SimulatedRobot
) -> None:
    robot.care.ignore = True
    with pytest.raises(HomeAssistantError) as refused:
        await _press_restart(hass)
    assert refused.value.translation_key == "robot_command_unconfirmed"


async def _assert_both_refused(hass: HomeAssistant, robot: SimulatedRobot) -> None:
    for command in (_install, _press_restart):
        with pytest.raises(HomeAssistantError) as refused:
            await command(hass)
        assert refused.value.translation_key == "robot_busy"
    assert robot.received("update_command") == []
    assert robot.received("reboot_command") == []


@pytest.mark.parametrize("codes", [(101, 119), (107, 120, 302), (103,), (104,), (200,)])
async def test_a_busy_robot_is_not_interrupted(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    codes: tuple[int, ...],
) -> None:
    robot.state_codes = codes
    robot._refresh_state()
    await _assert_both_refused(hass, robot)


async def test_a_plan_between_rooms_is_not_interrupted(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    control = loaded_entry.runtime_data.cleaning_plans.control
    monkeypatch.setattr(type(control), "has_managed_task", lambda *_: True)
    assert robot.phase is Phase.DOCKED
    await _assert_both_refused(hass, robot)


async def test_a_photo_trip_between_stops_is_not_interrupted(
    hass: HomeAssistant, loaded_entry: MockConfigEntry, robot: SimulatedRobot
) -> None:
    loaded_entry.runtime_data.photo_tours.active.set(True)
    assert robot.phase is Phase.DOCKED
    await _assert_both_refused(hass, robot)


@pytest.mark.parametrize("updater", [update_progress(200, 50), b"\x12\x00"])
async def test_a_restart_waits_for_a_working_updater(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    updater: bytes,
) -> None:
    robot.set_property("update_state", updater)
    with pytest.raises(HomeAssistantError) as refused:
        await _press_restart(hass)
    assert refused.value.translation_key == "robot_busy"
    assert robot.received("reboot_command") == []


async def test_a_command_that_never_left_reports_its_own_failure(
    hass: HomeAssistant, loaded_entry: MockConfigEntry, robot: SimulatedRobot
) -> None:
    robot.unsupported.add("kabuki_state")
    with pytest.raises(HomeAssistantError) as refused:
        await _press_restart(hass)
    assert refused.value.translation_key == "robot_command_unconfirmed"
    assert robot.received("reboot_command") == []


async def test_holiday_music_follows_the_season(
    hass: HomeAssistant, loaded_entry: MockConfigEntry, robot: SimulatedRobot
) -> None:
    assert hass.states.get(MUSIC) is None

    robot.care.holiday = True
    robot._refresh_state()
    await _until(hass, lambda: hass.states.get(MUSIC) is not None)
    state = hass.states.get(MUSIC)
    assert state.state == "off"
    assert state.attributes["options"] == [
        "off",
        "oh_hanukkah",
        "deck_the_halls",
        "jingle_bells",
    ]

    for option in ("jingle_bells", "off"):
        await hass.services.async_call(
            "select",
            "select_option",
            {"entity_id": MUSIC, "option": option},
            blocking=True,
        )
        assert hass.states.get(MUSIC).state == option
    assert robot.received("jukebox_command") == [b"\x08\x02", b""]

    # The app plays another one, after news from the robot that leaves the season on.
    robot.battery = 0.5
    robot._refresh_state()
    await poll(hass, loaded_entry, robot)
    robot.set_collection("jukebox_state", [(b"", b"\x08\x01")])
    await _until(hass, lambda: hass.states.get(MUSIC).state == "deck_the_halls")

    # Any other report of that season leaves the songs being read as they are.
    robot.battery = 0.41
    robot._refresh_state()
    await _until(
        hass,
        lambda: (
            loaded_entry.runtime_data.session.state.value.operational.battery_percentage
            == 41
        ),
    )
    assert hass.states.get(MUSIC).state != "unavailable"

    robot.care.holiday = False
    robot._refresh_state()
    await _until(hass, lambda: hass.states.get(MUSIC).state == "unavailable")

    # It stays, with its settings, for the next season.
    assert await hass.config_entries.async_reload(loaded_entry.entry_id)
    await hass.async_block_till_done()
    assert hass.states.get(MUSIC).state == "unavailable"


async def _ask(
    hass: HomeAssistant,
    entry: MockConfigEntry,
    robot: SimulatedRobot,
    question: int | None,
) -> list[str]:
    """Let the robot ask and be sampled; return the brush roll Repairs."""
    robot.care.question = question
    robot._refresh_state()
    await poll(hass, entry, robot)
    return _questions(hass)


def _questions(hass: HomeAssistant) -> list[str]:
    return [
        issue.translation_key
        for (domain, _), issue in ir.async_get(hass).issues.items()
        if domain == DOMAIN and str(issue.translation_key).startswith("brush_roll")
    ]


async def _open(hass: HomeAssistant, entry: MockConfigEntry, question: str):
    assert await async_setup_component(hass, REPAIRS, {})
    await hass.async_block_till_done()
    manager = repairs_flows(hass)
    flow = await manager.async_init(
        DOMAIN, data={"issue_id": f"brush_roll_{question}_{entry.entry_id}"}
    )
    return manager, flow


async def test_the_brush_roll_questions_are_repairs_until_answered(
    hass: HomeAssistant, loaded_entry: MockConfigEntry, robot: SimulatedRobot
) -> None:
    assert await _ask(hass, loaded_entry, robot, 1) == ["brush_roll_clean"]

    manager, flow = await _open(hass, loaded_entry, "clean")
    assert flow["step_id"] == "confirm"
    assert flow["description_placeholders"]["name"] == "Simulated Matic"
    done = await manager.async_configure(flow["flow_id"], {})
    assert done["type"] is FlowResultType.CREATE_ENTRY
    assert robot.received("sweeper_maintenance_command") == [b"\x0a\x00"]

    # The robot now asks how the brush roll was.
    await poll(hass, loaded_entry, robot)
    assert _questions(hass) == ["brush_roll_feedback"]


@pytest.mark.parametrize(
    ("answer", "payload"),
    [
        ("just_right", b"\x12\x02\x0a\x00"),
        ("too_late", b"\x12\x02\x12\x00"),
        ("too_soon", b"\x12\x02\x1a\x00"),
    ],
)
async def test_each_brush_roll_answer(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    robot: SimulatedRobot,
    answer: str,
    payload: bytes,
) -> None:
    assert await _ask(hass, loaded_entry, robot, 2) == ["brush_roll_feedback"]
    manager, flow = await _open(hass, loaded_entry, "feedback")
    assert flow["menu_options"] == ["just_right", "too_late", "too_soon"]

    done = await manager.async_configure(flow["flow_id"], {"next_step_id": answer})

    assert done["type"] is FlowResultType.CREATE_ENTRY
    assert robot.received("sweeper_maintenance_command") == [payload]
    await poll(hass, loaded_entry, robot)
    assert _questions(hass) == []


async def test_a_question_answered_in_the_app_is_withdrawn(
    hass: HomeAssistant, loaded_entry: MockConfigEntry, robot: SimulatedRobot
) -> None:
    assert await _ask(hass, loaded_entry, robot, 2) == ["brush_roll_feedback"]
    manager, flow = await _open(hass, loaded_entry, "feedback")
    assert await _ask(hass, loaded_entry, robot, None) == []

    # Answering the dialog that was still open sends nothing.
    done = await manager.async_configure(
        flow["flow_id"], {"next_step_id": "just_right"}
    )
    assert done["type"] is FlowResultType.CREATE_ENTRY
    assert robot.received("sweeper_maintenance_command") == []


async def test_an_answer_the_robot_does_not_take_keeps_the_question(
    hass: HomeAssistant, loaded_entry: MockConfigEntry, robot: SimulatedRobot
) -> None:
    await _ask(hass, loaded_entry, robot, 1)
    robot.care.ignore = True
    manager, flow = await _open(hass, loaded_entry, "clean")
    refused = await manager.async_configure(flow["flow_id"], {})
    assert (refused["type"], refused["reason"]) == (FlowResultType.ABORT, "unconfirmed")
    assert _questions(hass) == ["brush_roll_clean"]

    manager, flow = await _open(hass, loaded_entry, "clean")
    assert await hass.config_entries.async_unload(loaded_entry.entry_id)
    refused = await manager.async_configure(flow["flow_id"], {})
    assert refused["reason"] == "robot_unavailable"
