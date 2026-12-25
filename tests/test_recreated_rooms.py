"""Rooms the Matic app re-created, renamed or removed.

tests/e2e/test_recreated_rooms.py runs the whole path against the simulated
robot; these cover the branches it does not reach.
"""

from __future__ import annotations

from dataclasses import replace
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers import area_registry as ar
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import issue_registry as ir

from custom_components.matic_robot.client import FloorPlan, Room
from custom_components.matic_robot.plan_model import (
    CadenceBindingError,
    CadenceRoomBusyError,
)
from custom_components.matic_robot.plan_room_relink import PlanRoomRelinker
from custom_components.matic_robot.room_identity import recreated_rooms
from custom_components.matic_robot.room_moves import _MAX_FLOORS, RoomMoves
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


async def test_the_repair_clears_when_the_lost_room_returns_unchanged(hass) -> None:
    """An undone edit restores the saved rooms, which core sees as no change."""
    home = _floor(k1="Kitchen", s1="Study")
    vacuum = _Mapped(hass, home)
    await vacuum.load()
    entry = er.async_get(hass).async_get(vacuum.entity_id)
    issue = ("vacuum", f"segments_changed_{entry.id}")
    vacuum.report.side_effect = lambda: ir.async_create_issue(
        hass,
        *issue,
        is_fixable=False,
        severity=ir.IssueSeverity.WARNING,
        translation_key="segments_changed",
    )

    for _ in range(2):
        vacuum.show(_floor(k1="Kitchen"))
        assert ir.async_get(hass).async_get_issue(*issue) is not None
        # A map with a missing outline does not show that the room is back.
        vacuum.show(replace(_floor(k1="Den"), room_inventory_complete=False))
        assert ir.async_get(hass).async_get_issue(*issue) is not None
        vacuum.show(home)
        assert ir.async_get(hass).async_get_issue(*issue) is None


async def test_a_vacuum_without_a_mapping_is_never_reported(hass) -> None:
    vacuum = _Mapped(hass, _floor(a1="Attic"))
    await vacuum.load()

    vacuum.show(_floor(a2="Loft"))

    vacuum.report.assert_not_called()
    assert "area_mapping" not in vacuum.options


async def test_a_floor_starts_from_the_rooms_its_areas_were_saved_with(hass) -> None:
    """The first map after an upgrade can already show the re-created rooms."""
    home, shed = _floor(k1="Kitchen"), _floor("shed", k9="Kitchen")
    vacuum = _Mapped(hass, home)
    await vacuum.load()
    vacuum.show(shed)
    vacuum.catalog._rooms = RoomMoves()

    assert vacuum.catalog.follow(_floor(k2="Kitchen")) == {"k1": "k2"}
    # A room of another floor is never a match.
    assert vacuum.catalog.follow(shed) == {}

    # The moves outlive a restart, so a plan can still follow later.
    await vacuum.catalog.async_flush()
    restarted = FloorSegmentCatalog()
    await restarted.async_load(hass, "entry", None)
    assert restarted.follow(_floor(k2="Kitchen")) == {"k1": "k2"}


def _follow(rooms: RoomMoves, floor: FloorPlan) -> dict[str, str]:
    rooms.update("home", floor, {})
    return rooms.moves("home", floor)


def test_a_room_that_was_there_already_never_replaces_a_removed_one() -> None:
    rooms = RoomMoves()
    assert _follow(rooms, _floor(b1="Bath", b2="Bath", s1="Study")) == {}

    assert _follow(rooms, _floor(b2="Bath", s1="Study")) == {}
    # Nor does a room that takes the name later, or one of two candidates.
    assert _follow(rooms, _floor(b2="Den", s1="Bath")) == {}
    assert _follow(rooms, _floor(b3="Bath", b4="Bath")) == {}


def test_a_long_removed_namesake_does_not_compete_with_a_later_edit() -> None:
    rooms = RoomMoves()
    _follow(rooms, _floor(b1="Bath", b2="Bath"))
    assert _follow(rooms, _floor(b2="Bath")) == {}

    assert _follow(rooms, _floor(b3="Bath")) == {"b2": "b3"}
    # The first one is still another room, should it return.
    assert _follow(rooms, _floor(b1="Bath")) == {}


