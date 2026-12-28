"""When the robot's floor classes are read for what lies on the floor."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from homeassistant.const import EVENT_HOMEASSISTANT_STARTED
from homeassistant.core import CoreState, HomeAssistant
from homeassistant.helpers.http import KEY_HASS
from pytest_homeassistant.common import MockConfigEntry

from custom_components.matic_robot.client import CannotConnectError
from custom_components.matic_robot.const import DOMAIN
from custom_components.matic_robot.floor_layers import MaticFloorLayersView
from custom_components.matic_robot.floor_types import SemanticKind
from custom_components.matic_robot.frontend import (
    DATA_FLOOR_LAYERS_VIEW,
    track_floor_layers,
)

from .test_floor_types import _blank, _request, _runtime, _semantic_entry


class _Robot:
    """A robot whose state a test changes, with the view that follows it."""

    def __init__(self) -> None:
        cells = _blank()
        cells[4:8, 4:8] = SemanticKind.WIRE
        cells[20:28, 20:28] = SemanticKind.CARPET
        self.pages = (_semantic_entry(cells),)
        self.during_read: Any = lambda: None
        self.runtime = _runtime(read=AsyncMock(side_effect=self._read))
        hass = _request(self.runtime).app[KEY_HASS]
        self.view = MaticFloorLayersView()
        self.view.async_track_entry(
            hass, hass.config_entries.async_get_entry.return_value
        )

    async def _read(self, name: str, limit: int, **_kwargs: Any) -> Any:
        self.during_read()
        return self.pages if name == "map_semantics" else ()

    def becomes(self, *, cleaning: bool = False, returning: bool = False) -> None:
        self.runtime.session.state.value = SimpleNamespace(
            operational=SimpleNamespace(cleaning=cleaning, returning=returning)
        )
        for listener in tuple(self.runtime._listeners):
            listener()

    async def settle(self) -> None:
        if (task := self.view._refreshes["entry"].task) is not None:
            await task

    @property
    def reads(self) -> int:
        """Reads of the map, each of which is two collections."""
        client = self.runtime.client
        return client.async_get_tracked_collection_entries.await_count // 2

    @property
    def compared(self) -> int:
        return self.runtime.hazards.async_observe.await_count


@pytest.fixture
async def robot() -> _Robot:
    robot = _Robot()
    await robot.settle()
    assert (robot.reads, robot.compared) == (1, 1)
    return robot


async def test_the_map_is_read_once_after_each_clean(robot: _Robot) -> None:
    args = robot.runtime.hazards.async_observe.await_args.args
    assert args[1] is robot.runtime.session.floor.value
    assert set(args[2]) == {(0, 0)}
    assert [(item.kind, item.cells) for item in args[3]] == [("cord", 16)]

    for expected in (2, 3):
        robot.becomes(cleaning=True)
        robot.becomes(returning=True)
        await robot.settle()
        assert robot.reads == expected - 1
        robot.becomes()
        await robot.settle()
        robot.becomes()
        await robot.settle()
        assert (robot.reads, robot.compared) == (expected, expected)


async def test_a_read_a_clean_overlapped_is_not_compared(robot: _Robot) -> None:
    robot.becomes(cleaning=True)
    # The next clean starts while the map of the last one is on its way.
    robot.during_read = lambda: robot.becomes(cleaning=True)
    robot.becomes()
    await robot.settle()
    assert (robot.reads, robot.compared) == (2, 1)

    robot.during_read = lambda: None
    robot.becomes()
    await robot.settle()
    assert (robot.reads, robot.compared) == (3, 2)


async def test_a_clean_shorter_than_a_read_is_read_again(robot: _Robot) -> None:
    def come_and_go() -> None:
        robot.during_read = lambda: None
        robot.becomes(cleaning=True)
        robot.becomes()

    robot.becomes(cleaning=True)
    robot.during_read = come_and_go
    robot.becomes()
    await robot.settle()
    assert (robot.reads, robot.compared) == (2, 1)
    # Nothing else has to change for the next read to start.
    await asyncio.sleep(0)
    await robot.settle()
    assert (robot.reads, robot.compared) == (3, 2)


async def test_opening_matic_map_during_a_clean_compares_nothing() -> None:
    robot = _Robot()
    robot.becomes(cleaning=True)
    await robot.settle()
    request = _request(robot.runtime)
    assert (await robot.view.get(request, "entry")).status == 200
    assert robot.compared == 0


async def test_failed_reads_after_a_clean_stop_until_the_next(robot: _Robot) -> None:
    def fail() -> None:
        raise CannotConnectError("down")

    robot.becomes(cleaning=True)
    robot.during_read = fail
    client = robot.runtime.client.async_get_tracked_collection_entries
    client.reset_mock()
    clock = asyncio.get_running_loop().time() + 1e6
    for attempt in range(5):
        with patch(
            "custom_components.matic_robot.floor_layers.monotonic",
            return_value=clock + attempt * 60,
        ):
            robot.becomes()
            await robot.settle()
    assert client.await_count == 3
    assert robot.compared == 1


async def test_a_failed_first_read_is_tried_again() -> None:
    robot = _Robot()
    failures = iter([CannotConnectError("down")])

    def fail_once() -> None:
        for error in failures:
            raise error

    robot.during_read = fail_once
    await robot.settle()
    robot.becomes()
    assert robot.view._refreshes["entry"].task is None
    assert robot.compared == 0

    later = asyncio.get_running_loop().time() + 1e6
    with patch(
        "custom_components.matic_robot.floor_layers.monotonic", return_value=later
    ):
        robot.becomes()
        await robot.settle()
        robot.becomes()
        await robot.settle()
    assert robot.compared == 1
    assert robot.view._refreshes["entry"].task is None


async def test_the_first_read_waits_until_home_assistant_has_started(
    hass: HomeAssistant,
) -> None:
    view = MagicMock()
    hass.data[DATA_FLOOR_LAYERS_VIEW] = view
    entry = MockConfigEntry(domain=DOMAIN)
    hass.set_state(CoreState.starting)
    track_floor_layers(hass, entry)
    view.async_track_entry.assert_not_called()

    hass.set_state(CoreState.running)
    hass.bus.async_fire(EVENT_HOMEASSISTANT_STARTED)
    await hass.async_block_till_done()
    view.async_track_entry.assert_called_once_with(hass, entry)
