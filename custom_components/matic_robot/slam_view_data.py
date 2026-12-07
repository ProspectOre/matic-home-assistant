"""Content-free identities and projections shared by private map views."""

from __future__ import annotations

from time import time
from typing import TYPE_CHECKING

from .client import (
    pose_observation_age_seconds,
    resolve_robot_map_position,
    robot_location_source,
)
from .http import (
    FLOOR_LAYERS_API_URL,
    WIFI_HEATMAP_API_URL,
    areas_api_url,
    history_api_url,
    plans_api_url,
    queue_api_url,
    scene_api_url,
)
from .map_schema import CatalogEntry, MapBlockReason
from .slam_history_format import map_session_key_for_frame
from .workspace_schema import PoseUpdate

if TYPE_CHECKING:
    from . import MaticRuntimeData
    from .slam_history_format import SlamHistorySnapshot
    from .slam_scene import MaticSlamSceneView


def map_session_key(runtime: MaticRuntimeData) -> str | None:
    """Return a browser-safe identity for one verified SLAM coordinate frame."""
    identity = runtime.slam_map.mission_identity
    floor_plan = runtime.session.floor.value
    if (
        identity is None
        or identity.mission_id is None
        or floor_plan is None
        or floor_plan.mission_id != identity.mission_id
    ):
        return None
    return map_session_key_for_frame(identity.mission_id, floor_plan.partition_id_wire)


def observe_trail(runtime: MaticRuntimeData) -> None:
    """Record the newest pose on the current map, and close a finished run."""
    trails = runtime.run_trails
    session = runtime.session
    floor_plan = (
        session.floor.value
        if runtime.slam_map.floor_plan_is_current(session.floor.value)
        else None
    )
    pose = session.pose_on(floor_plan)
    position = resolve_robot_map_position(floor_plan, pose, None)
    # Some completed app runs clear the activity flag to unknown. Their dated
    # native result can close the path even while the robot stays off its dock.
    if session.state.value.session_active is None:
        native = session.history.value.native_session
        if native is not None:
            trails.finish_native(native.started_at, native.ended_at)
    trails.observe(
        run_id=runtime.cleaning_plans.ledger.active_run_id(
            str(session.info.serial_number)
        ),
        native_active=session.state.value.session_active,
        map_key=map_session_key(runtime) if floor_plan is not None else None,
        point=position[:2] if position is not None else None,
        observed_at=pose.observed_at if pose is not None else None,
        heading=pose.heading if pose is not None else None,
    )


def pose_projection(
    entry_id: str,
    runtime: MaticRuntimeData,
    scene_view: MaticSlamSceneView | None = None,
) -> PoseUpdate:
    """Project the robot's position on the current map, as the workspace pushes it.

    The scene revision and epoch let the browser tell a pose that predates the
    map it holds from one that revokes it.
    """
    session = runtime.session
    coherent = runtime.slam_map.floor_plan_is_current(session.floor.value)
    floor_plan = session.floor.value if coherent else None
    pose = runtime.session.pose_on(floor_plan)
    now = time()
    position = resolve_robot_map_position(floor_plan, pose, None, now=now)
    age = pose_observation_age_seconds(pose, now=now)
    return {
        "position": list(position[:2]) if position is not None else None,
        "heading": (
            round(pose.heading, 4)
            if position is not None and pose is not None and pose.heading is not None
            else None
        ),
        "source": (
            robot_location_source(
                floor_plan,
                pose,
                session.state.value.operational.current_area,
                now=now,
            )
            if coherent
            else "unavailable"
        ),
        "scene_revision": (
            scene_view.current_revision(entry_id, runtime)
            if scene_view is not None
            else None
        ),
        "scene_epoch": (
            scene_view.scene_epoch(entry_id) if scene_view is not None else None
        ),
        "map_floor_coherent": coherent,
        "map_session_key": map_session_key(runtime) if coherent else None,
        "pose_age_seconds": round(age, 3) if age is not None else None,
        # The robot's own time of this pose, which the live trail keeps.
        "observed_at": (
            round(pose.observed_at, 3)
            if position is not None
            and pose is not None
            and pose.observed_at is not None
            else None
        ),
    }


def floor_choices(
    runtime: MaticRuntimeData,
) -> tuple[str | None, tuple[str, ...], tuple[SlamHistorySnapshot, ...]]:
    """Return the current floor, the other floors and the imported maps.

    The history view lists them and the catalog counts them, so Matic Map can
    tell from the count that a home has more than one floor.
    """
    floor_plan = runtime.session.floor.value
    identity = runtime.slam_map.mission_identity
    current = (
        identity.mission_token
        if identity is not None and runtime.slam_map.floor_plan_is_current(floor_plan)
        else None
    )
    missions = dict.fromkeys(
        mission_token for mission_token, _ in runtime.slam_history.catalogs_by_mission()
    )
    for floor in floor_plan.mapped_floors if floor_plan is not None else ():
        missions.setdefault(floor.mission_token)
    imported = tuple(
        snapshot
        for snapshot in runtime.slam_history.catalog()
        if snapshot.imported and snapshot.retention != "trash"
    )
    others = tuple(token for token in missions if token != current)
    return current, others, imported


