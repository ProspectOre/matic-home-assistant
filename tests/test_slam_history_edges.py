"""Saved-map history tests grouped by store, archive, and expiry behavior."""

from __future__ import annotations

import asyncio
import json
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, patch

import numpy as np
import pytest
from google.protobuf.message import DecodeError

from custom_components.matic_robot import slam_history_format as history_format
from custom_components.matic_robot.client.models import FloorPlan, Room
from custom_components.matic_robot.client.slam_tiles import (
    SlamStructureTile,
    decode_slam_tile,
)
from custom_components.matic_robot.scene_encoding import (
    _coverage_metadata,
    _room_floor_geometry,
    encode_slam_scene,
    parse_slam_scene_header,
)
from custom_components.matic_robot.slam_history import (
    SlamHistoryStore,
    _oldest_auto_victim,
)
from custom_components.matic_robot.slam_history_format import (
    _oldest_disposable_snapshot_index,
    build_snapshot,
    decode_history_state,
    enforce_history_bounds,
    valid_name,
)
from tests.slam_history_fixtures import _add, _capture, _scene
from tests.test_slam_map import synthetic_slam_entry


async def test_history_mutation_errors_and_all_lifecycle_actions(hass) -> None:
    store = SlamHistoryStore(hass, "history-action-edges")
    await store.async_load()
    first = await _add(store)
    second = await _add(store, 1, 6)

    for args in (
        ("", [first], store.generation, "invalid-history-action"),
        ("rename", [first, first], store.generation, "invalid-history-mutation"),
        ("rename", [None], store.generation, "invalid-history-mutation"),
        ("rename", [], store.generation, "invalid-history-mutation"),
        ("rename", ["missing"], store.generation, "history-record-not-found"),
    ):
        action, ids, generation, error = args
        with pytest.raises(ValueError, match=error):
            await store.async_mutate(
                action,
                ids,
                expected_generation=generation,
                request_id=f"bad-{len(store._requests)}-{action}",
                name="Valid",
            )

    kept = await store.async_mutate(
        "keep",
        [first],
        expected_generation=store.generation,
        request_id="keep-edge",
    )
    with pytest.raises(ValueError, match="request-id-reused"):
        await store.async_mutate(
            "rename",
            [first],
            expected_generation=kept["generation"],
            request_id="keep-edge",
            name="different request",
        )
    with pytest.raises(ValueError, match="not-kept"):
        await store.async_mutate(
            "unkeep",
            [second],
            expected_generation=store.generation,
            request_id="unkeep-auto",
        )
    with pytest.raises(ValueError, match="invalid-history-name"):
        await store.async_mutate(
            "rename",
            [first],
            expected_generation=store.generation,
            request_id="rename-empty",
            name="  \n ",
        )
    renamed = await store.async_mutate(
        "rename",
        [first],
        expected_generation=store.generation,
        request_id="rename-cleaned",
        name="  Kitchen    saved  ",
    )
    assert renamed["generation"] == store.generation
    assert (
        next(item for item in store.catalog() if item.record_id == first).name
        == "Kitchen saved"
    )
    with pytest.raises(ValueError, match="explicit-delete"):
        await store.async_mutate(
            "delete",
            [first],
            expected_generation=store.generation,
            request_id="delete-kept-denied",
        )

    await store.async_mutate(
        "delete",
        [first],
        expected_generation=store.generation,
        request_id="delete-kept-allowed",
        allow_kept=True,
    )
    retention = [
        (item.record_id, item.retention == "trash") for item in store.catalog()
    ]
    assert retention == [(first, True), (second, False)]
    assert store.usage()["trash_count"] == 1
    with pytest.raises(ValueError, match="in-trash"):
        await store.async_mutate(
            "keep",
            [first],
            expected_generation=store.generation,
            request_id="keep-trash",
        )
    with pytest.raises(ValueError, match="not-kept"):
        await store.async_mutate(
            "unkeep",
            [first],
            expected_generation=store.generation,
            request_id="unkeep-trash",
        )
    with pytest.raises(ValueError, match="in-trash"):
        await store.async_mutate(
            "rename",
            [first],
            expected_generation=store.generation,
            request_id="rename-trash",
            name="x",
        )
    with pytest.raises(ValueError, match="already-deleted"):
        await store.async_mutate(
            "delete",
            [first],
            expected_generation=store.generation,
            request_id="delete-trash",
        )
    with pytest.raises(ValueError, match="trash-expired"):
        await store.async_mutate(
            "restore",
            [first],
            expected_generation=store.generation,
            request_id="restore-expired",
            now=datetime.now(UTC) + timedelta(days=2),
        )
    with pytest.raises(ValueError, match="not-in-trash"):
        await store.async_mutate(
            "permanent_delete",
            [second],
            expected_generation=store.generation,
            request_id="purge-active",
        )
    with pytest.raises(ValueError, match="invalid-history-action"):
        await store.async_mutate(
            "unknown",
            [second],
            expected_generation=store.generation,
            request_id="unknown",
        )

    await store.async_mutate(
        "keep",
        [second],
        expected_generation=store.generation,
        request_id="keep-second",
    )
    await store.async_mutate(
        "unkeep",
        [second],
        expected_generation=store.generation,
        request_id="unkeep-second",
    )
    assert (
        next(item for item in store.catalog() if item.record_id == second).retention
        == "automatic"
    )

    await store.async_mutate(
        "pause_capture", [], expected_generation=store.generation, request_id="pause"
    )
    assert store.capture_paused
    await _capture(store, "resume_capture", "resume")
    assert not store.capture_paused
    await store.async_mutate(
        "permanent_delete",
        [first],
        expected_generation=store.generation,
        request_id="purge-trash",
    )
    assert all(item.retention != "trash" for item in store.catalog())
    await store.async_shutdown()


