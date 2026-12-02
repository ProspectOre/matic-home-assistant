"""Shared synthetic fixtures for Matic Map scene and workspace views."""

from __future__ import annotations

import json
from functools import partial
from time import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

from aiohttp.test_utils import make_mocked_request
from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers.http import KEY_HASS

from custom_components.matic_robot.client.commands import CleaningMode, CoverageSetting
from custom_components.matic_robot.client.models import (
    FloorPlan,
    MappedFloor,
    RobotPose,
    Room,
)
from custom_components.matic_robot.client.slam_tiles import decode_slam_tile
from custom_components.matic_robot.const import (
    DOMAIN,
)
from custom_components.matic_robot.session import RobotSession, Store
from custom_components.matic_robot.slam_decoded_map import DecodedMap, SlamMapIdentity
from custom_components.matic_robot.slam_view_data import (
    map_session_key,
)
from tests import runtime_fakes
from tests.test_slam_map import synthetic_slam_entry


def _floor_plan() -> FloorPlan:
    return FloorPlan(
        1,
        "partition",
        b"partition",
        (
            Room(
                "room-1",
                "Kitchen",
                "protocol-1",
                b"room",
                ((0.0, 0.0), (0.3, 0.0), (0.3, 0.3), (0.0, 0.3)),
            ),
        ),
        "Main floor",
        (MappedFloor(1, "Main floor", "synthetic-token"),),
    )


def _fresh_pose(x: float, y: float, z: float) -> RobotPose:
    return RobotPose(x, y, z, mission_id=1, observed_at=time(), heading=0.5)


def _pose_session(
    pose: RobotPose | None, floor_plan: FloorPlan | None = None
) -> SimpleNamespace:
    session = SimpleNamespace(
        info=SimpleNamespace(serial_number="synthetic-serial"),
        error=Store(None),
        floor=Store(floor_plan),
        state=Store(
            SimpleNamespace(
                operational=SimpleNamespace(current_area="Kitchen"),
                session_active=False,
            )
        ),
        telemetry=Store(SimpleNamespace(zones=())),
        poses=Store({} if pose is None else {1: pose}),
    )
    session.pose_on = partial(RobotSession.pose_on, session)
    return session


def _runtime(*, entries=None, revision: int = 7, pose=True) -> SimpleNamespace:
    floor_plan = _floor_plan()
    robot_pose = _fresh_pose(0.1, 0.2, 0.0) if pose else None
    map_entries = (
        entries
        if entries is not None
        else (synthetic_slam_entry(page_x=0, page_y=0, mission_id=1),)
    )
    identity = None
    if map_entries:
        tile = decode_slam_tile(map_entries[0])
        identity = SlamMapIdentity(tile.mission_token, tile.mission_id)
    slam_map = SimpleNamespace(
        revision=revision,
        mission_identity=identity,
        live_session_verified=True,
        map_complete=True,
        tile_count=2,
        structure_tile_count=1,
        health=SimpleNamespace(
            state="ready",
            complete=True,
            truncated=False,
            photo_tiles=2,
            structure_tiles=1,
            overlapping_tiles=1,
            layer_overlap=0.5,
            dropped_photo_tiles=0,
            dropped_structure_tiles=0,
            invalid_tiles=0,
            stream_state="connected",
            stream_failures=0,
            bootstrap_state="complete",
            bootstrap_photo_seen=True,
            bootstrap_structure_seen=True,
            bootstrap_failures=0,
        ),
        tiles=tuple(map(decode_slam_tile, map_entries)),
        async_add_listener=MagicMock(return_value=MagicMock()),
    )
    slam_map.floor_plan_is_current = MagicMock(
        side_effect=lambda candidate: (
            slam_map.mission_identity is not None
            and slam_map.mission_identity.matches_floor_plan(candidate)
        )
    )
    slam_map.async_decoded_map = AsyncMock(
        side_effect=lambda: DecodedMap(
            slam_map.revision, slam_map.mission_identity, slam_map.tiles, ()
        )
    )
    return SimpleNamespace(
        client=SimpleNamespace(),
        session=_pose_session(robot_pose, floor_plan),
        cleaning_mode=CleaningMode.BOTH,
        coverage_setting=CoverageSetting.OPTIMAL,
        slam_map=slam_map,
        slam_history=runtime_fakes.mock_history(),
        cleaning_plans=SimpleNamespace(
            catalog=SimpleNamespace(
                areas=MagicMock(return_value={}),
                plans=MagicMock(return_value={}),
                selected_area=MagicMock(return_value=None),
                async_save_area=AsyncMock(),
                async_delete_area=AsyncMock(),
            ),
            planning=SimpleNamespace(
                preview=MagicMock(return_value={"rooms": [], "entries": []})
            ),
            history=SimpleNamespace(
                snapshot=MagicMock(return_value={"selected_plan": None}),
                running_run=MagicMock(return_value=None),
                next_run_estimate_seconds=MagicMock(return_value=None),
            ),
            ledger=SimpleNamespace(
                native=SimpleNamespace(
                    pending_reconciliation=MagicMock(return_value=None)
                ),
            ),
            control=SimpleNamespace(
                lock=MagicMock(
                    return_value=SimpleNamespace(locked=MagicMock(return_value=False))
                ),
                stop_pending=MagicMock(return_value=False),
            ),
            cadence=runtime_fakes.mock_cadence(),
            repository=runtime_fakes.mock_repository(),
        ),
    )


