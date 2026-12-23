"""Add and remove the robot's no-go areas, confirmed by reading its map back.

The robot answers an edit without saying what it did, so the robot's ``zones``
are read before and after each one. Nothing here retries an edit: once it was
sent, only a person looking at the map can say whether to send another.
"""

from __future__ import annotations

import hashlib
import math
import struct
from collections.abc import Awaitable, Callable
from typing import TYPE_CHECKING

from .client import (
    MAX_ZONES,
    FloorPlan,
    MapZone,
    MaticError,
    RobotActivity,
    async_confirm_readback,
    no_go_covers_circle,
    room_at,
    zone_overlaps_circle,
    zone_overlaps_polygon,
)
from .motion_status_view import at_rest
from .slam_view_data import map_session_key

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from . import MaticConfigEntry, MaticRuntimeData

MIN_RADIUS_METERS = 0.15
MAX_RADIUS_METERS = 1.0
# Kept free around the docked robot, so it can leave and come back.
DOCK_CLEARANCE_METERS = 0.5
# Two reads of an empty list take three seconds each.
READBACK_TIMEOUT_SECONDS = 12.0
READBACK_INTERVAL_SECONDS = 0.5

type _Zones = tuple[MapZone, ...]


class NoGoEditError(Exception):
    """An edit was refused or could not be confirmed; ``reason`` says which.

    ``no_go_unconfirmed`` and ``no_go_other_areas_changed`` mean the robot may
    have made a change. Every other reason means nothing was sent.
    """

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def region_token(zone: MapZone) -> str:
    """Name a region by its ID and shape, so a redrawn one is not mistaken for it."""
    digest = hashlib.sha256()
    for ring in (zone.outline, *zone.holes):
        digest.update(struct.pack("<I", len(ring)))
        for x, y in ring:
            digest.update(struct.pack("<dd", x, y))
    return f"{zone.mission_id}-{zone.region_id}-{digest.hexdigest()[:16]}"


async def async_add_no_go_area(
    hass: HomeAssistant,
    entry: MaticConfigEntry,
    center: tuple[float, float],
    radius: float,
    map_key: str,
) -> None:
    """Make a circle a no-go area on the map ``map_key`` names."""
    runtime = entry.runtime_data
    if (
        not all(math.isfinite(value) for value in (*center, radius))
        or not MIN_RADIUS_METERS <= radius <= MAX_RADIUS_METERS
    ):
        raise NoGoEditError("invalid_request")

    async with runtime.map_edits:
        floor_plan = _shown_floor(runtime, map_key)
        if room_at(floor_plan, center) is None:
            raise NoGoEditError("no_go_outside_rooms")
        before = await _async_read(runtime)
        # Matic Map and the readback both stop at this many.
        if len(before) >= MAX_ZONES:
            raise NoGoEditError("no_go_limit")
        if no_go_covers_circle(before, floor_plan, center, radius):
            raise NoGoEditError("no_go_already_there")

        def check() -> None:
            if _shown_floor(runtime, map_key) != floor_plan:
                raise NoGoEditError("map_changed")
            pose = runtime.session.poses.value.get(floor_plan.mission_id)
            if pose is None:
                raise NoGoEditError("no_go_dock_unknown")
            if math.dist((pose.x, pose.y), center) < radius + DOCK_CLEARANCE_METERS:
                raise NoGoEditError("no_go_near_dock")

        await _async_send(
            runtime,
            lambda sent: runtime.client.async_add_no_go_circle(
                floor_plan.mission_id, center, radius, on_transmitted=sent
            ),
            check,
            docked=True,
        )
        # The robot may join the circle to a no-go region it touches.
        kept = tuple(
            zone
            for zone in before
            if not (
                zone.kind == "no_go"
                and zone.mission_id == floor_plan.mission_id
                and zone_overlaps_circle(zone, center, radius)
            )
        )
        await _async_confirm(
            hass,
            entry,
            kept,
            lambda zones: no_go_covers_circle(zones, floor_plan, center, radius),
        )