async def test_history_add_and_mutation_persist_failures_roll_back(hass) -> None:
    store = SlamHistoryStore(hass, "history-add-rollback")
    await store.async_load()
    store._store.async_save = AsyncMock(side_effect=OSError("disk full"))
    with pytest.raises(OSError, match="disk full"):
        await store.async_add(_scene(), 1)
    assert store.catalog() == ()
    assert store.generation == 0
    assert store.usage()["reserved_count"] == 0
    store._store.async_save = AsyncMock()
    await _add(store)
    await store.async_shutdown()

    expiring = SlamHistoryStore(hass, "history-expire-rollback")
    await expiring.async_load()
    record_id = await _add(expiring)
    await expiring.async_mutate(
        "delete",
        [record_id],
        expected_generation=expiring.generation,
        request_id="trash",
    )
    generation = expiring.generation
    expiring._store.async_save = AsyncMock(side_effect=OSError("disk full"))
    with pytest.raises(OSError, match="disk full"):
        await expiring.async_expire_trash(now=datetime.now(UTC) + timedelta(days=2))
    assert expiring.generation == generation
    assert any(item.retention == "trash" for item in expiring.catalog())
    expiring._store.async_save = AsyncMock()
    await expiring.async_shutdown()


async def test_history_mutation_rejects_closed_store_and_capture_victim_constraints(
    hass,
) -> None:
    closed = SlamHistoryStore(hass, "history-closed-mutation")
    await closed.async_load()
    await closed.async_shutdown()
    with pytest.raises(ValueError, match="store-closed"):
        await closed.async_mutate(
            "pause_capture",
            [],
            expected_generation=closed.generation,
            request_id="closed",
        )

    store = SlamHistoryStore(hass, "history-kept-capacity")
    await store.async_load()
    record_id = await _add(store)
    await store.async_mutate(
        "keep", [record_id], expected_generation=store.generation, request_id="keep"
    )
    with patch.object(history_format, "MAX_HISTORY_ITEMS", 1):
        assert (
            await store.async_add(
                _scene(1), 2, created_at=datetime(2026, 7, 26, 1, tzinfo=UTC)
            )
            is False
        )
    assert len(store.catalog()) == 1
    await store.async_shutdown()


async def test_history_scene_decode_is_revoked_after_catalog_mutation(hass) -> None:
    store = SlamHistoryStore(hass, "history-scene-revoked")
    await store.async_load()
    record_id = await _add(store)
    started = asyncio.Event()
    release = asyncio.Event()
    executor = hass.async_add_executor_job

    async def delayed_decode(function, *args):
        if function.__name__ == "decompress_scene":
            started.set()
            await release.wait()
        return await executor(function, *args)

    with patch.object(hass, "async_add_executor_job", delayed_decode):
        reading = asyncio.create_task(store.async_scene(record_id))
        await started.wait()
        await store.async_mutate(
            "delete",
            [record_id],
            expected_generation=store.generation,
            request_id="delete-active-reader",
        )
        release.set()
        assert await reading is None
    await store.async_shutdown()