def catalog_entry_projection(
    entry_id: str,
    runtime: MaticRuntimeData,
    scene_view: MaticSlamSceneView | None = None,
) -> CatalogEntry:
    """Project the bounded catalog row shared by REST and workspace snapshots."""
    health = runtime.slam_map.health
    floor_plan = runtime.session.floor.value
    mapped_floors = floor_plan.mapped_floors if floor_plan is not None else ()
    selected_floor_ordinal = next(
        (
            index
            for index, floor in enumerate(mapped_floors, start=1)
            if floor_plan is not None and floor.mission_id == floor_plan.mission_id
        ),
        None,
    )
    map_identity = runtime.slam_map.mission_identity
    map_floor_ordinal = next(
        (
            index
            for index, floor in enumerate(mapped_floors, start=1)
            if map_identity is not None and floor.mission_id == map_identity.mission_id
        ),
        None,
    )
    floor_plan_coherent = runtime.slam_map.floor_plan_is_current(floor_plan)
    session_verified = runtime.slam_map.live_session_verified
    map_block_reason: MapBlockReason | None
    if floor_plan_coherent and session_verified:
        map_block_reason = None
    elif floor_plan is None:
        map_block_reason = "floor_plan_unavailable"
    elif (
        health.photo_tiles == 0
        and health.structure_tiles == 0
        and health.bootstrap_state in {"complete", "partial", "failed"}
    ):
        map_block_reason = "bootstrap_empty"
    elif map_identity is None or not session_verified:
        map_block_reason = "map_session_unverified"
    else:
        map_block_reason = "floor_plan_mismatch"
    serial_number = runtime.session.info.serial_number
    _, saved_floors, imported = floor_choices(runtime)
    return {
        "entry_id": entry_id,
        "scene_url": scene_api_url(entry_id),
        "history_url": history_api_url(entry_id),
        "areas_url": areas_api_url(entry_id),
        "plans_url": plans_api_url(entry_id),
        "queue_url": queue_api_url(entry_id),
        "wifi_heatmap_url": WIFI_HEATMAP_API_URL.format(entry_id=entry_id),
        "floor_layers_url": FLOOR_LAYERS_API_URL.format(entry_id=entry_id),
        "history_count": len(
            runtime.slam_history.catalog_for_mission(map_identity.mission_token)
            if map_identity is not None
            else ()
        ),
        "history_floor_count": 1 + len(saved_floors) + bool(imported),
        "map_revision": (
            scene_view.available_revision(entry_id, runtime)
            if scene_view is not None
            else runtime.slam_map.revision
        ),
        # `map_revision` can stay on a cached scene while a newer one awaits its
        # build. A panel without the workspace socket reads this revision, the
        # one the socket announces, to request that build.
        "scene_revision": (
            scene_view.current_revision(entry_id, runtime)
            if scene_view is not None
            else None
        ),
        "map_scene_epoch": (
            scene_view.scene_epoch(entry_id) if scene_view is not None else None
        ),
        "map_floor_coherent": floor_plan_coherent,
        "selected_floor_ordinal": selected_floor_ordinal,
        "map_floor_ordinal": map_floor_ordinal,
        "map_session_verified": session_verified,
        "map_session_key": map_session_key(runtime) if session_verified else None,
        "map_block_reason": map_block_reason,
        "runner_locked": runtime.cleaning_plans.control.lock(serial_number).locked(),
        "stop_settle_pending": runtime.cleaning_plans.control.stop_pending(
            serial_number
        ),
        "plan_running": runtime.cleaning_plans.history.running_run(serial_number)
        is not None,
        "native_reconciliation_pending": (
            runtime.cleaning_plans.ledger.pending_native_reconciliation(serial_number)
            is not None
        ),
        "native_session_active": runtime.session.state.value.session_active,
        "map_health": health.state,
        "map_complete": health.complete,
        "map_truncated": health.truncated,
        "stream_failures": health.stream_failures,
        "bootstrap_state": health.bootstrap_state,
        "bootstrap_photo_seen": health.bootstrap_photo_seen,
        "bootstrap_structure_seen": health.bootstrap_structure_seen,
        "bootstrap_failures": health.bootstrap_failures,
    }