def test_moves_follow_later_edits_and_undo() -> None:
    rooms = RoomMoves()
    _follow(rooms, _floor(k1="Kitchen", s1="Study"))

    # The app can remove a room on one map and add it back on a later one.
    assert _follow(rooms, _floor(s1="Study")) == {}
    assert _follow(rooms, _floor(k2="Kitchen", s1="Study")) == {"k1": "k2"}
    assert _follow(rooms, _floor(k3="Kitchen")) == {"k1": "k3", "k2": "k3"}
    assert _follow(rooms, _floor(k1="Kitchen")) == {"k2": "k1", "k3": "k1"}


def test_an_incomplete_map_moves_nothing() -> None:
    rooms = RoomMoves()
    _follow(rooms, _floor(k1="Kitchen"))
    partial = replace(_floor(k2="Kitchen"), room_inventory_complete=False)

    assert _follow(rooms, partial) == {}
    assert _follow(rooms, _floor(k1="Kitchen", k2="Kitchen")) == {}


def test_a_made_up_name_matches_no_room() -> None:
    def unnamed(floor: FloorPlan) -> FloorPlan:
        return replace(
            floor, rooms=tuple(replace(room, named=False) for room in floor.rooms)
        )

    rooms = RoomMoves()
    _follow(rooms, unnamed(_floor(a="Room 1", b="Room 2")))

    assert _follow(rooms, unnamed(_floor(a="Room 1", c="Room 2"))) == {}


def test_only_the_latest_floors_are_remembered() -> None:
    rooms = RoomMoves()
    for floor in range(_MAX_FLOORS + 2):
        assert rooms.update(str(floor), _floor(k1="Kitchen"), {})
    assert not rooms.update("5", _floor(k1="Kitchen"), {})
    assert list(rooms.stored) == [str(floor) for floor in range(2, _MAX_FLOORS + 2)]


class _Plans:
    """One saved plan with a removed kitchen, and the relinker that moves it."""

    def __init__(self) -> None:
        self.moves = {"k1": "k2", "x1": "x2"}
        self.floor = _floor(k2="Kitchen", s1="Study")
        self.plans = {
            "home": {"name": "Home", "rooms": [{"room_id": "k1"}, {"room_id": "s1"}]},
            "study": {"name": "Study", "rooms": [{"room_id": "s1"}]},
        }
        self.tasks: list[Any] = []
        self.map_is_current = True
        self.manager = MagicMock()
        self.manager.catalog.plans.return_value = self.plans
        self.manager.ledger.active_run_id.return_value = None
        self.robot: dict[str, Any] = {"rooms": {}, "rotations": {}, "last_run": None}
        self.manager.repository.robot.return_value = self.robot
        self.manager.repository.async_mutate_and_save = AsyncMock(
            side_effect=lambda _serial, mutate: mutate()
        )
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
                room_catalog=SimpleNamespace(follow=lambda _floor: self.moves),
            ),
        )
        self.resync = MagicMock()
        self.relinker = PlanRoomRelinker(
            MagicMock(), self.entry, self.manager, "serial", self.resync
        )

    def settled_rooms(self) -> list[str]:
        """Return the home plan's rooms as the Repair will judge them."""
        plans = self.relinker.async_settle(self.floor)
        assert plans["study"] is self.plans["study"]
        return [room["room_id"] for room in plans["home"]["rooms"]]

    async def save(self, effect: Any = None) -> AsyncMock:
        """Run the one save the relinker started."""
        with patch(SAVE, AsyncMock(side_effect=effect)) as save:
            await self.tasks.pop()
        assert not self.tasks
        return save


async def test_a_recreated_plan_room_is_saved_once() -> None:
    plans = _Plans()

    assert plans.settled_rooms() == ["k2", "s1"]
    save = await plans.save()

    save.assert_awaited_once_with(plans.entry, plans.floor, {"home": {"k1": "k2"}})
    plans.resync.assert_not_called()


async def test_a_change_during_a_save_is_settled_after_it() -> None:
    plans = _Plans()
    plans.settled_rooms()

    await plans.save(lambda *_args: plans.settled_rooms())

    plans.resync.assert_called_once_with()


def test_a_plan_that_already_has_the_new_room_is_left_to_the_user() -> None:
    plans = _Plans()
    plans.plans["home"]["rooms"].append({"room_id": "k2"})

    assert plans.settled_rooms() == ["k1", "s1", "k2"]
    # The new room was re-created in turn, so both old ones lead to one room.
    plans.moves = {"k1": "k3", "k2": "k3"}
    assert plans.settled_rooms() == ["k1", "s1", "k2"]
    assert plans.tasks == []
    assert plans.relinker.async_settle(None) is plans.plans