async def test_history_scene_survives_unrelated_catalog_mutation(hass) -> None:
    store = SlamHistoryStore(hass, "history-scene-unrelated-mutation")
    await store.async_load()
    record_id = await _add(store)
    unrelated_id = await _add(store, page_x=1, minute=10)
    started = asyncio.Event()
    release = asyncio.Event()
    executor = hass.async_add_executor_job

    async def delayed_decode(function, *args):
        if function.__name__ == "decompress_scene":
            started.set()
            await release.wait()
        return await executor(function, *args)

    with patch.object(hass, "async_add_executor_job", delayed_decode):
        reading = asyncio.create_task(store.async_scene(record_id))
        await started.wait()
        await store.async_mutate(
            "keep",
            [unrelated_id],
            expected_generation=store.generation,
            request_id="keep-during-read",
        )
        release.set()
        assert await reading == _scene()
    await store.async_shutdown()


async def test_history_capacity_block_is_separate_and_recovers(hass) -> None:
    store = SlamHistoryStore(hass, "history-capacity-state")
    await store.async_load()
    with patch.object(history_format, "MAX_HISTORY_ITEMS", 1):
        record_id = await _add(store)
        await store.async_mutate(
            "keep",
            [record_id],
            expected_generation=store.generation,
            request_id="capacity-keep",
        )
        assert not store.capture_paused
        assert not await store.async_add(_scene(1), 2)
        assert store.capacity_blocked
        assert not store.capture_paused
        await _capture(store, "pause_capture", "capacity-pause")
        assert store.capture_paused and store.capacity_blocked
        await _capture(store, "resume_capture", "capacity-resume")
        assert not store.capture_paused and store.capacity_blocked
        await store.async_mutate(
            "delete",
            [record_id],
            expected_generation=store.generation,
            request_id="capacity-delete",
            allow_kept=True,
        )
        await store.async_mutate(
            "permanent_delete",
            [record_id],
            expected_generation=store.generation,
            request_id="capacity-purge",
        )
        assert not store.capacity_blocked
        assert await store.async_add(_scene(1), 3)
    await store.async_shutdown()


@pytest.mark.parametrize(
    ("action", "ids"),
    [(None, ["x"]), ("rename", []), ("rename", [None]), ("rename", ["x", "x"])],
)
async def test_history_mutation_rejects_malformed_selection(hass, action, ids) -> None:
    store = SlamHistoryStore(hass, "history-invalid-selection")
    await store.async_load()
    with pytest.raises(ValueError, match="invalid-history-mutation"):
        await store.async_mutate(
            action, ids, expected_generation=0, request_id="invalid", name="Name"
        )
    await store.async_shutdown()


def test_history_state_decoder_rejects_bad_salt_generation_and_requests() -> None:
    assert decode_history_state("bad") == (None, 0, False, {})
    decoded = decode_history_state(
        {
            "group_salt": "%%%",
            "generation": True,
            "capture_paused": "yes",
            "requests": {
                "ok": {"fingerprint": "f", "response": {"x": 1}},
                3: {"fingerprint": "f", "response": {}},
                "x" * 129: {"fingerprint": "f", "response": {}},
                "bad": {"fingerprint": 1, "response": {}},
            },
        }
    )
    assert decoded == (None, 0, False, {"ok": ("f", {"x": 1})})


def test_oldest_automatic_victim_skips_kept_readers_and_reserved_records(hass) -> None:
    store = SlamHistoryStore(hass, "victim-selection")
    first_id = "a" * 32
    second_id = "b" * 32
    first = store.__class__.__new__(store.__class__)
    del first
    from custom_components.matic_robot.slam_history_format import build_snapshot

    created = datetime(2026, 7, 26, tzinfo=UTC)
    a = build_snapshot(_scene(), 1, created, None)
    b = build_snapshot(_scene(1), 2, created + timedelta(minutes=1), None)
    from dataclasses import replace

    a = replace(a, record_id=first_id)
    b = replace(b, record_id=second_id, retention="kept")
    assert _oldest_auto_victim([a, b], {first_id: 1}, set()) is None
    assert _oldest_auto_victim([a, b], {}, {first_id}) is None


def test_structure_coverage_encoding_marks_unavailable_invalid_and_large(
    monkeypatch,
) -> None:
    tile = decode_slam_tile(synthetic_slam_entry())
    structure = SlamStructureTile(0, 0, tile.mission_token, b"x", b"")
    assert _coverage_metadata((), 0, 0, 32, 32)["status"] == "unavailable"
    assert _coverage_metadata((structure,), 0, 0, 32, 32)["status"] == "invalid"
    valid = SlamStructureTile(0, 0, tile.mission_token, bytes(1024), b"")
    monkeypatch.setattr(
        "custom_components.matic_robot.scene_encoding.MAX_COVERAGE_MASK_BYTES", 0
    )
    assert _coverage_metadata((valid,), 0, 0, 32, 32)["status"] == "too_large"


