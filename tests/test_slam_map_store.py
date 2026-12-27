"""Persistence, truncation and coverage of the private map."""

from __future__ import annotations

import asyncio
import base64
from dataclasses import replace
from threading import get_ident
from unittest.mock import AsyncMock, patch

import pytest

from custom_components.matic_robot import slam_map_store as slam_map_store_module
from custom_components.matic_robot import slam_snapshot as snapshot_codec
from custom_components.matic_robot.client.models import FloorPlan, HermesCollectionEntry
from custom_components.matic_robot.slam_map_store import (
    MAX_HEALTH_COUNTER,
    SlamMapStore,
)
from tests.ha_versions import writes_atomically
from tests.slam_store_probes import saved_snapshot, stored_bytes
from tests.test_slam_map import synthetic_slam_entry, synthetic_structure_entry


async def test_slam_map_store_round_trips_replaces_and_removes(hass) -> None:
    store = SlamMapStore(hass, "synthetic-entry")
    assert writes_atomically(store._pages._index)
    await store.async_load()
    entry = synthetic_slam_entry()

    with patch("custom_components.matic_robot.slam_map_store.SAVE_DELAY_SECONDS", 0):
        tile = await store.async_add(entry)
    await asyncio.sleep(0)
    await hass.async_block_till_done()
    assert store.tile_count == 1
    assert tuple(store._entries.values()) == (entry,)
    assert store.revision == 1
    assert (await store.async_decoded_map()).tiles == (tile,)
    assert store.mission_identity is not None
    assert store.mission_identity.mission_id == 0x1234ABCD
    assert not store.floor_plan_is_current(
        FloorPlan(0x1234ABCD, "partition", b"partition", ())
    )
    await store.async_add_structure(synthetic_structure_entry())
    assert store.floor_plan_is_current(
        FloorPlan(0x1234ABCD, "partition", b"partition", ())
    )
    assert not store.floor_plan_is_current(FloorPlan(2, "partition", b"partition", ()))

    await store.async_add(entry)
    assert store.revision == 2

    restored = SlamMapStore(hass, "synthetic-entry")
    await restored.async_load()
    assert restored.tile_count == 1
    assert restored.revision == 1
    assert restored.mission_identity == store.mission_identity

    replacement = synthetic_slam_entry(mission_id=2)
    with patch("custom_components.matic_robot.slam_map_store.SAVE_DELAY_SECONDS", 0):
        await restored.async_add(replacement)
        await restored.async_add_structure(synthetic_structure_entry(mission_id=2))
    await asyncio.sleep(0)
    await hass.async_block_till_done()
    assert restored.tile_count == 1
    assert restored.revision == 2
    (restored_tile,) = (await restored.async_decoded_map()).tiles
    assert restored_tile.mission_token != tile.mission_token
    assert restored.mission_identity is not None
    assert restored.mission_identity.mission_id == 2

    await restored.async_remove()
    assert restored.tile_count == 0
    assert restored.revision == 3

    empty = SlamMapStore(hass, "synthetic-entry")
    await empty.async_load()
    assert empty.tile_count == 0


async def test_slam_map_store_revalidates_a_persisted_map_before_live_use(hass) -> None:
    """A restart must not advertise a retained map as the robot's live map."""
    floor_plan = FloorPlan(0x1234ABCD, "partition", b"partition", ())
    photo = synthetic_slam_entry()
    structure = synthetic_structure_entry()
    store = SlamMapStore(hass, "restart-provenance-entry")
    await store.async_load()

    with patch("custom_components.matic_robot.slam_map_store.SAVE_DELAY_SECONDS", 0):
        await store.async_add(photo)
        await store.async_add_structure(structure)
    await asyncio.sleep(0)
    await hass.async_block_till_done()
    assert store.floor_plan_is_current(floor_plan)

    restored = SlamMapStore(hass, "restart-provenance-entry")
    await restored.async_load()
    restored_revision = restored.revision
    assert restored.mission_identity == store.mission_identity
    assert restored.map_complete is False
    assert not restored.floor_plan_is_current(floor_plan)

    await restored.async_add(photo)
    assert not restored.floor_plan_is_current(floor_plan)
    await restored.async_add_structure(structure)

    assert restored.floor_plan_is_current(floor_plan)
    assert restored.revision == restored_revision + 1