async def test_a_refused_plan_holds_back_only_the_plans_that_share_its_room() -> None:
    plans = _Plans()
    plans.moves = {"k1": "k2", "d1": "d2"}
    plans.plans |= {
        "den": {"name": "Den", "rooms": [{"room_id": "d1"}]},
        "evening": {"name": "Evening", "rooms": [{"room_id": "k1"}]},
    }
    plans.settled_rooms()

    def refuse_kitchen(_entry, _floor, links) -> None:
        if "home" in links:
            raise CadenceBindingError("unbound")

    save = await plans.save(refuse_kitchen)

    assert [call.args[2] for call in save.await_args_list] == [
        {"den": {"d1": "d2"}},
        {"home": {"k1": "k2"}, "evening": {"k1": "k2"}},
    ]
    plans.resync.assert_called_once_with()
    # The den's plan goes on, and a second refusal keeps the first.
    plans.moves = {"k1": "k2", "d1": "d3"}
    settled = plans.relinker.async_settle(plans.floor)
    assert settled["den"]["rooms"] == [{"room_id": "d3"}]
    assert settled["home"] is plans.plans["home"]
    await plans.save(CadenceBindingError("unbound"))
    assert plans.relinker.async_settle(plans.floor) == plans.plans
    assert plans.tasks == []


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
    plans.resync.assert_not_called()


async def test_a_busy_room_is_tried_again_and_a_refused_move_is_not() -> None:
    plans = _Plans()
    plans.settled_rooms()
    await plans.save(CadenceRoomBusyError("running"))
    plans.resync.assert_not_called()

    assert plans.settled_rooms() == ["k2", "s1"]
    await plans.save(CadenceBindingError("unbound"))
    plans.resync.assert_called_once_with()
    # The Repair now judges the plan as saved, and nothing is retried.
    assert plans.settled_rooms() == ["k1", "s1"]
    assert plans.tasks == []

    # The user changes the plan, which may be what it was refused for.
    plans.plans["home"]["rooms"].pop()
    assert plans.settled_rooms() == ["k2"]
    await plans.save(CadenceBindingError("unbound"))
    plans.plans["home"]["rooms"].append({"room_id": "s1"})
    assert plans.settled_rooms() == ["k1", "s1"]

    # Another map is another chance.
    plans.moves = {"k1": "k3"}
    plans.floor = _floor(k3="Kitchen", s1="Study")
    plans.entry.runtime_data.session.floor.value = plans.floor
    assert plans.settled_rooms() == ["k3", "s1"]
    await plans.save()


async def test_history_moves_without_a_plan_once_its_clean_is_settled() -> None:
    plans = _Plans()
    del plans.plans["home"]
    row = {"name": "Kitchen", "last_completed": "2026-12-20T19:07:00+00:00"}
    plans.robot["rooms"] = {"k1": row}

    # A clean the robot still has to confirm is looked up under the old ID.
    plans.robot["pending_native_reconciliation"] = {"room_id": "k1"}
    assert plans.relinker.async_settle(plans.floor) is plans.plans
    assert plans.tasks == []
    del plans.robot["pending_native_reconciliation"]

    # A run that starts first, or a map that changes, holds back the save.
    plans.relinker.async_settle(plans.floor)
    plans.manager.ledger.active_run_id.return_value = "run"
    await plans.save()
    assert plans.robot["rooms"] == {"k1": row}
    plans.manager.ledger.active_run_id.return_value = None
    plans.relinker.async_settle(plans.floor)
    plans.map_is_current = False
    await plans.save()
    assert plans.robot["rooms"] == {"k1": row}
    assert plans.relinker.waiting_for_map

    plans.map_is_current = True
    plans.relinker.async_settle(plans.floor)
    await plans.save()
    assert plans.robot["rooms"] == {"k1": {"name": "Kitchen"}, "k2": row}

    # Nothing is left to move.
    assert plans.relinker.async_settle(plans.floor) is plans.plans
    assert plans.tasks == []


async def test_a_move_undone_before_the_save_leaves_the_history() -> None:
    plans = _Plans()
    row = {"name": "Kitchen", "last_completed": "2026-12-20T19:07:00+00:00"}
    plans.robot["rooms"] = {"k1": row}
    plans.relinker.async_settle(plans.floor)

    plans.moves = {}
    await plans.save()

    assert plans.robot["rooms"] == {"k1": row}