async def test_history_capture_refuses_unusable_capacity_and_bounds_reservation(hass):
    store = SlamHistoryStore(hass, "history-unusable-victims")
    await store.async_load()
    monkeypatch = patch.object(history_format, "MAX_HISTORY_ITEMS", 0)
    with monkeypatch:
        store._reserve_capture = lambda *_args: []
        assert await store.async_add(_scene(), 1) is False
    await store.async_shutdown()


def test_history_name_bounds_and_loaded_item_bounds():
    for name in (None, "  ", "x" * 129):
        with pytest.raises(ValueError, match="invalid-history-name"):
            valid_name(name)

    snapshots = [
        build_snapshot(
            _scene(index),
            index + 1,
            datetime(2026, 7, 26, tzinfo=UTC) + timedelta(minutes=index),
            f"{index + 1:064x}",
        )
        for index in range(3)
    ]
    assert _oldest_disposable_snapshot_index(snapshots) == 0
    duplicate = [
        snapshots[0],
        replace(snapshots[1], mission_token=snapshots[0].mission_token),
    ]
    assert _oldest_disposable_snapshot_index(duplicate) == 0
    with patch.object(history_format, "MAX_HISTORY_ITEMS", 2):
        enforce_history_bounds(snapshots)
    assert [item.revision for item in snapshots] == [2, 3]


def test_scene_encoder_error_limits_and_metadata_fallback(monkeypatch):
    tile = decode_slam_tile(synthetic_slam_entry())
    with pytest.raises(DecodeError, match="no photorealistic"):
        encode_slam_scene(())
    with pytest.raises(DecodeError, match="bounds"):
        encode_slam_scene((tile,), max_points=0)
    monkeypatch.setattr(
        "custom_components.matic_robot.scene_encoding.MAX_SCENE_SPAN", 1
    )
    with pytest.raises(DecodeError, match="too wide"):
        encode_slam_scene((tile,))
    monkeypatch.setattr(
        "custom_components.matic_robot.scene_encoding.MAX_SCENE_SPAN", 65_536
    )

    blank = replace(
        tile,
        floor_rgba=bytes(len(tile.floor_rgba)),
        surface_bits=bytes(len(tile.surface_bits)),
    )
    with pytest.raises(DecodeError, match="no visible"):
        encode_slam_scene((blank,))
    no_rgb = decode_slam_tile(synthetic_slam_entry(with_rgb=False))
    assert parse_slam_scene_header(encode_slam_scene((no_rgb,))).point_count > 0

    empty_room = Room("empty", "Empty", "empty", b"empty", ())
    plan = FloorPlan(1, "partition", b"partition", (empty_room,))
    assert (
        parse_slam_scene_header(encode_slam_scene((tile,), floor_plan=plan)).point_count
        > 0
    )
    assert (
        _room_floor_geometry(
            [[0, 0], [4, 0], [4, 4], [0, 4]], np.zeros((8, 8), dtype=bool)
        )
        is None
    )

    structure = SlamStructureTile(0, 0, "a" * 64, bytes(1024), b"")
    monkeypatch.setattr(
        "custom_components.matic_robot.scene_encoding._coverage_metadata",
        lambda *_: {"oversize": "x" * 600},
    )
    monkeypatch.setattr(
        "custom_components.matic_robot.scene_encoding.MAX_SCENE_METADATA_BYTES", 500
    )
    fallback = encode_slam_scene((tile,), structure_tiles=(structure,))
    header = parse_slam_scene_header(fallback)
    from custom_components.matic_robot.scene_encoding import _SCENE_HEADER

    metadata = json.loads(
        fallback[_SCENE_HEADER.size : _SCENE_HEADER.size + header.metadata_bytes]
    )
    assert metadata["coverage"]["status"] == "too_large"
    monkeypatch.setattr(
        "custom_components.matic_robot.scene_encoding.MAX_SCENE_METADATA_BYTES", 50
    )
    with pytest.raises(DecodeError, match="metadata exceeds"):
        encode_slam_scene((tile,), structure_tiles=(structure,))


def test_structure_coverage_skips_tiles_outside_scene_and_headers_are_checked():
    tile = decode_slam_tile(synthetic_slam_entry())
    outside = SlamStructureTile(99, 99, tile.mission_token, bytes(1024), b"")
    coverage = _coverage_metadata((outside,), 0, 0, 32, 32)
    assert coverage["status"] == "verified"
    assert coverage["observed_cells"] == 0
    with pytest.raises(DecodeError, match="incomplete"):
        parse_slam_scene_header(b"short")
    with pytest.raises(DecodeError, match="invalid"):
        parse_slam_scene_header(bytes(24))
