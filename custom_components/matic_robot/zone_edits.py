"""Add and remove the robot's no-go, pass-through, carpet and hard-floor zones.

The robot answers an edit without saying what it did, so the robot's zones of
that sort are read before and after each one. Nothing here retries an edit: once it was
sent, only a person looking at the map can say whether to send another.
"""

from __future__ import annotations

import asyncio
import hashlib
import math
import struct
from collections import Counter
from collections.abc import AsyncIterator, Awaitable, Callable, Coroutine
from contextlib import asynccontextmanager
from typing import TYPE_CHECKING

from .client import (
    MAX_MAP_COORDINATE,
    MAX_ZONES,
    EditableZoneKind,
    FloorPlan,
    MapZone,
    MaticError,
    RobotActivity,
    async_confirm_readback,
    room_at,
    zone_overlaps_circle,
    zone_overlaps_polygon,
    zones_cover_circle,
    zones_cover_zone,
)
from .motion_status_view import at_rest
from .slam_view_data import map_session_key

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from . import MaticConfigEntry, MaticRuntimeData

# The others, such as stairs, are the robot's own finds.
FLOOR_ZONE_KINDS = ("carpet", "hard_floor")
EDITABLE_ZONE_KINDS = ("no_go", "pass_through", *FLOOR_ZONE_KINDS)
MIN_RADIUS_METERS = 0.15
MAX_RADIUS_METERS = 1.0
# Kept free around the docked robot, so it can leave and come back.
DOCK_CLEARANCE_METERS = 0.5
# Two reads of an empty list take three seconds each.
READBACK_TIMEOUT_SECONDS = 12.0
READBACK_INTERVAL_SECONDS = 0.5
STOP_CHECK_SECONDS = 0.1

# Tells a carpet or hard-floor zone's token from the other zones'.
_FLOOR_TOKEN = "floor-"

type _Zones = tuple[MapZone, ...]


class ZoneEditError(Exception):
    """An edit was refused or could not be confirmed; ``reason`` says which.

    ``zone_unconfirmed`` and ``zone_other_areas_changed`` mean the robot may
    have made a change. Every other reason means nothing was sent.
    """

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def region_token(zone: MapZone) -> str:
    """Name a region by its key and shape, so a redrawn one is not taken for it."""
    digest = hashlib.sha256()
    for ring in (zone.outline, *zone.holes):
        digest.update(struct.pack("<I", len(ring)))
        for x, y in ring:
            digest.update(struct.pack("<dd", x, y))
    key = f"{zone.mission_id}-{zone.class_value}-{zone.region_id}"
    prefix = _FLOOR_TOKEN if zone.kind in FLOOR_ZONE_KINDS else ""
    return f"{prefix}{key}-{digest.hexdigest()[:16]}"


async def async_add_zone(
    hass: HomeAssistant,
    entry: MaticConfigEntry,
    kind: EditableZoneKind,
    center: tuple[float, float],
    radius: float,
    map_key: str,
) -> None:
    """Make a circle an area of ``kind`` on the map ``map_key`` names."""
    runtime = entry.runtime_data
    if (
        not all(abs(value) <= MAX_MAP_COORDINATE for value in center)
        or not MIN_RADIUS_METERS <= radius <= MAX_RADIUS_METERS
    ):
        raise ZoneEditError("invalid_request")

    # What the robot takes the floor for can't shut it in, so only the other
    # kinds need it on its dock with room to leave.
    floor = kind in FLOOR_ZONE_KINDS
    async with runtime.map_edits:
        async with _async_resting_robot(
            runtime, floor=floor, docked=not floor
        ) as before:
            floor_plan = _shown_floor(runtime, map_key)
            if room_at(floor_plan, center) is None:
                raise ZoneEditError("zone_outside_rooms")
            if not floor:
                await _async_check_dock(runtime, floor_plan.mission_id, center, radius)
            # Matic Map and the readback both stop at this many.
            if len(before) >= MAX_ZONES:
                raise ZoneEditError("zone_limit")
            if zones_cover_circle(_of_kind(before, kind), floor_plan, center, radius):
                raise ZoneEditError("zone_already_there")
            if _shown_floor(runtime, map_key) != floor_plan:
                raise ZoneEditError("map_changed")
            await _async_send(
                lambda sent: runtime.client.async_add_zone_circle(
                    kind, floor_plan.mission_id, center, radius, on_transmitted=sent
                )
            )
        # The robot may join the circle to a region of its kind that it touches.
        # That region may change shape, but has to keep all it held.
        touched = tuple(
            zone
            for zone in before
            if zone.kind == kind
            and zone.mission_id == floor_plan.mission_id
            and zone_overlaps_circle(zone, center, radius)
        )
        kept = tuple(zone for zone in before if zone not in touched)
        await _async_confirm(
            hass,
            entry,
            kept,
            lambda zones: zones_cover_circle(
                _of_kind(zones, kind), floor_plan, center, radius
            ),
            touched,
            floor=floor,
        )