async def test_slam_map_store_ignores_corrupt_private_cache(hass) -> None:
    store = SlamMapStore(hass, "corrupt-entry")
    await store._pages._legacy.async_save(
        {
            "tiles": [
                {"key": "not base64!", "value": "also invalid"},
                {"key": "a2V5"},
            ]
        }
    )

    await store.async_load()

    assert store.tile_count == 0
    assert (await store.async_decoded_map()).tiles == ()
    assert store.health.state == "degraded"
    assert store.health.invalid_tiles == 2

    await store._pages._legacy.async_save(
        {"tiles": "invalid", "structure_tiles": [None]}
    )
    await store.async_load()
    assert store.health.invalid_tiles == 2


async def test_slam_map_store_resets_missions_and_enforces_load_bound(hass) -> None:
    store = SlamMapStore(hass, "mission-entry")
    first = synthetic_slam_entry(mission=b"first")
    second = synthetic_slam_entry(mission=b"second", page_x=7)
    await store._pages._legacy.async_save(
        {
            "tiles": [
                {
                    "key": base64.b64encode(item.key).decode(),
                    "value": base64.b64encode(item.value).decode(),
                }
                for item in (first, second)
            ]
        }
    )

    await store.async_load()
    assert store.tile_count == 1
    assert store._digests.layer(False).keys() == store._entries.keys() == {"7:-1"}

    bounded = SlamMapStore(hass, "mission-entry")
    with patch("custom_components.matic_robot.slam_map_store.MAX_STORED_BYTES", 1):
        await bounded.async_load()
    assert bounded.tile_count == 0
    assert bounded._digests.layer(False) == {}
    assert bounded.map_complete is False
    assert bounded.health.state == "truncated"


async def test_slam_map_store_reports_and_persists_truncation(hass) -> None:
    store = SlamMapStore(hass, "bounded-entry")
    await store.async_load()

    with (
        patch("custom_components.matic_robot.slam_map_store.MAX_TILES", 0),
        patch("custom_components.matic_robot.slam_map_store.SAVE_DELAY_SECONDS", 0),
    ):
        await store.async_add(synthetic_slam_entry())
    await asyncio.sleep(0)
    await hass.async_block_till_done()

    assert store.tile_count == 0
    assert store.map_complete is False
    assert store.health.state == "truncated"
    assert store.health.dropped_photo_tiles == 1

    restored = SlamMapStore(hass, "bounded-entry")
    await restored.async_load()
    assert restored.health.truncated is True
    assert restored.health.dropped_photo_tiles == 1

    await restored.async_add(synthetic_slam_entry(mission=b"next-mission"))
    await restored.async_add_structure(
        synthetic_structure_entry(mission=b"next-mission")
    )
    assert restored.health.truncated is False
    assert restored.health.dropped_photo_tiles == 0


async def test_slam_map_store_round_trips_integrated_pages(hass) -> None:
    store = SlamMapStore(hass, "structure-entry")
    await store.async_load()
    entry = synthetic_structure_entry()

    with patch("custom_components.matic_robot.slam_map_store.SAVE_DELAY_SECONDS", 0):
        tile = await store.async_add_structure(entry)
    await asyncio.sleep(0)
    await hass.async_block_till_done()
    assert store.structure_tile_count == 1
    assert tuple(store._structure_entries.values()) == (entry,)
    assert (await store.async_decoded_map()).structure_tiles == (tile,)

    await store.async_add_structure(entry)
    assert store.revision == 1

    restored = SlamMapStore(hass, "structure-entry")
    await restored.async_load()
    assert restored.structure_tile_count == 1
    assert restored.revision == 1


