"""Rooms the Matic app re-created, renamed or removed.

tests/e2e/test_recreated_rooms.py runs the whole path against the simulated
robot; these cover the branches it does not reach.
"""

from __future__ import annotations

from dataclasses import replace
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers import area_registry as ar
from homeassistant.helpers import entity_registry as er

from custom_components.matic_robot.client import FloorPlan, Room
from custom_components.matic_robot.plan_model import (
    CadenceBindingError,
    CadenceRoomBusyError,
)
from custom_components.matic_robot.plan_room_relink import PlanRoomRelinker
from custom_components.matic_robot.room_identity import recreated_rooms
from custom_components.matic_robot.vacuum_catalog import FloorSegmentCatalog

SAVE = "custom_components.matic_robot.plan_room_relink.async_save_plan_room_links"


def _floor(partition: str = "home", **rooms: str) -> FloorPlan:
    return FloorPlan(
        1,
        partition,
        partition.encode(),
        tuple(
            Room(room_id, name, room_id, room_id.encode(), ())
            for room_id, name in rooms.items()
        ),
    )


def test_a_match_needs_one_removed_and_one_new_room_of_that_name() -> None:
    live = {"k2": "Kitchen", "d1": "Den", "d2": "den", "s1": "Study"}

    assert recreated_rooms({"k1": "KITCHEN", "x": None}, live, ()) == {"k1": "k2"}
    assert recreated_rooms({"k1": "Kitchen", "k0": "kitchen"}, live, ()) == {}
    assert recreated_rooms({"d0": "Den"}, live, ()) == {}
    assert recreated_rooms({"s0": "Study"}, live, {"s1"}) == {}


class _Mapped:
    """A registered vacuum whose rooms the user mapped to Areas."""

    def __init__(self, hass: Any, floor: FloorPlan) -> None:
        self.hass = hass
        self.catalog = FloorSegmentCatalog()
        self.report = MagicMock()
        for name in ("Kitchen", "Study", "Pantry"):
            ar.async_get(hass).async_create(name)
        self.entity_id = (
            er.async_get(hass)
            .async_get_or_create("vacuum", "matic_robot", "robot")
            .entity_id
        )
        self.floor = floor

    async def load(self) -> None:
        await self.catalog.async_load(self.hass, "entry", self.entity_id)
        self.show(self.floor)

    def show(self, floor: FloorPlan) -> None:
        self.catalog.reconcile(self.hass, self.entity_id, floor, self.report)
        self.catalog.auto_map(self.hass, self.entity_id, floor)

    @property
    def options(self) -> dict[str, Any]:
        entry = er.async_get(self.hass).async_get(self.entity_id)
        assert entry is not None
        return dict(entry.options["vacuum"])

    @property
    def seen(self) -> list[str]:
        return [segment["id"] for segment in self.options["last_seen_segments"]]


async def test_areas_follow_new_ids_names_and_order(hass) -> None:
    vacuum = _Mapped(hass, _floor(k1="Kitchen", s1="Study"))
    await vacuum.load()

    # New IDs, another order and a new name: none of them needs the user.
    vacuum.show(_floor(s1="Library", k2="Kitchen"))
    assert vacuum.options["area_mapping"] == {"kitchen": ["k2"], "study": ["s1"]}
    assert vacuum.seen == ["s1", "k2"]

    # A room added in the app takes the free Area with its name.
    vacuum.show(_floor(s1="Library", k2="Kitchen", p1="Pantry", k3="Kitchen"))
    assert vacuum.options["area_mapping"] == {
        "kitchen": ["k2"],
        "study": ["s1"],
        "pantry": ["p1"],
    }
    vacuum.report.assert_not_called()


async def test_a_lost_mapped_room_is_reported_until_it_returns(hass) -> None:
    vacuum = _Mapped(hass, _floor(k1="Kitchen", s1="Study"))
    await vacuum.load()

    # A map that is missing an outline proves nothing about the study.
    partial = replace(_floor(k1="Kitchen"), room_inventory_complete=False)
    vacuum.show(partial)
    vacuum.report.assert_not_called()
    assert vacuum.seen == ["k1", "s1"]

    vacuum.show(_floor(k1="Kitchen"))
    vacuum.show(_floor(k1="Kitchen"))
    vacuum.report.assert_called_once()
    assert vacuum.options["area_mapping"] == {"kitchen": ["k1"], "study": ["s1"]}
    assert vacuum.seen == ["k1", "s1"]

    vacuum.show(_floor(k1="Kitchen", s2="Study"))
    vacuum.report.assert_called_once()
    assert vacuum.options["area_mapping"] == {"kitchen": ["k1"], "study": ["s2"]}
    assert vacuum.seen == ["k1", "s2"]


async def test_a_vacuum_without_a_mapping_is_never_reported(hass) -> None:
    vacuum = _Mapped(hass, _floor(a1="Attic"))
    await vacuum.load()

    vacuum.show(_floor(a2="Loft"))

    vacuum.report.assert_not_called()
    assert "area_mapping" not in vacuum.options