def _browser_session_key(runtime: SimpleNamespace) -> str:
    key = map_session_key(runtime)
    assert key is not None
    return key


def _hass(entry) -> SimpleNamespace:
    return SimpleNamespace(
        config_entries=SimpleNamespace(
            async_get_entry=MagicMock(return_value=entry),
            async_entries=MagicMock(return_value=[] if entry is None else [entry]),
        ),
        async_add_executor_job=AsyncMock(side_effect=lambda target: target()),
    )


def _request(
    hass,
    *,
    etag: str | None = None,
    prefer_cached: bool = False,
    admin: bool = True,
    path: str = "/",
):
    headers = {}
    if etag is not None:
        headers["If-None-Match"] = etag
    if prefer_cached:
        headers["X-Matic-Prefer-Cached"] = "1"
    request = make_mocked_request("GET", path, headers=headers, app={KEY_HASS: hass})
    request["hass_user"] = SimpleNamespace(is_admin=admin)
    return request


def _json_request(
    hass,
    method: str,
    body: object,
    path: str = "/",
    *,
    content_length: int | None = None,
):
    encoded = json.dumps(body).encode()
    request = make_mocked_request(
        method,
        path,
        headers={
            "Content-Type": "application/json",
            "Content-Length": str(content_length or len(encoded)),
        },
        app={KEY_HASS: hass},
    )
    request["hass_user"] = SimpleNamespace(is_admin=True)
    request._read_bytes = encoded
    return request


def _scene_metadata(manifest: bytes) -> dict[str, object]:
    metadata_bytes = int.from_bytes(manifest[12:16], "little")
    return json.loads(manifest[20 : 20 + metadata_bytes])


def _set_map_mission(runtime: SimpleNamespace, mission_id: int, revision: int) -> None:
    entry = synthetic_slam_entry(
        page_x=0,
        page_y=0,
        mission_id=mission_id,
    )
    tile = decode_slam_tile(entry)
    runtime.slam_map.mission_identity = SlamMapIdentity(
        tile.mission_token, tile.mission_id
    )
    runtime.slam_map.tiles = (tile,)
    runtime.slam_map.revision = revision


def _entry(
    runtime,
    *,
    domain: str = DOMAIN,
    state=ConfigEntryState.LOADED,
    entry_id: str = "entry",
):
    entry = SimpleNamespace(
        domain=domain,
        state=state,
        runtime_data=runtime,
        entry_id=entry_id,
        options={},
    )
    return entry


def _area_entry(area_id: str) -> dict[str, str]:
    return {
        "kind": "area",
        "area_id": area_id,
        "cleaning_mode": "vacuum",
        "coverage_setting": "quick",
        "smart_stop": False,
    }