async def test_slam_map_store_validates_integrated_cache_on_load(hass) -> None:
    store = SlamMapStore(hass, "structure-load-entry")
    photo = synthetic_slam_entry(mission=b"first")
    structure = synthetic_structure_entry(mission=b"second")
    await store._pages._legacy.async_save(
        {
            "tiles": [
                {
                    "key": base64.b64encode(photo.key).decode(),
                    "value": base64.b64encode(photo.value).decode(),
                }
            ],
            "structure_tiles": [
                {"key": "not base64!", "value": "also invalid"},
                {
                    "key": base64.b64encode(structure.key).decode(),
                    "value": base64.b64encode(structure.value).decode(),
                },
            ],
        }
    )

    await store.async_load()

    assert store.tile_count == 1
    assert store.structure_tile_count == 0
    assert tuple(store._entries.values()) == (photo,)

    bounded = SlamMapStore(hass, "structure-load-entry")
    with patch("custom_components.matic_robot.slam_map_store.MAX_STORED_BYTES", 1):
        await bounded.async_load()
    assert bounded.structure_tile_count == 0
    assert bounded.health.dropped_structure_tiles == 1


async def test_unchanged_raw_tile_replacement_cannot_exceed_cache_byte_limit(
    hass,
) -> None:
    store = SlamMapStore(hass, "bounded-unchanged-raw-replacement")
    entry = synthetic_slam_entry()
    replacement = HermesCollectionEntry(
        entry.key,
        entry.value + b"\xf2\x01\x32" + b"x" * 50,
    )
    byte_limit = len(entry.key) + len(entry.value) + 10
    await store.async_load()

    with (
        patch(
            "custom_components.matic_robot.slam_map_store.MAX_STORED_BYTES", byte_limit
        ),
        patch("custom_components.matic_robot.slam_map_store.SAVE_DELAY_SECONDS", 0),
    ):
        await store.async_add(entry)
        await store.async_add(replacement)

    assert stored_bytes(store._entries, {}) <= byte_limit
    assert store.tile_count == 0
    assert store.health.truncated is True


async def test_slam_map_store_structure_promotes_mission_and_enforces_bounds(
    hass,
) -> None:
    store = SlamMapStore(hass, "structure-bounds-entry")
    await store.async_add(synthetic_slam_entry(mission=b"first"))
    await store.async_add_structure(synthetic_structure_entry(mission=b"second"))
    await store.async_add(synthetic_slam_entry(mission=b"second"))
    assert store.tile_count == 1
    assert store.structure_tile_count == 1

    with patch("custom_components.matic_robot.slam_map_store.MAX_TILES", 0):
        await store.async_add_structure(
            synthetic_structure_entry(page_x=3, mission=b"second")
        )
    assert store.structure_tile_count == 0
    assert store.health.truncated is True

    with patch("custom_components.matic_robot.slam_map_store.MAX_STORED_BYTES", 1):
        await store.async_add_structure(
            synthetic_structure_entry(page_x=4, mission=b"second")
        )
    assert store.structure_tile_count == 0


async def test_slam_map_store_reports_complete_only_after_balanced_settle(hass) -> None:
    store = SlamMapStore(hass, "complete-entry")
    assert store.map_complete is False
    photo = synthetic_slam_entry()
    structure = synthetic_structure_entry()

    with patch(
        "custom_components.matic_robot.slam_map_store.monotonic", return_value=1
    ):
        await store.async_add(photo)
        await store.async_add_structure(structure)

    with patch(
        "custom_components.matic_robot.slam_map_store.monotonic", return_value=2
    ):
        refined_photo = synthetic_slam_entry(surface_height=8)
        await store.async_add(refined_photo)
        assert store.map_complete is False

    with patch(
        "custom_components.matic_robot.slam_map_store.monotonic", return_value=5
    ):
        assert store.map_complete is True

    # Firmware can replay a page with changing unknown protobuf metadata even
    # though every decoded pixel/voxel is identical. That must not invalidate a
    # settled scene or advance its content revision.
    revision = store.revision
    wire_metadata = b"\x98\x06\x01"
    with patch(
        "custom_components.matic_robot.slam_map_store.monotonic", return_value=6
    ):
        await store.async_add(
            replace(refined_photo, value=refined_photo.value + wire_metadata)
        )
        await store.async_add_structure(
            replace(structure, value=structure.value + wire_metadata)
        )
    assert store.revision == revision
    assert store.map_complete is True

    await store.async_add(synthetic_slam_entry(page_x=3))
    with patch(
        "custom_components.matic_robot.slam_map_store.monotonic", return_value=6
    ):
        assert store.map_complete is False

    with patch(
        "custom_components.matic_robot.slam_map_store.monotonic", return_value=7
    ):
        await store.async_add_structure(synthetic_structure_entry(page_x=3))
        assert store.map_complete is False

    with patch(
        "custom_components.matic_robot.slam_map_store.monotonic", return_value=11
    ):
        assert store.map_complete is True
        assert store.health.state == "ready"