async def async_remove_no_go_area(
    hass: HomeAssistant, entry: MaticConfigEntry, token: str
) -> None:
    """Remove the no-go area ``token`` names, if it is still as it was shown."""
    runtime = entry.runtime_data
    async with runtime.map_edits:
        before = await _async_read(runtime)
        floor_plan = _current_floor(runtime)
        target = next(
            (
                zone
                for zone in before
                if zone.kind == "no_go"
                and zone.mission_id == floor_plan.mission_id
                and region_token(zone) == token
            ),
            None,
        )
        if target is None:
            _publish(hass, entry, before)
            raise NoGoEditError("no_go_changed")

        def check() -> None:
            if _current_floor(runtime).mission_id != target.mission_id:
                raise NoGoEditError("map_changed")

        await _async_send(
            runtime,
            lambda sent: runtime.client.async_remove_no_go_region(
                target, on_transmitted=sent
            ),
            check,
            docked=False,
        )
        kept = tuple(zone for zone in before if zone is not target)

        def gone(zones: _Zones) -> bool:
            shapes = {_shape(zone) for zone in kept}
            return not any(
                zone.kind == "no_go"
                and zone.mission_id == target.mission_id
                and _shape(zone) not in shapes
                and zone_overlaps_polygon(zone, target.outline)
                for zone in zones
            )

        await _async_confirm(hass, entry, kept, gone)


def _current_floor(runtime: MaticRuntimeData) -> FloorPlan:
    floor_plan = runtime.session.floor.value
    if floor_plan is None or not runtime.slam_map.floor_plan_is_current(floor_plan):
        raise NoGoEditError("map_changed")
    return floor_plan


def _shown_floor(runtime: MaticRuntimeData, map_key: str) -> FloorPlan:
    if map_session_key(runtime) != map_key:
        raise NoGoEditError("map_changed")
    return _current_floor(runtime)


def _shape(zone: MapZone) -> tuple[object, ...]:
    """Compare regions without their IDs, which the robot may number again."""
    return zone.mission_id, zone.class_value, zone.outline, zone.holes


async def _async_read(runtime: MaticRuntimeData) -> _Zones:
    try:
        return await runtime.client.async_get_zones()
    except MaticError as err:
        raise NoGoEditError("no_go_unreadable") from err


async def _async_send(
    runtime: MaticRuntimeData,
    send: Callable[[Callable[[], None]], Awaitable[None]],
    check: Callable[[], None],
    *,
    docked: bool,
) -> None:
    """Send one edit while the robot rests and no command is on its way.

    The command lock is let go before the readback, so Stop never waits for it.
    """
    serial_number = runtime.session.info.serial_number
    plans = runtime.cleaning_plans
    transmitted = False

    def sent() -> None:
        nonlocal transmitted
        transmitted = True

    async with plans.control.external_command(serial_number):
        try:
            state = await runtime.client.async_get_state()
        except MaticError as err:
            raise NoGoEditError("no_go_unreadable") from err
        resting = (RobotActivity.DOCKED, RobotActivity.CHARGING)
        if (
            plans.control.lock(serial_number).locked()
            or plans.control.stop_pending(serial_number)
            or plans.history.running_run(serial_number) is not None
            or not at_rest(state)
            or (docked and state.activity not in resting)
        ):
            raise NoGoEditError("no_go_not_docked" if docked else "no_go_busy")
        check()
        try:
            await send(sent)
        except MaticError as err:
            if not transmitted:
                raise NoGoEditError("no_go_not_sent") from err
            # The robot may have taken it; the readback decides.


async def _async_confirm(
    hass: HomeAssistant,
    entry: MaticConfigEntry,
    kept: _Zones,
    done: Callable[[_Zones], bool],
) -> None:
    """Wait until the robot's zones show the edit, and nothing else changed.

    A read can end early and miss a region, so the same answer has to come
    twice before it counts.
    """
    runtime = entry.runtime_data
    expected = {_shape(zone) for zone in kept}
    latest: _Zones | None = None

    async def shown() -> bool:
        nonlocal latest
        previous, latest = latest, await runtime.client.async_get_zones()
        return (
            previous is not None
            and set(previous) == set(latest)
            and done(latest)
            and expected <= {_shape(zone) for zone in latest}
        )

    agreed = False
    try:
        await async_confirm_readback(
            shown,
            within=READBACK_TIMEOUT_SECONDS,
            interval=READBACK_INTERVAL_SECONDS,
            failure="The robot did not confirm the no-go area",
        )
        agreed = True
    except MaticError:
        pass
    if latest is not None:
        _publish(hass, entry, latest)
    if agreed:
        return
    if (
        latest is not None
        and done(latest)
        and not expected <= {_shape(zone) for zone in latest}
    ):
        raise NoGoEditError("no_go_other_areas_changed")
    raise NoGoEditError("no_go_unconfirmed")


def _publish(hass: HomeAssistant, entry: MaticConfigEntry, zones: _Zones) -> None:
    """Show the zones just read, then read everything again.

    A slow read already under way may still hold the zones from before.
    """
    heartbeat = entry.runtime_data.session.heartbeat
    heartbeat.async_publish_zones(zones)
    entry.async_create_background_task(
        hass,
        heartbeat.async_request_full_refresh(),
        "matic_robot_no_go_refresh",
    )
