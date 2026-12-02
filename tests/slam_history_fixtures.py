"""Synthetic saved-map scenes and history inputs shared by tests."""

from __future__ import annotations

import base64
import hashlib
import zlib
from datetime import UTC, datetime, timedelta

from custom_components.matic_robot.client.slam_tiles import decode_slam_tile
from custom_components.matic_robot.scene_encoding import encode_slam_scene
from custom_components.matic_robot.slam_history import SlamHistoryStore
from tests.test_slam_map import synthetic_slam_entry


def _scene(page_x: int = 0) -> bytes:
    return encode_slam_scene((decode_slam_tile(synthetic_slam_entry(page_x=page_x)),))


def _broken_archive(scene: bytes, **overrides):
    compressed = zlib.compress(scene)
    item = {
        "source_id": "source-1",
        "created_at": "2026-07-26T12:00:00+00:00",
        "name": "Kitchen",
        "sha256": hashlib.sha256(compressed).hexdigest(),
        "scene_zlib_base64": base64.b64encode(compressed).decode("ascii"),
        "frame": {},
    }
    item.update(overrides)
    return {"format": "matic-map-archive", "version": 1, "records": [item]}


async def _add(store: SlamHistoryStore, page_x: int = 0, minute: int = 0) -> str:
    now = datetime(2026, 7, 26, tzinfo=UTC) + timedelta(minutes=minute)
    assert await store.async_add(_scene(page_x), page_x + 1, created_at=now)
    return store.catalog()[-1].record_id


async def _capture(store: SlamHistoryStore, action: str, request_id: str) -> None:
    await store.async_mutate(
        action, (), request_id=request_id, expected_generation=store.generation
    )
