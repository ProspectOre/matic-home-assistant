"""Verified map frame keys stay private local-history metadata."""

import base64
import hashlib
import zlib
from datetime import UTC, datetime, timedelta

import pytest
from google.protobuf.message import DecodeError

from custom_components.matic_robot.slam_history import SlamHistoryStore
from custom_components.matic_robot.slam_history_format import (
    build_snapshot,
    decode_history,
    map_session_key_for_frame,
)
from custom_components.matic_robot.slam_history_view import _history_metadata
from tests import runtime_fakes
from tests.test_slam_history import _scene


def test_history_metadata_exposes_only_known_local_map_session_keys() -> None:
    key = "a" * 64
    local = runtime_fakes.saved_map(snapshot_id="1" * 24, map_session_key=key)
    legacy = runtime_fakes.saved_map(snapshot_id="2" * 24)
    imported = runtime_fakes.saved_map(
        snapshot_id="3" * 24, imported=True, map_session_key="b" * 64
    )
    trashed = runtime_fakes.saved_map(
        snapshot_id="4" * 24, retention="trash", map_session_key="c" * 64
    )

    metadata = _history_metadata("entry", (local, legacy, imported, trashed))

    assert len(metadata) == 3
    assert metadata[0]["map_session_key"] == key
    assert "map_session_key" not in metadata[1]
    assert "map_session_key" not in metadata[2]


async def test_automatic_capture_replaces_only_within_the_same_frame(hass) -> None:
    store = SlamHistoryStore(hass, "automatic-frame-history")
    await store.async_load()
    stamp = datetime(2026, 7, 26, tzinfo=UTC)
    mission = "a" * 64
    frames = ("b" * 64, "c" * 64)
    for frame in frames:
        assert await store.async_add(
            _scene(), 1, created_at=stamp, mission_token=mission, map_session_key=frame
        )
    first, second = store.catalog()
    assert first.snapshot_id == second.snapshot_id
    assert first.record_id != second.record_id
    assert await store.async_add(
        _scene(page_x=1),
        2,
        created_at=stamp + timedelta(seconds=1),
        mission_token=mission,
        map_session_key=frames[1],
    )
    assert store.catalog()[0].record_id == first.record_id
    assert [item.revision for item in store.catalog()] == [1, 2]
    await store.async_shutdown()

    reloaded = SlamHistoryStore(hass, "automatic-frame-history")
    await reloaded.async_load()
    assert tuple(item.map_session_key for item in reloaded.catalog()) == frames
    await reloaded.async_shutdown()


@pytest.mark.parametrize(
    ("mission_id", "partition"), [(None, b"room"), (True, b"room"), (1, None)]
)
def test_map_session_key_requires_an_exact_typed_frame(mission_id, partition) -> None:
    assert map_session_key_for_frame(mission_id, partition) is None


def test_stored_history_repairs_malformed_and_imported_map_session_keys() -> None:
    scene = _scene()
    item = {
        "id": hashlib.sha256(scene).hexdigest()[:24],
        "created_at": "2026-07-26T00:00:00+00:00",
        "revision": 1,
        "point_count": 1025,
        "scene": base64.b64encode(zlib.compress(scene)).decode(),
    }
    malformed, dirty = decode_history(
        {"snapshots": [{**item, "map_session_key": "not-a-key"}]}
    )
    assert dirty is True and malformed[0].map_session_key is None
    imported, dirty = decode_history(
        {"snapshots": [{**item, "map_session_key": "a" * 64, "imported": True}]}
    )
    assert dirty is True and imported[0].map_session_key is None


@pytest.mark.parametrize(
    ("revision", "created_at", "mission_token", "map_session_key", "message"),
    [
        (-1, datetime(2026, 7, 26, tzinfo=UTC), None, None, "revision"),
        (1, datetime(2026, 7, 26), None, None, "time zone"),
        (1, datetime(2026, 7, 26, tzinfo=UTC), "invalid", None, "mission token"),
        (1, datetime(2026, 7, 26, tzinfo=UTC), None, "invalid", "map session key"),
    ],
)
def test_build_snapshot_rejects_invalid_metadata(
    revision, created_at, mission_token, map_session_key, message
) -> None:
    with pytest.raises(DecodeError, match=message):
        build_snapshot(
            _scene(),
            revision,
            created_at,
            mission_token,
            map_session_key=map_session_key,
        )
