"""Cords, cloth and pet waste on the robot's map: items, rooms and what is news."""

from __future__ import annotations

from collections.abc import AsyncIterator
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import numpy as np
import pytest
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import device_registry as dr
from pytest_homeassistant.common import MockConfigEntry, async_capture_events

from custom_components.matic_robot.area_views import _project_areas
from custom_components.matic_robot.client import (
    FloorPlan,
    Room,
    SlamSemanticTile,
    mission_token,
)
from custom_components.matic_robot.const import DOMAIN, EVENT_HAZARD_DETECTED
from custom_components.matic_robot.floor_hazards import (
    SQUARE_CELLS,
    HazardCluster,
    find_hazards,
    hazard_rooms,
)
from custom_components.matic_robot.floor_types import SemanticKind
from custom_components.matic_robot.hazard_sensor import MaticFloorHazardsSensor
from custom_components.matic_robot.hazard_tracker import HazardTracker
from custom_components.matic_robot.stores import Store
from custom_components.matic_robot.workspace_socket import WorkspaceSocket
from tests import runtime_fakes

MISSION = mission_token(7)
KITCHEN = Room("kitchen", "Kitchen", "kitchen", b"", ((0, 0), (2, 0), (2, 2), (0, 2)))
STUDY = Room("study", "Study", "study", b"", ((2, 0), (4, 0), (4, 2), (2, 2)))
# A room the map names but has no outline for.
CLOSET = Room("closet", "Closet", "closet", b"", ((5, 5), (6, 6)))
FLOOR = FloorPlan(7, "partition", b"", (CLOSET, KITCHEN, STUDY))
PAGES = {(0, 0), (1, 0)}
SERIAL = "synthetic-serial"


def _page(
    marks: dict[tuple[slice, slice], SemanticKind],
    *,
    page_x: int = 0,
    mission: str = MISSION,
) -> SlamSemanticTile:
    """Build a page of hard floor; each mark is rows, then columns."""
    cells = np.full((32, 32), SemanticKind.HARD_FLOOR, dtype=np.uint8)
    for where, kind in marks.items():
        cells[where] = kind
    return SlamSemanticTile(page_x, 0, mission, cells.T.tobytes())


def _item(kind: Any = "cord", x: int = 10, y: int = 10, cells: int = 20) -> Any:
    return HazardCluster(kind, cells, (x, y), _squares(x - 2, y - 2, x + 2, y + 2))