async def test_rooms_on_other_floors_are_known_once_loaded(hass) -> None:
    home, shed = _floor(k1="Kitchen"), _floor("shed", w1="Workshop")
    vacuum = _Mapped(hass, home)
    assert vacuum.catalog.rooms_on_other_floors(home) is None
    await vacuum.load()
    vacuum.show(shed)

    assert vacuum.catalog.rooms_on_other_floors(home) == {"w1"}
    assert vacuum.catalog.rooms_on_other_floors(shed) == {"k1"}


class _Plans:
    """One saved plan with a removed kitchen, and the relinker that moves it."""

    def __init__(self, elsewhere: frozenset[str] | None = frozenset()) -> None:
        self.floor = _floor(k2="Kitchen", s1="Study")
        self.plans = {
            "home": {"name": "Home", "rooms": [{"room_id": "k1"}, {"room_id": "s1"}]},
            "study": {"name": "Study", "rooms": [{"room_id": "s1"}]},
        }
        self.tasks: list[Any] = []
        self.map_is_current = True
        self.manager = MagicMock()
        self.manager.catalog.plans.return_value = self.plans
        self.manager.catalog.known_room_names.return_value = {"k1": "Kitchen"}
        self.manager.ledger.active_run_id.return_value = None
        self.entry = SimpleNamespace(
            state=ConfigEntryState.LOADED,
            async_create_background_task=lambda _hass, task, _name: self.tasks.append(
                task
            ),
            runtime_data=SimpleNamespace(
                session=SimpleNamespace(floor=SimpleNamespace(value=self.floor)),
                slam_map=SimpleNamespace(
                    floor_plan_is_current=lambda _floor: self.map_is_current
                ),
                room_catalog=SimpleNamespace(
                    rooms_on_other_floors=lambda _floor: elsewhere
                ),
            ),
        )
        self.refused = MagicMock()
        self.relinker = PlanRoomRelinker(
            MagicMock(), self.entry, self.manager, "serial", self.refused
        )

    def settled_rooms(self) -> list[str]:
        """Return the home plan's rooms as the Repair will judge them."""
        plans = self.relinker.async_settle(self.floor)
        assert plans["study"] is self.plans["study"]
        return [room["room_id"] for room in plans["home"]["rooms"]]

    async def save(self, error: Exception | None = None) -> AsyncMock:
        """Run the one save the relinker started."""
        with patch(SAVE, AsyncMock(side_effect=error)) as save:
            await self.tasks.pop()
        assert not self.tasks
        return save


async def test_a_recreated_plan_room_is_saved_once() -> None:
    plans = _Plans()

    assert plans.settled_rooms() == ["k2", "s1"]
    assert plans.settled_rooms() == ["k2", "s1"]
    save = await plans.save()

    save.assert_awaited_once_with(plans.entry, plans.floor, {"home": {"k1": "k2"}})
    plans.refused.assert_not_called()


@pytest.mark.parametrize("elsewhere", [None, frozenset({"k1"})])
def test_a_room_that_may_be_on_another_floor_is_left_to_the_user(elsewhere) -> None:
    plans = _Plans(elsewhere)

    assert plans.settled_rooms() == ["k1", "s1"]
    assert plans.tasks == []
    assert plans.relinker.async_settle(None) is plans.plans


async def test_a_move_waits_for_the_run_and_the_map() -> None:
    plans = _Plans()
    plans.manager.ledger.active_run_id.return_value = "run"
    assert plans.settled_rooms() == ["k2", "s1"]
    assert plans.tasks == []
    assert not plans.relinker.waiting_for_map
    plans.manager.ledger.active_run_id.return_value = None

    plans.entry.state = ConfigEntryState.SETUP_IN_PROGRESS
    plans.settled_rooms()
    assert plans.relinker.waiting_for_map
    plans.entry.state = ConfigEntryState.LOADED
    plans.map_is_current = False
    plans.settled_rooms()
    assert plans.relinker.waiting_for_map
    assert plans.tasks == []

    plans.map_is_current = True
    plans.settled_rooms()
    assert not plans.relinker.waiting_for_map
    # The map changed during the save: it waits for the next one.
    task = plans.tasks.pop()
    plans.map_is_current = False
    with patch(SAVE, AsyncMock(side_effect=ValueError("map changed"))):
        await task
    assert plans.relinker.waiting_for_map
    plans.refused.assert_not_called()


async def test_a_busy_room_is_tried_again_and_a_refused_move_is_not() -> None:
    plans = _Plans()
    plans.settled_rooms()
    await plans.save(CadenceRoomBusyError("running"))
    plans.refused.assert_not_called()

    assert plans.settled_rooms() == ["k2", "s1"]
    await plans.save(CadenceBindingError("unbound"))
    plans.refused.assert_called_once_with()
    # The Repair now judges the plan as saved, and nothing is retried.
    assert plans.settled_rooms() == ["k1", "s1"]
    assert plans.tasks == []

    # Another map is another chance.
    plans.floor = _floor(k3="Kitchen", s1="Study")
    plans.entry.runtime_data.session.floor.value = plans.floor
    assert plans.settled_rooms() == ["k3", "s1"]
    await plans.save()
