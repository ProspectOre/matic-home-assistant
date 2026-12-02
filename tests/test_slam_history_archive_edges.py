"""Saved-map history tests grouped by store, archive, and expiry behavior."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import zlib
from unittest.mock import AsyncMock, patch

import pytest

from custom_components.matic_robot import slam_history_format as history_format
from custom_components.matic_robot.client.slam_tiles import (
    SlamStructureTile,
)
from custom_components.matic_robot.scene_encoding import (
    _coverage_metadata,
)
from custom_components.matic_robot.slam_history import (
    SlamHistoryStore,
)
from custom_components.matic_robot.slam_history_format import (
    _validate_coverage,
)
from tests.slam_history_fixtures import _add, _broken_archive, _capture, _scene


async def test_history_archive_export_validation_and_size_limits(hass) -> None:
    store = SlamHistoryStore(hass, "history-export-errors")
    await store.async_load()
    record_id = await _add(store)
    generation = store.generation
    for ids, expected, error in (
        ([], generation, "invalid-history-export-selection"),
        ([record_id, record_id], generation, "invalid-history-export-selection"),
        ([record_id], True, "invalid-history-export-selection"),
        (["missing"], generation, "history-record-not-found"),
    ):
        with pytest.raises(ValueError, match=error):
            await store.async_export(ids, expected_generation=expected)
    with pytest.raises(ValueError, match="generation-conflict"):
        await store.async_export([record_id], expected_generation=generation - 1)
    await store.async_export([record_id], expected_generation=generation)
    await store.async_mutate(
        "delete",
        [record_id],
        expected_generation=store.generation,
        request_id="export-trash",
    )
    with pytest.raises(ValueError, match="record-not-found"):
        await store.async_export([record_id], expected_generation=store.generation)

    active = SlamHistoryStore(hass, "history-export-json-size")
    await active.async_load()
    active_id = await _add(active)
    record = active.catalog()[0]
    encoded_len = len(base64.b64encode(record.compressed))
    with patch.object(history_format, "MAX_ARCHIVE_BYTES", encoded_len + 1):
        with pytest.raises(ValueError, match="archive-too-large"):
            await active.async_export(
                [active_id], expected_generation=active.generation
            )
    await store.async_shutdown()
    await active.async_shutdown()


@pytest.mark.parametrize(
    "archive",
    [
        None,
        {"format": "other", "version": 1, "records": []},
        {"format": "matic-map-archive", "version": 2, "records": []},
        {"format": "matic-map-archive", "version": 1, "records": [], "extra": 1},
        {"format": "matic-map-archive", "version": 1, "records": "not-list"},
        {"format": "matic-map-archive", "version": 1, "records": []},
        {"format": "matic-map-archive", "version": 1, "records": [None]},
    ],
)
async def test_history_archive_rejects_invalid_envelopes(hass, archive) -> None:
    store = SlamHistoryStore(hass, "history-invalid-archive")
    await store.async_load()
    with pytest.raises(ValueError, match="invalid-history-archive"):
        await store.async_import(archive, expected_generation=0, request_id="invalid")
    await store.async_shutdown()


@pytest.mark.parametrize(
    "override, message",
    [
        ({"scene_zlib_base64": "%%%"}, "invalid-history-archive-record"),
        ({"sha256": "0" * 64}, "invalid-history-archive-record"),
        ({"created_at": "2026-07-26T12:00:00"}, "invalid-history-archive-record"),
        ({"created_at": "0001-01-01T00:00:00+23:59"}, "invalid-history-archive-record"),
        ({"created_at": "9999-12-31T23:59:59-23:59"}, "invalid-history-archive-record"),
        ({"source_id": "x" * 129}, "invalid-history-archive-record"),
        ({"unknown": "field"}, "invalid-history-archive-record"),
        (
            {"scene_zlib_base64": base64.b64encode(b"broken-zlib").decode()},
            "invalid-history-archive-record",
        ),
    ],
)
async def test_history_archive_rejects_corrupt_records(hass, override, message) -> None:
    store = SlamHistoryStore(hass, "history-corrupt-archive")
    await store.async_load()
    archive = _broken_archive(_scene(), **override)
    with pytest.raises(ValueError, match=message):
        await store.async_import(archive, expected_generation=0, request_id="corrupt")
    assert store.catalog() == ()
    await store.async_shutdown()


async def test_history_import_generation_and_request_identity_conflicts(hass) -> None:
    store = SlamHistoryStore(hass, "history-import-conflicts")
    await store.async_load()
    archive = _broken_archive(_scene())
    with pytest.raises(ValueError, match="invalid-history-archive"):
        await store.async_import(archive, expected_generation=True, request_id="bool")
    with pytest.raises(ValueError, match="invalid-history-archive"):
        await store.async_import(archive, expected_generation=0, request_id="")
    with pytest.raises(ValueError, match="invalid-history-archive"):
        await store.async_import(
            {
                "format": "matic-map-archive",
                "version": 1,
                "records": [],
                "bad": object(),
            },
            expected_generation=0,
            request_id="obj",
        )

    await store.async_import(archive, expected_generation=0, request_id="same-id")
    with pytest.raises(ValueError, match="request-id-reused"):
        await store.async_import(
            _broken_archive(_scene(1)), expected_generation=0, request_id="same-id"
        )
    await store.async_shutdown()


async def test_history_export_rejects_selected_compressed_record_over_archive_cap(hass):
    store = SlamHistoryStore(hass, "history-export-cap")
    await store.async_load()
    record_id = await _add(store)
    with patch.object(history_format, "MAX_ARCHIVE_BYTES", 1):
        with pytest.raises(ValueError, match="archive-too-large"):
            await store.async_export([record_id], expected_generation=store.generation)
    await store.async_shutdown()


async def test_history_archive_import_json_quota_rollback_and_idempotent_race(
    hass,
) -> None:
    store = SlamHistoryStore(hass, "history-import-rollback")
    await store.async_load()
    archive = _broken_archive(_scene())
    with pytest.raises(ValueError, match="invalid-history-archive"):
        await store.async_import(
            {"records": [object()]}, expected_generation=0, request_id="bad-json"
        )

    quota_store = SlamHistoryStore(hass, "history-import-quota")
    await quota_store.async_load()
    await _add(quota_store)
    with patch.object(history_format, "MAX_HISTORY_ITEMS", 1):
        with pytest.raises(ValueError, match="quota-exceeded"):
            await quota_store.async_import(
                archive, expected_generation=quota_store.generation, request_id="quota"
            )
    assert len(quota_store.catalog()) == 1
    await quota_store.async_shutdown()

    store._store.async_save = AsyncMock(side_effect=OSError("disk full"))
    with pytest.raises(OSError, match="disk full"):
        await store.async_import(
            archive, expected_generation=0, request_id="rollback-import"
        )
    assert store.catalog() == ()
    assert store.generation == 0

    store._store.async_save = AsyncMock()
    starts = 0
    both_started = asyncio.Event()
    release = asyncio.Event()
    executor = hass.async_add_executor_job

    async def delayed_decode(function, *args):
        nonlocal starts
        if function.__name__ == "import_records":
            starts += 1
            if starts == 2:
                both_started.set()
            await release.wait()
        return await executor(function, *args)

    with patch.object(hass, "async_add_executor_job", delayed_decode):
        first = asyncio.create_task(
            store.async_import(archive, expected_generation=0, request_id="raced")
        )
        second = asyncio.create_task(
            store.async_import(archive, expected_generation=0, request_id="raced")
        )
        await asyncio.wait_for(both_started.wait(), 2)
        release.set()
        first_result, second_result = await asyncio.gather(first, second)
    assert first_result == second_result
    assert len(store.catalog()) == 1
    await store.async_shutdown()


async def test_history_import_rejects_stale_or_closed_store(hass):
    archive = _broken_archive(_scene())
    store = SlamHistoryStore(hass, "history-import-stale")
    await store.async_load()
    with pytest.raises(ValueError, match="generation-conflict"):
        await store.async_import(archive, expected_generation=1, request_id="stale")
    await store.async_shutdown()

    closed = SlamHistoryStore(hass, "history-import-closed")
    await closed.async_load()
    await closed.async_shutdown()
    with pytest.raises(ValueError, match="generation-conflict"):
        await closed.async_import(archive, expected_generation=0, request_id="closed")


async def test_history_import_second_commit_rechecks_generation_and_idempotency(hass):
    archive = _broken_archive(_scene())
    store = SlamHistoryStore(hass, "history-import-generation-recheck")
    await store.async_load()
    started = asyncio.Event()
    release = asyncio.Event()
    executor = hass.async_add_executor_job

    async def delayed_decode(function, *args):
        if function.__name__ == "import_records":
            started.set()
            await release.wait()
        return await executor(function, *args)

    with patch.object(hass, "async_add_executor_job", delayed_decode):
        importing = asyncio.create_task(
            store.async_import(
                archive, expected_generation=0, request_id="generation-recheck"
            )
        )
        await started.wait()
        await _capture(store, "pause_capture", "generation-change")
        release.set()
        with pytest.raises(ValueError, match="generation-conflict"):
            await importing
    await store.async_shutdown()

    reused = SlamHistoryStore(hass, "history-import-reused-race-edges")
    await reused.async_load()
    archives = [_broken_archive(_scene()), _broken_archive(_scene(1))]
    count = 0
    both_started = asyncio.Event()
    release_decode = asyncio.Event()

    async def wait_for_both(function, *args):
        nonlocal count
        if function.__name__ == "import_records":
            count += 1
            if count == 2:
                both_started.set()
            await release_decode.wait()
        return await executor(function, *args)

    with patch.object(hass, "async_add_executor_job", wait_for_both):
        tasks = [
            asyncio.create_task(
                reused.async_import(
                    candidate, expected_generation=0, request_id="same-id"
                )
            )
            for candidate in archives
        ]
        await asyncio.wait_for(both_started.wait(), 2)
        release_decode.set()
        results = await asyncio.gather(*tasks, return_exceptions=True)
    assert sum(isinstance(item, ValueError) for item in results) == 1
    assert len(reused.catalog()) == 1
    await reused.async_shutdown()


def test_history_coverage_validation_rejects_shape_digest_and_stream_errors():
    tile = SlamStructureTile(0, 0, "a" * 64, bytes(1024), b"")
    base = _coverage_metadata((tile,), 0, 0, 32, 32)
    assert _validate_coverage(base, [0, 0], 0.015, [32, 32])["diff_eligible"]
    assert not _validate_coverage({**base, "version": 2}, [0, 0], 0.015, [32, 32])[
        "diff_eligible"
    ]
    expanded = {**base, "span_cells": [4097, 1025]}
    assert (
        _validate_coverage(expanded, [0, 0], 0.015, [4097, 1025])["status"]
        == "too_large"
    )
    for coverage in (
        {**base, "observed_cells": True},
        {**base, "mask_sha256": "0" * 64},
        {
            **base,
            "mask_zlib_base64": base64.b64encode(b"bad-zlib").decode(),
            "mask_sha256": hashlib.sha256(b"bad-zlib").hexdigest(),
        },
        {
            **base,
            "mask_zlib_base64": base64.b64encode(
                zlib.compress(bytes(128)) + b"tail"
            ).decode(),
            "mask_sha256": hashlib.sha256(
                zlib.compress(bytes(128)) + b"tail"
            ).hexdigest(),
        },
    ):
        assert (
            _validate_coverage(coverage, [0, 0], 0.015, [32, 32])["status"] == "invalid"
        )
    assert not _validate_coverage(
        {**base, "observed_cells": 0}, [0, 0], 0.015, [32, 32]
    )["diff_eligible"]
