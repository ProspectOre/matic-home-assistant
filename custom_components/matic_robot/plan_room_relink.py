"""Move saved plans and room history to the rooms the Matic app re-created."""

from __future__ import annotations

import logging
from collections.abc import Callable, Mapping
from itertools import chain
from typing import TYPE_CHECKING, Any, NamedTuple

from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import ServiceValidationError

from .client import FloorPlan
from .const import DOMAIN
from .plan_model import (
    CadenceRoomBusyError,
    SharedRoomScheduleLockedError,
    plan_floor_token,
    relink_plan_rooms,
)
from .plan_room_repairs import async_save_plan_room_links, plan_room_ids
from .room_coherence import current_floor_plan
from .room_history_move import move_room_history, stored_room_moves
from .room_identity import room_cadence_identity

if TYPE_CHECKING:
    from . import MaticConfigEntry
    from .plans import CleaningPlanManager

_LOGGER = logging.getLogger(__name__)

PlanRoomLinks = dict[str, dict[str, str]]


class _PlanSave(NamedTuple):
    """Moves that are saved together, and the plans they lead to."""

    links: PlanRoomLinks
    moved: dict[str, Any]


class PlanRoomRelinker:
    """Save the moves that need no decision from the user.

    The room catalog says which rooms of this floor were re-created, by the
    rule the Areas follow. A move waits for a verified map and for a run to
    end. The Repair keeps the rest: a room with no clear replacement, and a
    move the plans refused. Plans that share a moved room, and so perhaps its
    schedule, are saved together; the others do not depend on each other. The
    history saved for a room moves on its own, whatever its plans do.
    """

    def __init__(
        self,
        hass: HomeAssistant,
        entry: MaticConfigEntry,
        plans: CleaningPlanManager,
        serial_number: str,
        resync: Callable[[], None],
    ) -> None:
        self._hass = hass
        self._entry = entry
        self._plans = plans
        self._serial_number = serial_number
        self._resync = resync
        self._saving = False
        self._skipped = False
        self._refused: tuple[str, list[dict[str, Any]]] = ("", [])
        self.waiting_for_map = False

    @callback
    def async_settle(self, floor_plan: FloorPlan | None) -> Mapping[str, Any]:
        """Start the moves that can be saved; return the plans they lead to."""
        self.waiting_for_map = False
        plans = self._plans.catalog.plans(self._serial_number)
        if floor_plan is None:
            return plans
        moves = self._entry.runtime_data.room_catalog.follow(floor_plan)
        links = _plan_links(plans, moves)
        token, refused = self._refused
        if token != plan_floor_token(floor_plan):
            refused = []
        saves: list[_PlanSave] = []
        for group in _groups(links):
            moved = {
                plan_id: relink_plan_rooms(plans[plan_id], moves)
                for plan_id, moves in group.items()
            }
            # The same plans are refused again only until one of them changes.
            if moved not in refused:
                saves.append(_PlanSave(group, moved))
        if not saves and not self._history_moves(moves):
            return plans
        self._async_start(saves)
        return dict(plans) | {
            plan_id: plan for save in saves for plan_id, plan in save.moved.items()
        }

    def _history_moves(self, moves: Mapping[str, str]) -> dict[str, str]:
        """Return the rooms whose history can move now.

        A clean the robot has not confirmed yet is looked up by its old room.
        """
        robot = self._plans.repository.robot(self._serial_number)
        if robot.get("pending_native_reconciliation") is not None:
            return {}
        return stored_room_moves(robot, moves)

    async def _async_move_history(self) -> None:
        """Move the history in one save, by the moves that hold when it is made."""

        def mutate() -> bool | None:
            if self._plans.ledger.active_run_id(self._serial_number):
                return None
            if (floor_plan := self._verified_floor()) is None:
                self.waiting_for_map = True
                return None
            moves = self._history_moves(
                self._entry.runtime_data.room_catalog.follow(floor_plan)
            )
            if not moves:
                return None
            move_room_history(
                self._plans.repository.robot(self._serial_number),
                moves,
                {new: room_cadence_identity(floor_plan, new) for new in moves.values()},
            )
            return True

        await self._plans.repository.async_mutate_and_save(self._serial_number, mutate)

    @callback
    def _async_start(self, saves: list[_PlanSave]) -> None:
        if self._saving:
            # The map or the plans changed during the save.
            self._skipped = True
            return
        if self._plans.ledger.active_run_id(self._serial_number):
            # The end of a run notifies the plan listeners, which settle the
            # plans again.
            return
        if (floor_plan := self._verified_floor()) is None:
            self.waiting_for_map = True
            return
        self._saving = True
        self._entry.async_create_background_task(
            self._hass,
            self._async_save(floor_plan, saves),
            f"{DOMAIN} plan room re-link",
        )

    def _verified_floor(self) -> FloorPlan | None:
        """Return the live map once the loaded entry can prove it."""
        if self._entry.state is not ConfigEntryState.LOADED:
            return None
        try:
            return current_floor_plan(self._entry)
        except ServiceValidationError:
            return None

    async def _async_save(self, floor_plan: FloorPlan, saves: list[_PlanSave]) -> None:
        self._skipped = False
        token = plan_floor_token(floor_plan)
        refused: list[dict[str, Any]] = []
        try:
            await self._async_move_history()
            for save in saves:
                links = save.links
                try:
                    await async_save_plan_room_links(self._entry, floor_plan, links)
                except CadenceRoomBusyError, SharedRoomScheduleLockedError:
                    # Settled again when the run that owns the room saves its
                    # result.
                    continue
                except ValueError:
                    live = self._verified_floor()
                    if live is None or plan_floor_token(live) != token:
                        self.waiting_for_map = True
                        return
                    refused.append(save.moved)
                else:
                    _LOGGER.info(
                        "Moved %s rooms in %s saved plans to the rooms that "
                        "replaced them",
                        sum(len(moves) for moves in links.values()),
                        len(links),
                    )
        finally:
            self._saving = False
        if refused:
            earlier = self._refused[1] if self._refused[0] == token else []
            self._refused = (token, [*earlier, *refused])
        if refused or self._skipped:
            self._resync()


def _plan_links(plans: Mapping[str, Any], moves: Mapping[str, str]) -> PlanRoomLinks:
    """Return each plan's moves, unless two of its rooms would become one."""
    links: PlanRoomLinks = {}
    for plan_id, plan in plans.items():
        rooms = plan_room_ids(plan)
        own = {old: new for old, new in moves.items() if old in rooms}
        targets = set(own.values())
        if own and len(targets) == len(own) and rooms.isdisjoint(targets):
            links[plan_id] = own
    return links


def _groups(links: PlanRoomLinks) -> list[PlanRoomLinks]:
    """Split the moves into plans that share no moved room."""
    groups: list[PlanRoomLinks] = []
    for plan_id, moves in links.items():
        joined: PlanRoomLinks = {plan_id: moves}
        apart: list[PlanRoomLinks] = []
        for group in groups:
            if moves.keys().isdisjoint(chain.from_iterable(group.values())):
                apart.append(group)
            else:
                joined = group | joined
        groups = [*apart, joined]
    return groups