async def test_slam_map_store_requires_spatial_layer_overlap(hass) -> None:
    store = SlamMapStore(hass, "overlap-entry")
    with (
        patch("custom_components.matic_robot.slam_map_store.MIN_COMPLETE_TILES", 1),
        patch("custom_components.matic_robot.slam_map_store.monotonic", return_value=9),
    ):
        await store.async_add(synthetic_slam_entry(page_x=1))
        await store.async_add_structure(synthetic_structure_entry(page_x=2))

    with (
        patch("custom_components.matic_robot.slam_map_store.MIN_COMPLETE_TILES", 1),
        patch(
            "custom_components.matic_robot.slam_map_store.monotonic", return_value=99
        ),
    ):
        assert store.map_complete is False
        assert store.health.overlapping_tiles == 0
        assert store.health.layer_overlap == 0.0
        assert store.health.state == "incomplete"


async def test_slam_map_store_listener_reports_content_and_remove(hass) -> None:
    store = SlamMapStore(hass, "listener-entry")
    revisions: list[int] = []
    remove_listener = store.async_add_listener(lambda: revisions.append(store.revision))

    await store.async_add(synthetic_slam_entry())
    await store.async_remove()

    assert revisions == [1, 2]
    assert store.health.state == "empty"
    remove_listener()


async def test_slam_map_store_shutdown_resolves_delayed_private_write(hass) -> None:
    store = SlamMapStore(hass, "shutdown-entry")
    await store.async_load()
    with patch("custom_components.matic_robot.slam_map_store.SAVE_DELAY_SECONDS", 0.05):
        await store.async_add(synthetic_slam_entry())

    revision = store.revision
    await store.async_shutdown()
    assert store._pages._pending is None
    await store.async_shutdown()
    store._schedule_save()
    await store.async_add(synthetic_slam_entry(page_x=10))
    assert store.revision == revision

    remover = SlamMapStore(hass, "shutdown-entry")
    await remover.async_remove()
    await asyncio.sleep(0.06)
    restored = SlamMapStore(hass, "shutdown-entry")
    await restored.async_load()
    assert restored.tile_count == 0


async def test_slam_map_store_load_is_off_loop_and_bounds_input_items(hass) -> None:
    store = SlamMapStore(hass, "large-load-entry")
    entry = synthetic_slam_entry()
    item = {
        "key": base64.b64encode(entry.key).decode(),
        "value": base64.b64encode(entry.value).decode(),
    }
    await store._pages._legacy.async_save(
        {"tiles": [item] * 5, "structure_tiles": [item] * 5}
    )
    original_executor = hass.async_add_executor_job
    original_photo_decoder = snapshot_codec.decode_slam_tile
    original_structure_decoder = snapshot_codec.decode_slam_structure_tile
    event_loop_thread = get_ident()

    async def run_executor(target, *args):
        return await original_executor(target, *args)

    def decode_photo_off_loop(item):
        assert get_ident() != event_loop_thread
        return original_photo_decoder(item)

    def decode_structure_off_loop(item):
        assert get_ident() != event_loop_thread
        return original_structure_decoder(item)

    with (
        patch(
            "custom_components.matic_robot.slam_map_store.MAX_LOAD_ITEMS_PER_LAYER",
            2,
        ),
        patch.object(
            hass,
            "async_add_executor_job",
            new=AsyncMock(side_effect=run_executor),
        ) as executor,
        patch.object(
            snapshot_codec,
            "decode_slam_tile",
            side_effect=decode_photo_off_loop,
        ),
        patch.object(
            snapshot_codec,
            "decode_slam_structure_tile",
            side_effect=decode_structure_off_loop,
        ),
    ):
        await store.async_load()

    assert executor.await_count == 1
    assert executor.await_args.args[0].__name__ == "decode_snapshot"
    assert store.tile_count == 1
    assert store.health.truncated is True
    assert store.health.dropped_photo_tiles == 3
    assert store.health.dropped_structure_tiles == 3


