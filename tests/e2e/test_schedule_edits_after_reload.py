"""An unconfirmed edit of the robot's schedules is still known after a reload."""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.matic_robot.client import MaticError, schedule_edits

from .hermes_sim import SimulatedRobot
from .test_schedule_edits import (  # noqa: F401
    NEW_REFILL,
    _edit,
    _listed,
    _named,
    api,
    quick_readback,
    robot,
)

pytestmark = pytest.mark.usefixtures("frontend", "quick_readback")
UNCONFIRMED = (504, {"error": "schedule_unconfirmed"})
REFILLS = "edit_sink_summon_schedule"


async def _reload(hass: HomeAssistant, entry: MockConfigEntry, api: Any) -> None:  # noqa: F811
    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    async with asyncio.timeout(20):
        while (await api("GET"))[0] != 200:  # noqa: ASYNC110 - the link comes back by itself
            await asyncio.sleep(0.1)


async def test_adding_again_after_a_reload_does_not_make_two(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    api: Any,  # noqa: F811
    robot: SimulatedRobot,  # noqa: F811
    loaded_entry: MockConfigEntry,
) -> None:
    robot.save_sink(b"\x0a\x00")
    robot.ignore_schedule_edits = True
    assert await api("POST", NEW_REFILL) == UNCONFIRMED
    await _reload(hass, loaded_entry, api)

    robot.ignore_schedule_edits = False
    assert await api("POST", NEW_REFILL) == (204, None)
    pending = hass_storage[f"matic_robot.schedule_edits.{loaded_entry.entry_id}"]
    assert pending["data"] == {"new": {}, "flips": {}}
    # The robot takes the first one late.
    robot.apply_command(REFILLS, robot.received(REFILLS)[0])
    assert len(await _listed(api, "refill")) == 1

    # The next one is its own schedule, after another reload too.
    await _reload(hass, loaded_entry, api)
    assert await api("POST", {**NEW_REFILL, "minute": 500}) == (204, None)
    assert [row["minute"] for row in await _listed(api, "refill")] == [450, 500]


async def test_switching_off_again_after_a_reload_does_not_switch_it_on(
    hass: HomeAssistant,
    api: Any,  # noqa: F811
    robot: SimulatedRobot,  # noqa: F811
    loaded_entry: MockConfigEntry,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    robot.ignore_schedule_edits = True
    off = _edit(await _named(api, "Morning"), enabled=False)
    assert await api("PUT", off) == UNCONFIRMED
    await _reload(hass, loaded_entry, api)

    assert await api("PUT", off) == UNCONFIRMED
    (sent,) = robot.received("edit_schedule")
    robot.ignore_schedule_edits = False
    robot.apply_command("edit_schedule", sent)
    assert (await _named(api, "Morning"))["enabled"] is False

    # Not even a clock that was wrong at the time holds a schedule for good.
    robot.ignore_schedule_edits = True
    real = schedule_edits.time
    monkeypatch.setattr(schedule_edits, "time", lambda: real() + 86_400)
    on = _edit(await _named(api, "Morning"), enabled=True)
    assert await api("PUT", on) == UNCONFIRMED
    monkeypatch.setattr(schedule_edits, "time", real)
    robot.ignore_schedule_edits = False
    assert await api("PUT", on) == (204, None)
    assert (await _named(api, "Morning"))["enabled"] is True


async def test_a_switch_that_was_never_sent_holds_nothing(
    hass: HomeAssistant,
    api: Any,  # noqa: F811
    robot: SimulatedRobot,  # noqa: F811
    loaded_entry: MockConfigEntry,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    off = _edit(await _named(api, "Morning"), enabled=False)
    connection = loaded_entry.runtime_data.client._connection
    with monkeypatch.context() as patched:
        patched.setattr(
            connection,
            "_async_send_channel_payload",
            _refuse,
        )
        assert (await api("PUT", off))[0] == 503
    # Nor after a reload.
    await _reload(hass, loaded_entry, api)
    assert await api("PUT", off) == (204, None)
    assert len(robot.received("edit_schedule")) == 1


async def _refuse(*_args: Any, **_kwargs: Any) -> None:
    raise MaticError("No link")


async def test_removing_the_robot_erases_its_unconfirmed_edits(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    api: Any,  # noqa: F811
    robot: SimulatedRobot,  # noqa: F811
    loaded_entry: MockConfigEntry,
) -> None:
    robot.ignore_schedule_edits = True
    off = _edit(await _named(api, "Morning"), enabled=False)
    assert await api("PUT", off) == UNCONFIRMED
    stored = f"matic_robot.schedule_edits.{loaded_entry.entry_id}"
    assert stored in hass_storage
    assert await hass.config_entries.async_remove(loaded_entry.entry_id)
    assert stored not in hass_storage