async def async_remove_zone(
    hass: HomeAssistant, entry: MaticConfigEntry, token: str
) -> None:
    """Remove the area ``token`` names, if it is still as it was shown."""
    runtime = entry.runtime_data
    floor = token.startswith(_FLOOR_TOKEN)
    async with runtime.map_edits:
        async with _async_resting_robot(runtime, floor=floor, docked=False) as before:
            # Read just now, so the ID can't have passed to another zone.
            floor_plan = _current_floor(runtime)
            target = next(
                (
                    zone
                    for zone in before
                    if zone.kind in EDITABLE_ZONE_KINDS
                    and zone.mission_id == floor_plan.mission_id
                    and region_token(zone) == token
                ),
                None,
            )
            if target is None:
                _publish(hass, entry, before, floor=floor)
                raise ZoneEditError("zone_changed")
            await _async_send(
                lambda sent: runtime.client.async_remove_zone_region(
                    target, on_transmitted=sent
                )
            )
        kept = tuple(zone for zone in before if zone is not target)

        def gone(zones: _Zones) -> bool:
            shapes = Counter(_shape(zone) for zone in kept)
            left = Counter(_shape(zone) for zone in zones)
            return left[_shape(target)] <= shapes[_shape(target)] and not any(
                zone.kind == target.kind
                and zone.mission_id == target.mission_id
                and _shape(zone) not in shapes
                and zone_overlaps_polygon(zone, target.outline)
                for zone in zones
            )

        await _async_confirm(hass, entry, kept, gone, floor=floor)


def _current_floor(runtime: MaticRuntimeData) -> FloorPlan:
    floor_plan = runtime.session.floor.value
    if floor_plan is None or not runtime.slam_map.floor_plan_is_current(floor_plan):
        raise ZoneEditError("map_changed")
    return floor_plan


def _shown_floor(runtime: MaticRuntimeData, map_key: str) -> FloorPlan:
    if map_session_key(runtime) != map_key:
        raise ZoneEditError("map_changed")
    return _current_floor(runtime)


def _of_kind(zones: _Zones, kind: EditableZoneKind) -> _Zones:
    return tuple(zone for zone in zones if zone.kind == kind)


def _shape(zone: MapZone) -> tuple[object, ...]:
    """Compare regions without their IDs, which the robot may number again."""
    return zone.mission_id, zone.class_value, zone.outline, zone.holes


async def _async_get(runtime: MaticRuntimeData, floor: bool) -> _Zones:
    client = runtime.client
    return await (client.async_get_floor_zones() if floor else client.async_get_zones())


async def _async_read(runtime: MaticRuntimeData, floor: bool) -> _Zones:
    try:
        return await _async_get(runtime, floor)
    except MaticError as err:
        raise ZoneEditError("zone_unreadable") from err


async def _async_read_again(
    runtime: MaticRuntimeData, floor: bool, earlier: _Zones
) -> _Zones:
    """Read the zones until two reads in a row agree.

    One read can end early and miss a zone, which an edit would then not guard.
    """
    for _ in range(3):
        zones = await _async_read(runtime, floor)
        if set(zones) == set(earlier):
            return zones
        earlier = zones
    raise ZoneEditError("zone_unreadable")


async def _async_unless[T](
    stopped: Callable[[], bool], work: Coroutine[object, object, T]
) -> T:
    """Finish ``work``, or drop it as soon as Stop is asked for."""
    task = asyncio.create_task(work)
    try:
        while not task.done():
            if stopped():
                raise ZoneEditError("zone_busy")
            await asyncio.wait({task}, timeout=STOP_CHECK_SECONDS)
        return await task
    finally:
        task.cancel()