async def test_slam_map_store_retains_balanced_spatial_coverage(hass) -> None:
    store = SlamMapStore(hass, "spatial-entry")
    with patch("custom_components.matic_robot.slam_map_store.MAX_TILES", 4):
        for page_x in range(6):
            await store.async_add(synthetic_slam_entry(page_x=page_x, page_y=0))

    decoded = await store.async_decoded_map()
    coordinates = {(tile.page_x, tile.page_y) for tile in decoded.tiles}
    assert coordinates == {(0, 0), (1, 0), (4, 0), (5, 0)}
    assert store.health.truncated is True
    assert store.health.dropped_photo_tiles == 2

    paired = SlamMapStore(hass, "evolving-spatial-entry")
    with patch("custom_components.matic_robot.slam_map_store.MAX_TILES", 2):
        for page_x in (0, 1):
            await paired.async_add(synthetic_slam_entry(page_x=page_x, page_y=0))
            await paired.async_add_structure(
                synthetic_structure_entry(page_x=page_x, page_y=0)
            )
        await paired.async_add(synthetic_slam_entry(page_x=10, page_y=0))
        await paired.async_add_structure(synthetic_structure_entry(page_x=10, page_y=0))

    expected = {(0, 0), (10, 0)}
    decoded = await paired.async_decoded_map()
    assert {(tile.page_x, tile.page_y) for tile in decoded.tiles} == expected
    assert {(tile.page_x, tile.page_y) for tile in decoded.structure_tiles} == expected


async def test_slam_map_store_evicts_unpaired_then_paired_pages_by_bytes(hass) -> None:
    store = SlamMapStore(hass, "byte-entry")
    photo_size = sum(
        len(value)
        for value in (
            synthetic_slam_entry().key,
            synthetic_slam_entry().value,
        )
    )
    structure_size = sum(
        len(value)
        for value in (
            synthetic_structure_entry().key,
            synthetic_structure_entry().value,
        )
    )

    with patch(
        "custom_components.matic_robot.slam_map_store.MAX_STORED_BYTES",
        photo_size + structure_size,
    ):
        await store.async_add(synthetic_slam_entry(page_x=0))
        await store.async_add_structure(synthetic_structure_entry(page_x=0))
        await store.async_add_structure(synthetic_structure_entry(page_x=1))

    decoded = await store.async_decoded_map()
    assert {(tile.page_x, tile.page_y) for tile in decoded.tiles} == {(0, -1)}
    assert {(tile.page_x, tile.page_y) for tile in decoded.structure_tiles} == {(0, -1)}
    assert store.health.dropped_structure_tiles == 1

    with patch("custom_components.matic_robot.slam_map_store.MAX_STORED_BYTES", 1):
        await store.async_add(synthetic_slam_entry(page_x=2))
    assert store.tile_count == 0
    assert store.structure_tile_count == 0
    assert store.health.dropped_photo_tiles == 2
    assert store.health.dropped_structure_tiles == 2


async def test_slam_map_store_drops_paired_pages_together_at_layer_limit(hass) -> None:
    store = SlamMapStore(hass, "paired-layer-entry")
    await store.async_add(synthetic_slam_entry(page_x=0))
    await store.async_add_structure(synthetic_structure_entry(page_x=0))
    await store.async_add(synthetic_slam_entry(page_x=1))
    await store.async_add_structure(synthetic_structure_entry(page_x=1))

    with patch("custom_components.matic_robot.slam_map_store.MAX_TILES", 1):
        store._enforce_bounds()

    assert store.tile_count == 1
    assert store.structure_tile_count == 1
    assert store.health.dropped_photo_tiles == 1
    assert store.health.dropped_structure_tiles == 1
    serialized = saved_snapshot(store)
    assert serialized["truncated"] is True
    assert len(serialized["tiles"]) == 1

    structural_first = SlamMapStore(hass, "structural-pair-limit-entry")
    await structural_first.async_add(synthetic_slam_entry(page_x=0))
    await structural_first.async_add_structure(synthetic_structure_entry(page_x=0))
    await structural_first.async_add_structure(synthetic_structure_entry(page_x=10))
    with patch("custom_components.matic_robot.slam_map_store.MAX_TILES", 1):
        structural_first._enforce_bounds()
    assert structural_first.tile_count == 0
    assert {
        tile.page_x
        for tile in (await structural_first.async_decoded_map()).structure_tiles
    } == {10}