def _squares(left: int, top: int, right: int, bottom: int) -> Any:
    columns = range(left // SQUARE_CELLS, right // SQUARE_CELLS + 1)
    rows = range(top // SQUARE_CELLS, bottom // SQUARE_CELLS + 1)
    return tuple((x, y) for x in columns for y in rows)


def test_marks_become_items_across_page_edges_most_urgent_first() -> None:
    found = find_hazards(
        [
            _page(
                {
                    (slice(4, 6), slice(20, 32)): SemanticKind.WIRE,
                    (slice(20, 24), slice(0, 4)): SemanticKind.CLOTH,
                    (slice(28, 30), slice(28, 30)): SemanticKind.PET_WASTE,
                    # A speck, and a mirror, which is no clutter.
                    (slice(12, 13), slice(0, 3)): SemanticKind.CLOTH,
                    (slice(16, 18), slice(0, 8)): SemanticKind.MIRROR,
                }
            ),
            # Two empty cells break the cable, which is still one item.
            _page({(slice(4, 6), slice(2, 6)): SemanticKind.WIRE}, page_x=1),
            _page({(slice(0, 9), slice(0, 9)): SemanticKind.WIRE}, mission="other"),
        ],
        mission=MISSION,
    )
    assert [(item.kind, item.cells) for item in found] == [
        ("pet_waste", 4),
        ("cord", 32),
        ("cloth", 16),
    ]
    assert found[1].squares == ((2, 0), (3, 0), (4, 0))
    # The point is on the item, not merely in its middle.
    assert found[1].center[0] in range(20, 32)
    assert found[1].center[1] in (4, 5)


def test_a_floor_class_someone_chose_hides_the_mark_under_it() -> None:
    marked = _page({(slice(4, 8), slice(4, 8)): SemanticKind.CLOTH})
    carpet = SlamSemanticTile(0, 0, MISSION, bytes([SemanticKind.CARPET]) * 1024)
    assert len(find_hazards([marked], mission=MISSION)) == 1
    assert find_hazards([marked], [carpet], mission=MISSION) == ()


def test_a_class_that_covers_the_floor_is_not_clutter() -> None:
    page = _page(
        {
            (slice(0, 16), slice(0, 32)): SemanticKind.WIRE,
            (slice(24, 26), slice(0, 2)): SemanticKind.CLOTH,
        }
    )
    with patch("custom_components.matic_robot.floor_hazards.MAX_HAZARD_CELLS", 100):
        found = find_hazards([page], mission=MISSION)
    assert [item.kind for item in found] == ["cloth"]


@pytest.mark.parametrize(
    ("point", "room_id"),
    [
        ((1, 1), "kitchen"),
        ((3, 1), "study"),
        # Along the wall, just outside the outline, and past a corner.
        ((1, -0.2), "kitchen"),
        ((4.1, 2.1), "study"),
        ((1, -0.4), None),
        ((5.5, 5.5), None),
    ],
)
def test_an_item_is_in_the_room_it_lies_in_or_beside(
    point: tuple[float, float], room_id: str | None
) -> None:
    names = {"kitchen": "Kitchen", "study": "Study", None: None}
    assert hazard_rooms(FLOOR, [point]) == [(room_id, names[room_id])]


def test_an_outline_that_repeats_a_corner_still_has_an_inside() -> None:
    corners = (*KITCHEN.boundary, KITCHEN.boundary[0])
    room = Room("kitchen", "Kitchen", "kitchen", b"", corners)
    point = [(1, 1)]
    floor = FloorPlan(7, "p", b"", (room,))
    assert hazard_rooms(floor, point) == [("kitchen", "Kitchen")]
    assert hazard_rooms(FloorPlan(7, "p", b"", ()), point) == [(None, None)]


def test_an_item_is_measured_only_against_rooms_it_could_be_in() -> None:
    measure = "custom_components.matic_robot.floor_hazards._distance"
    with patch(measure, return_value=0.0) as distance:
        hazard_rooms(FLOOR, [(0.5, 1), (3.5, 1), (2, 1), (9, 9)])
    outlines = [call.args[1] for call in distance.call_args_list]
    # The third is on the wall between them, and the last is far from both.
    kitchen, study = KITCHEN.boundary, STUDY.boundary
    assert outlines == [kitchen, study, kitchen, study]


@pytest.fixture
def entry(hass: HomeAssistant) -> MockConfigEntry:
    entry = MockConfigEntry(domain=DOMAIN, data={})
    entry.add_to_hass(hass)
    return entry


@pytest.fixture
def tracker(hass: HomeAssistant, entry: MockConfigEntry) -> HazardTracker:
    return HazardTracker(hass, entry.entry_id, SERIAL)


async def _observe(tracker: HazardTracker, *items: Any, pages: Any = PAGES) -> None:
    await tracker.async_observe("map", FLOOR, pages, items)


async def test_only_what_a_later_read_adds_is_news(
    hass: HomeAssistant, entry: MockConfigEntry, tracker: HazardTracker
) -> None:
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={(DOMAIN, SERIAL)}
    )
    events = async_capture_events(hass, EVENT_HAZARD_DETECTED)
    changed = MagicMock()
    remove = tracker.async_add_listener(changed)
    assert tracker.on_map("map") is None
    assert tracker.on_map(None) is None

    await _observe(tracker, _item(x=10))
    assert len(tracker.on_map("map")) == 1
    changed.assert_called_once_with()

    # Two more cords and a sock in the kitchen; one speck is not enough.
    await _observe(
        tracker,
        _item("pet_waste", x=10, cells=4),
        _item(x=12),
        _item(x=40),
        _item(x=60),
        _item("cloth", x=20, y=30, cells=9),
    )
    await hass.async_block_till_done()
    assert [event.data for event in events] == [
        {
            "entry_id": entry.entry_id,
            "device_id": device.id,
            "kind": kind,
            "room_id": "kitchen",
            "room": "Kitchen",
            "count": count,
        }
        for kind, count in (("pet_waste", 1), ("cord", 2))
    ]
    assert len(tracker.on_map("map")) == 4

    # The same read again changes nothing, and a removed listener hears nothing.
    changed.reset_mock()
    remove()
    await _observe(tracker, *(_item(x=x) for x in (12, 40, 60)))
    changed.assert_not_called()
    assert [item.center[0] for item in tracker.on_map("map")] == [12, 40, 60]


async def test_an_unchanged_read_tells_nobody(tracker: HazardTracker) -> None:
    await _observe(tracker, _item())
    changed = MagicMock()
    tracker.async_add_listener(changed)
    await _observe(tracker, _item())
    changed.assert_not_called()


async def test_floor_read_for_the_first_time_is_listed_without_an_event(
    hass: HomeAssistant, tracker: HazardTracker
) -> None:
    events = async_capture_events(hass, EVENT_HAZARD_DETECTED)
    await _observe(tracker, pages={(0, 0)})
    await _observe(tracker, _item(x=40))
    await hass.async_block_till_done()
    assert events == []
    assert len(tracker.on_map("map")) == 1


async def test_a_read_without_a_page_says_nothing(tracker: HazardTracker) -> None:
    await _observe(tracker, pages=())
    assert tracker.on_map("map") is None


async def test_a_read_that_missed_a_page_keeps_the_items_on_it(
    tracker: HazardTracker,
) -> None:
    await _observe(tracker, _item(x=10), _item(x=40))
    await _observe(tracker, pages={(0, 0)})
    (kept,) = tracker.on_map("map")
    assert kept.center == (40, 10)


async def test_an_item_keeps_its_id_as_its_outline_changes(
    hass: HomeAssistant, tracker: HazardTracker
) -> None:
    events = async_capture_events(hass, EVENT_HAZARD_DETECTED)
    await _observe(tracker, _item(x=10), _item(x=24))
    first, second = tracker.on_map("map")
    # The robot calls it cloth now, and it grew into the one beside it.
    grown = HazardCluster("cloth", 60, (17, 10), _squares(8, 8, 26, 12))
    await _observe(tracker, grown)
    (merged,) = tracker.on_map("map")
    assert merged.hazard_id in {first.hazard_id, second.hazard_id}
    assert (merged.kind, merged.found_at) == ("cloth", first.found_at)

    # It comes apart again: the second part is as old as the whole.
    await _observe(tracker, _item(x=10), _item(x=24))
    parts = tracker.on_map("map")
    assert parts[0].hazard_id == merged.hazard_id != parts[1].hazard_id
    assert {part.found_at for part in parts} == {first.found_at}
    await hass.async_block_till_done()
    assert events == []


async def test_a_sock_in_the_loop_of_a_long_cable_is_news(
    hass: HomeAssistant, tracker: HazardTracker
) -> None:
    events = async_capture_events(hass, EVENT_HAZARD_DETECTED)
    corner = [(x, 0) for x in range(8)] + [(7, y) for y in range(1, 4)]
    cable = HazardCluster("cord", 200, (30, 4), tuple(sorted(corner)))
    await _observe(tracker, cable)
    await _observe(tracker, cable, _item("cloth", x=20, y=26))
    await hass.async_block_till_done()
    assert [event.data["kind"] for event in events] == ["cloth"]
    assert len(tracker.on_map("map")) == 2


async def test_a_new_item_beside_a_known_one_is_news(
    hass: HomeAssistant, tracker: HazardTracker
) -> None:
    events = async_capture_events(hass, EVENT_HAZARD_DETECTED)
    await _observe(tracker, _item(x=11))
    (known,) = tracker.on_map("map")
    # The new one is larger, so the read lists it first.
    await _observe(tracker, _item(x=19, cells=60), _item(x=11))
    await hass.async_block_till_done()
    assert [event.data["count"] for event in events] == [1]
    assert tracker.on_map("map")[1] == known

    # Both moved a little: neither is new.
    ids = {item.hazard_id for item in tracker.on_map("map")}
    await _observe(tracker, _item(x=11, y=18), _item(x=19, y=18))
    await hass.async_block_till_done()
    assert {item.hazard_id for item in tracker.on_map("map")} == ids
    assert len(events) == 1


async def test_an_item_goes_once_the_robot_sees_a_clear_floor(
    hass: HomeAssistant, entry: MockConfigEntry, tracker: HazardTracker
) -> None:
    events = async_capture_events(hass, EVENT_HAZARD_DETECTED)
    await _observe(tracker, _item(), _item(x=50))
    restarted = HazardTracker(hass, entry.entry_id, SERIAL)
    await restarted.async_load()
    assert restarted.on_map("map") == tracker.on_map("map")

    await _observe(restarted, _item(x=50))
    assert [item.center[0] for item in restarted.on_map("map")] == [50]
    # A cord there after that is a new one.
    await _observe(restarted, _item(), _item(x=50))
    await hass.async_block_till_done()
    assert len(restarted.on_map("map")) == 2
    assert [event.data["count"] for event in events] == [1]
    assert events[0].data["device_id"] is None

    await restarted.async_remove()
    await tracker.async_load()
    assert tracker.on_map("map") is None


async def test_a_failed_save_still_alerts(
    hass: HomeAssistant, tracker: HazardTracker, caplog: pytest.LogCaptureFixture
) -> None:
    events = async_capture_events(hass, EVENT_HAZARD_DETECTED)
    await _observe(tracker)
    with patch.object(
        tracker._store, "async_save", side_effect=HomeAssistantError("disk full")
    ):
        await _observe(tracker, _item())
    await hass.async_block_till_done()
    assert len(events) == 1
    assert "Could not save the items on the floor" in caplog.text
    assert len(tracker.on_map("map")) == 1


async def test_the_oldest_map_is_forgotten_past_the_limit(
    tracker: HazardTracker,
) -> None:
    for number in range(9):
        await tracker.async_observe(f"map {number}", FLOOR, PAGES, ())
    assert tracker.on_map("map 0") is None
    assert tracker.on_map("map 1") == ()


@pytest.mark.parametrize(
    "stored",
    [
        ["not a mapping"],
        {"maps": ["not a mapping"]},
        {"maps": {"map": {"pages": []}}},
        {"maps": {"map": {"pages": [[0, 0]], "hazards": [{"kind": "toy"}]}}},
    ],
)
async def test_storage_this_version_cannot_read_starts_over(
    tracker: HazardTracker, stored: Any
) -> None:
    with patch.object(tracker._store, "async_load", AsyncMock(return_value=stored)):
        await tracker.async_load()
    assert tracker.on_map("map") is None


class _MapStore:
    """The live map: which one the robot is on, and who hears of each tile."""

    def __init__(self) -> None:
        self.key: str | None = "map"
        self.listeners: list[Any] = []

    def async_add_listener(self, listener: Any) -> Any:
        self.listeners.append(listener)
        return lambda: self.listeners.remove(listener)

    def tile(self) -> None:
        for listener in tuple(self.listeners):
            listener()


@pytest.fixture
async def sensor(tracker: HazardTracker) -> AsyncIterator[Any]:
    """The sensor as Home Assistant adds it, counting the states it writes."""
    runtime = SimpleNamespace(
        hazards=tracker,
        slam_map=_MapStore(),
        session=SimpleNamespace(floor=Store(FLOOR), error=Store(None)),
    )
    sensor: Any = object.__new__(MaticFloorHazardsSensor)
    sensor._config_entry = SimpleNamespace(runtime_data=runtime)
    sensor.session = runtime.session
    sensor.async_write_ha_state = MagicMock()
    with patch(
        "custom_components.matic_robot.hazard_sensor.map_session_key",
        side_effect=lambda runtime: runtime.slam_map.key,
    ):
        await sensor.async_added_to_hass()
        yield sensor


async def test_the_sensor_counts_items_by_kind_and_room(
    sensor: Any, tracker: HazardTracker
) -> None:
    assert sensor.native_value is None
    assert sensor.extra_state_attributes == {"hazards": []}
    await _observe(tracker, _item(x=10), _item(x=50), _item("cloth", y=500))
    sensor.async_write_ha_state.assert_called_once_with()
    assert sensor.native_value == 3
    # Nothing here says where in the room it lies.
    assert sensor.extra_state_attributes == {
        "hazards": [
            {"kind": "cord", "room_id": "kitchen", "room": "Kitchen", "count": 2},
            {"kind": "cloth", "room_id": None, "room": None, "count": 1},
        ]
    }
    sensor.session.floor.set(FloorPlan(7, "partition", b"", (STUDY,)))
    rooms = [item["room"] for item in sensor.extra_state_attributes["hazards"]]
    assert rooms == [None, None]
    sensor.session.floor.set(None)
    assert sensor.extra_state_attributes == {"hazards": []}


async def test_the_tiles_of_a_clean_cost_the_sensor_nothing(
    sensor: Any, tracker: HazardTracker
) -> None:
    await _observe(tracker, _item(x=10))
    sensor.async_write_ha_state.reset_mock()
    live_map = sensor._config_entry.runtime_data.slam_map
    count = "custom_components.matic_robot.hazard_sensor.count_by_room"
    with patch(count) as count_by_room:
        for _ in range(100):
            live_map.tile()
    count_by_room.assert_not_called()
    sensor.async_write_ha_state.assert_not_called()

    # Another floor's map has not been read yet.
    live_map.key = "upstairs"
    live_map.tile()
    sensor.async_write_ha_state.assert_called_once_with()
    assert sensor.native_value is None
    live_map.key = "map"
    live_map.tile()
    assert sensor.native_value == 1


async def test_matic_map_gets_each_item_with_its_point(tracker: HazardTracker) -> None:
    await _observe(tracker, _item(x=10))
    (item,) = tracker.on_map("map")
    floor = FloorPlan(7, "partition", b"", (KITCHEN, STUDY))
    assert _project_areas("entry", floor, {}, (), (item,))["hazards"] == [
        {
            "id": item.hazard_id,
            "kind": "cord",
            "x": 0.158,
            "y": 0.158,
            "room_id": "kitchen",
            "room": "Kitchen",
            "found_at": item.found_at,
        }
    ]


def test_a_change_to_the_items_redraws_the_map() -> None:
    runtime = runtime_fakes.runtime()
    entry = SimpleNamespace(
        entry_id="entry-a",
        state=ConfigEntryState.LOADED,
        runtime_data=runtime,
        async_on_state_change=lambda _callback: lambda: None,
        async_on_unload=lambda _callback: None,
    )
    hass: Any = SimpleNamespace(
        config_entries=SimpleNamespace(async_entries=lambda _domain: [entry]),
        data={},
        bus=MagicMock(),
    )
    manager = WorkspaceSocket(hass)
    connection = MagicMock(subscriptions={}, user=SimpleNamespace(is_admin=True))
    manager.track_entry(entry)
    manager.subscribe(connection, "entry-a", 1)

    runtime.hazards.publish()

    event = connection.send_event.call_args.args[1]["invalidation"]
    assert event["resources"] == ["areas"]