@asynccontextmanager
async def _async_resting_robot(
    runtime: MaticRuntimeData, *, floor: bool, docked: bool
) -> AsyncIterator[_Zones]:
    """Hold the command lock on a resting robot, and give its zones.

    What an edit depends on is read inside, right before it is sent. Those reads
    can take seconds, so they end when Stop is pressed. The lock is let go
    before the readback, so Stop never waits for that.
    """
    serial_number = runtime.session.info.serial_number
    plans = runtime.cleaning_plans
    generation = plans.control.stop_request_generation(serial_number)

    def stopped() -> bool:
        return plans.control.stop_request_generation(serial_number) != generation

    earlier = await _async_read(runtime, floor)
    async with plans.control.external_command(serial_number):
        zones = await _async_unless(stopped, _async_read_again(runtime, floor, earlier))
        try:
            state = await runtime.client.async_get_state()
        except MaticError as err:
            raise ZoneEditError("zone_unreadable") from err
        if (
            stopped()
            or plans.control.lock(serial_number).locked()
            or plans.control.stop_pending(serial_number)
            or plans.history.running_run(serial_number) is not None
            or runtime.photo_tours.running
            or not at_rest(state)
        ):
            raise ZoneEditError("zone_busy")
        resting = (RobotActivity.DOCKED, RobotActivity.CHARGING)
        if docked and state.activity not in resting:
            raise ZoneEditError("zone_not_docked")
        yield zones


async def _async_check_dock(
    runtime: MaticRuntimeData,
    mission_id: int,
    center: tuple[float, float],
    radius: float,
) -> None:
    """Keep a zone off the docked robot, by where it says it is now."""
    try:
        pose = await runtime.client.async_get_latest_pose(mission_id)
    except MaticError as err:
        raise ZoneEditError("zone_dock_unknown") from err
    if pose is None:
        raise ZoneEditError("zone_dock_unknown")
    if math.dist((pose.x, pose.y), center) < radius + DOCK_CLEARANCE_METERS:
        raise ZoneEditError("zone_near_dock")


async def _async_send(send: Callable[[Callable[[], None]], Awaitable[None]]) -> None:
    """Send one edit, and say so if it never left."""
    transmitted = False

    def sent() -> None:
        nonlocal transmitted
        transmitted = True

    try:
        await send(sent)
    except MaticError as err:
        if not transmitted:
            raise ZoneEditError("zone_not_sent") from err
        # The robot may have taken it; the readback decides.


async def _async_confirm(
    hass: HomeAssistant,
    entry: MaticConfigEntry,
    kept: _Zones,
    done: Callable[[_Zones], bool],
    joined: _Zones = (),
    *,
    floor: bool,
) -> None:
    """Wait until the robot's zones show the edit, and nothing else changed.

    ``kept`` zones have to stay as they were; ``joined`` ones may only grow.

    A read can end early and miss a region, so the same answer has to come
    twice before it counts.
    """
    runtime = entry.runtime_data
    # Counted, since two regions can have the same shape.
    expected = Counter(_shape(zone) for zone in kept)
    latest: _Zones | None = None

    def intact(zones: _Zones) -> bool:
        return expected <= Counter(_shape(zone) for zone in zones) and all(
            zones_cover_zone(zones, zone) for zone in joined
        )

    async def shown() -> bool:
        nonlocal latest
        previous, latest = latest, await _async_get(runtime, floor)
        return (
            previous is not None
            and set(previous) == set(latest)
            and done(latest)
            and intact(latest)
        )

    agreed = False
    try:
        await async_confirm_readback(
            shown,
            within=READBACK_TIMEOUT_SECONDS,
            interval=READBACK_INTERVAL_SECONDS,
            failure="The robot did not confirm the zone edit",
        )
        agreed = True
    except MaticError:
        pass
    if latest is not None:
        _publish(hass, entry, latest, floor=floor)
    if agreed:
        return
    if latest is not None and done(latest) and not intact(latest):
        raise ZoneEditError("zone_other_areas_changed")
    raise ZoneEditError("zone_unconfirmed")


def _publish(
    hass: HomeAssistant, entry: MaticConfigEntry, zones: _Zones, *, floor: bool
) -> None:
    """Show the zones just read, then read everything again.

    A slow read already under way may still hold the zones from before.
    """
    heartbeat = entry.runtime_data.session.heartbeat
    heartbeat.async_publish_zones(zones, floor=floor)
    entry.async_create_background_task(
        hass,
        heartbeat.async_request_full_refresh(),
        "matic_robot_zone_refresh",
    )