def test_slam_map_store_bounds_health_metadata_and_spatial_helpers() -> None:
    assert (
        snapshot_codec.decode_snapshot(
            [], slam_map_store_module._snapshot_limits()
        ).invalid_tiles
        == 1
    )
    assert snapshot_codec._bounded_count(True, MAX_HEALTH_COUNTER) == 0
    assert snapshot_codec._bounded_count("1", MAX_HEALTH_COUNTER) == 0
    assert snapshot_codec._bounded_count(-1, MAX_HEALTH_COUNTER) == 0
    assert (
        snapshot_codec._bounded_count(MAX_HEALTH_COUNTER + 1, MAX_HEALTH_COUNTER)
        == MAX_HEALTH_COUNTER
    )
    assert snapshot_codec._stored_mission_token(None) is None
    assert snapshot_codec._stored_mission_token("x" * 64) is None
    assert snapshot_codec._stored_mission_token("00" * 32) == "00" * 32
    assert snapshot_codec._bucket(1, 1, 1) == 0
    assert snapshot_codec._bucket(100, 0, 1) == 7


@pytest.mark.parametrize("field", ["key", "value"])
@pytest.mark.parametrize("value", ["A" * 16, b"AAAA"])
def test_stored_tile_admission_precedes_base64_allocation(monkeypatch, field, value):
    monkeypatch.setattr(slam_map_store_module, "MAX_TILE_ENTRY_BYTES", 3)
    item = {"key": "AAAA", "value": "AAAA", field: value}
    with patch.object(snapshot_codec.base64, "b64decode") as decode:
        loaded = snapshot_codec.decode_snapshot(
            {"tiles": [item]}, slam_map_store_module._snapshot_limits()
        )
    decode.assert_not_called()
    assert loaded.invalid_tiles == 1
    assert not loaded.entries


def test_stored_tile_combined_budget_precedes_base64_allocation(monkeypatch):
    monkeypatch.setattr(slam_map_store_module, "MAX_TILE_ENTRY_BYTES", 3)
    with patch.object(snapshot_codec.base64, "b64decode") as decode:
        loaded = snapshot_codec.decode_snapshot(
            {"tiles": [{"key": "AAAA", "value": "AAAA"}]},
            slam_map_store_module._snapshot_limits(),
        )
    decode.assert_not_called()
    assert loaded.invalid_tiles == 1


async def test_truncated_cache_stays_incomplete_until_verified_floor_replacement(hass):
    store = SlamMapStore(hass, "truncated-rebuild")
    with patch("custom_components.matic_robot.slam_map_store.MAX_TILES", 1):
        for page_x in (0, 1):
            await store.async_add(synthetic_slam_entry(page_x=page_x, mission_id=1))
            await store.async_add_structure(
                synthetic_structure_entry(page_x=page_x, mission_id=1)
            )
    assert store.health.truncated
    await store.async_shutdown()
    restored = SlamMapStore(hass, "truncated-rebuild")
    await restored.async_load()
    restored.set_expected_mission_id(1)
    retained = tuple(restored._structure_entries.values())
    await restored.async_add(synthetic_slam_entry(page_x=0, mission_id=1))
    await restored.async_add_structure(
        synthetic_structure_entry(page_x=0, mission_id=1)
    )
    assert tuple(restored._structure_entries.values()) == retained
    assert restored.health.truncated
    assert not restored.map_complete
    for page_x in (0, 1):
        await restored.async_add(synthetic_slam_entry(page_x=page_x, mission_id=2))
        await restored.async_add_structure(
            synthetic_structure_entry(page_x=page_x, mission_id=2)
        )
    assert not restored.live_session_verified
    assert restored.health.truncated
    restored.set_expected_mission_id(2)
    assert restored.tile_count == restored.structure_tile_count == 2
    assert restored.live_session_verified
    assert not restored.health.truncated
    assert restored.health.layer_overlap == 1
