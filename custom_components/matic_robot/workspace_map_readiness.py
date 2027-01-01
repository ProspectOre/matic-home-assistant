"""Publish changes in map readiness that do not change the scene revision."""

from __future__ import annotations

from datetime import datetime
from time import monotonic

from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
from homeassistant.helpers.event import async_call_later

from .slam_map_store import MAP_SETTLE_SECONDS, SlamMapStore


def async_watch_map_readiness(
    hass: HomeAssistant, store: SlamMapStore, notify: CALLBACK_TYPE
) -> CALLBACK_TYPE:
    """Wake the catalog when a verified map settles, even if no more pages arrive."""
    checked: float | None = None
    pending_topology = 0.0
    complete: bool | None = None
    cancel: CALLBACK_TYPE | None = None
    closed = False

    @callback
    def check() -> None:
        nonlocal checked, pending_topology, complete, cancel
        if closed:
            return
        if not store.live_session_verified:
            # Session loss already invalidates the spatial boundary.
            checked = complete = None
            if cancel is not None:
                cancel()
                cancel = None
            return
        topology = store.topology_changed_at
        if topology == checked:
            return
        if cancel is not None:
            # A snapshot can see a settled map before the loop runs wake().
            # If that window opened, revoke the old topology now. More pages
            # in this burst still share the timer and need no extra reads.
            could_have_settled = topology - pending_topology >= MAP_SETTLE_SECONDS
            pending_topology = topology
            if could_have_settled:
                notify()
            return

        # Keep one timer across a burst of pages. When it wakes, check the
        # newest topology. Only the store can establish completeness.
        remaining = MAP_SETTLE_SECONDS - (monotonic() - topology)
        if remaining > 0:
            pending_topology = topology
            cancel = async_call_later(hass, remaining, wake)
            current = False
        elif store.replay_pending:
            # A retained page can complete the replay without changing topology.
            # Wait for the store's notification instead of polling the cache.
            current = False
        else:
            checked = topology
            current = store.map_complete
        previous, complete = complete, current
        if previous is not None and current != previous:
            notify()

    @callback
    def wake(_now: datetime) -> None:
        nonlocal cancel
        cancel = None
        check()

    check()
    unsubscribe = store.async_add_listener(check)

    @callback
    def stop() -> None:
        nonlocal closed
        closed = True
        unsubscribe()
        if cancel is not None:
            cancel()

    return stop
