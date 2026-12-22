"""Move saved plans to the rooms the Matic app re-created."""

from __future__ import annotations

import logging
from collections.abc import Callable, Mapping
from typing import TYPE_CHECKING, Any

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

if TYPE_CHECKING:
    from . import MaticConfigEntry
    from .plans import CleaningPlanManager

_LOGGER = logging.getLogger(__name__)

PlanRoomLinks = dict[str, dict[str, str]]


class PlanRoomRelinker:
    """Save the plan moves that need no decision from the user.

    The room catalog says which rooms of this floor were re-created, by the
    rule the Areas follow. A move waits for a verified map and for a run to
    end. The Repair keeps the rest: a room with no clear replacement, and a
    move the plans refused.
    """

    def __init__(
        self,
        hass: HomeAssistant,
        entry: MaticConfigEntry,
        plans: CleaningPlanManager,
        serial_number: str,
        on_refused: Callable[[], None],
    ) -> None:
        self._hass = hass
        self._entry = entry
        self._plans = plans
        self._serial_number = serial_number
        self._on_refused = on_refused
        self._saving = False
        self._refused: tuple[PlanRoomLinks, str] | None = None
        self.waiting_for_map = False

    @callback
    def async_settle(self, floor_plan: FloorPlan | None) -> Mapping[str, Any]:
        """Start the moves that can be saved; return the plans they lead to."""
        self.waiting_for_map = False
        plans = self._plans.catalog.plans(self._serial_number)
        if floor_plan is None or not (links := self._links(plans, floor_plan)):
            return plans
        if (links, plan_floor_token(floor_plan)) == self._refused:
            return plans
        self._async_start(links)
        return {
            plan_id: relink_plan_rooms(plan, links[plan_id])
            if plan_id in links
            else plan
            for plan_id, plan in plans.items()
        }

    def _links(self, plans: Mapping[str, Any], floor_plan: FloorPlan) -> PlanRoomLinks:
        """Return each plan's moves, unless its new room is already in it."""
        moves = self._entry.runtime_data.room_catalog.follow(floor_plan)
        links: PlanRoomLinks = {}
        for plan_id, plan in plans.items():
            rooms = plan_room_ids(plan)
            own = {old: new for old, new in moves.items() if old in rooms}
            if own and rooms.isdisjoint(own.values()):
                links[plan_id] = own
        return links

    @callback
    def _async_start(self, links: PlanRoomLinks) -> None:
        if self._saving or self._plans.ledger.active_run_id(self._serial_number):
            # The save and the end of a run both notify the plan listeners,
            # which settle the plans again.
            return
        if (floor_plan := self._verified_floor()) is None:
            self.waiting_for_map = True
            return
        self._saving = True
        self._entry.async_create_background_task(
            self._hass,
            self._async_save(floor_plan, links),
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

    async def _async_save(self, floor_plan: FloorPlan, links: PlanRoomLinks) -> None:
        refused = False
        try:
            await async_save_plan_room_links(self._entry, floor_plan, links)
        except CadenceRoomBusyError, SharedRoomScheduleLockedError:
            # Settled again when the run that owns the room saves its result.
            return
        except ValueError:
            token = plan_floor_token(floor_plan)
            live = self._verified_floor()
            if live is None or plan_floor_token(live) != token:
                self.waiting_for_map = True
                return
            self._refused = (links, token)
            refused = True
        finally:
            self._saving = False
        if refused:
            self._on_refused()
            return
        _LOGGER.info(
            "Moved %s rooms in %s saved plans to the rooms that replaced them",
            sum(len(moves) for moves in links.values()),
            len(links),
        )
