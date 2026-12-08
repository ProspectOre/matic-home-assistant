"""The map's page log and index: migration, incremental saves, crashes, removal."""

from __future__ import annotations

import asyncio
from pathlib import Path
from unittest.mock import patch

import pytest
from homeassistant.const import EVENT_HOMEASSISTANT_FINAL_WRITE

from custom_components.matic_robot import slam_page_store
from custom_components.matic_robot.slam_map_store import SlamMapStore
from custom_components.matic_robot.slam_page_log import FILE_HEADER, append_pages
from custom_components.matic_robot.slam_snapshot import SnapshotMetadata
from tests.slam_store_probes import encode_snapshot
from tests.test_slam_map import synthetic_slam_entry, synthetic_structure_entry

ENTRY = "page-entry"
INDEX = f"matic_robot.slam_pages.{ENTRY}"
LEGACY = f"matic_robot.slam_map.{ENTRY}"


def _log(hass, generation: int) -> Path:
    return Path(hass.config.path(".storage", f"{INDEX}.{generation}.bin"))


def _logs(hass) -> list[str]:
    return sorted(
        path.name for path in Path(hass.config.path(".storage")).glob("*.bin")
    )


async def _settle(hass) -> None:
    await asyncio.sleep(0)
    await hass.async_block_till_done()


async def _filled(hass, pages: int = 3) -> SlamMapStore:
    store = SlamMapStore(hass, ENTRY)
    await store.async_load()
    with patch("custom_components.matic_robot.slam_map_store.SAVE_DELAY_SECONDS", 0):
        for x in range(pages):
            await store.async_add(synthetic_slam_entry(page_x=x))
            await store.async_add_structure(synthetic_structure_entry(page_x=x))
    await _settle(hass)
    return store


async def _reloaded(hass) -> SlamMapStore:
    store = SlamMapStore(hass, ENTRY)
    await store.async_load()
    await _settle(hass)
    return store


async def test_pages_save_to_a_log_and_load_back_byte_for_byte(
    hass, hass_storage
) -> None:
    store = await _filled(hass)
    index = hass_storage[INDEX]["data"]
    assert index["generation"] == 1
    assert index["length"] == _log(hass, 1).stat().st_size
    assert len(index["tiles"]) == len(index["structure_tiles"]) == 3
    assert "value" not in str(index)
    assert LEGACY not in hass_storage

    restored = await _reloaded(hass)
    assert restored._entries == store._entries
    assert restored._structure_entries == store._structure_entries
    assert restored.mission_identity == store.mission_identity
    assert restored.health.invalid_tiles == 0
    # Nothing changed, so nothing was written.
    assert hass_storage[INDEX]["data"] == index


async def test_a_changed_page_appends_one_record(hass, hass_storage) -> None:
    store = await _filled(hass)
    length = hass_storage[INDEX]["data"]["length"]
    with patch("custom_components.matic_robot.slam_map_store.SAVE_DELAY_SECONDS", 0):
        await store.async_add(synthetic_slam_entry(page_x=0, surface_height=9))
    await _settle(hass)
    index = hass_storage[INDEX]["data"]
    assert index["generation"] == 1
    assert index["length"] > length
    assert index["tiles"][0][0] == length
    assert index["length"] - length == index["tiles"][0][1]
    restored = await _reloaded(hass)
    assert restored._entries == store._entries


async def test_dead_bytes_rewrite_the_log_as_a_new_generation(
    hass, hass_storage
) -> None:
    store = await _filled(hass, pages=1)
    with patch("custom_components.matic_robot.slam_map_store.SAVE_DELAY_SECONDS", 0):
        for height in range(8, 12):
            await store.async_add(synthetic_slam_entry(page_x=0, surface_height=height))
            await _settle(hass)
    index = hass_storage[INDEX]["data"]
    assert index["generation"] > 1
    assert _logs(hass) == [f"{INDEX}.{index['generation']}.bin"]
    restored = await _reloaded(hass)
    assert restored._entries == store._entries


async def test_a_05_snapshot_migrates_with_its_provenance(hass, hass_storage) -> None:
    """The 0.5 file is read once, written to the log and then removed."""
    photo = [synthetic_slam_entry(page_x=x) for x in range(2)]
    structure = [synthetic_structure_entry(page_x=x) for x in range(2)]
    baseline = (frozenset({"0:-1", "1:-1"}), frozenset({"0:-1"}))
    health = SnapshotMetadata(None, True, 4, 5, (1024, 16 * 1024 * 1024), baseline)
    hass_storage[LEGACY] = {
        "version": 1,
        "minor_version": 1,
        "key": LEGACY,
        "data": encode_snapshot(tuple(photo), tuple(structure), health),
    }

    store = await _reloaded(hass)
    assert LEGACY not in hass_storage
    index = hass_storage[INDEX]["data"]
    assert index["truncated"] is True
    assert (index["dropped_photo_tiles"], index["dropped_structure_tiles"]) == (4, 5)
    assert index["bounds"] == {"tiles": 1024, "bytes": 16 * 1024 * 1024}
    assert index["legacy_retained"] == {
        "tiles": ["0:-1", "1:-1"],
        "structure_tiles": ["0:-1"],
    }
    assert list(store._entries.values()) == photo

    restored = await _reloaded(hass)
    assert list(restored._entries.values()) == photo
    assert list(restored._structure_entries.values()) == structure
    assert restored.health == store.health
    assert restored._legacy_recovery is not None


async def test_a_05_file_written_after_a_downgrade_wins(hass, hass_storage) -> None:
    """A 0.5 file beside an index came from an older build after a downgrade."""
    await _filled(hass)
    newer = [synthetic_slam_entry(page_x=7, mission_id=2)]
    hass_storage[LEGACY] = {
        "version": 1,
        "minor_version": 1,
        "key": LEGACY,
        "data": encode_snapshot(
            tuple(newer), (), SnapshotMetadata(None, False, 0, 0, (0, 0), None)
        ),
    }
    store = await _reloaded(hass)
    assert list(store._entries.values()) == newer
    assert hass_storage[INDEX]["data"]["generation"] == 2
    assert _logs(hass) == [f"{INDEX}.2.bin"]
    assert LEGACY not in hass_storage


async def test_a_crash_before_the_index_commit_keeps_the_last_save(
    hass, hass_storage
) -> None:
    store = await _filled(hass)
    committed = dict(hass_storage[INDEX]["data"])
    with (
        patch("custom_components.matic_robot.slam_map_store.SAVE_DELAY_SECONDS", 0),
        patch.object(store._pages._index, "async_save", side_effect=OSError("disk")),
    ):
        await store.async_add(synthetic_slam_entry(page_x=0, surface_height=9))
        await _settle(hass)
    # The record was appended, but no index names it.
    assert _log(hass, 1).stat().st_size > committed["length"]
    assert hass_storage[INDEX]["data"] == committed
    restored = await _reloaded(hass)
    assert restored.health.invalid_tiles == 0
    assert restored._entries[next(iter(restored._entries))] == synthetic_slam_entry(
        page_x=0
    )
    # The next save drops the uncommitted bytes before it appends.
    with patch("custom_components.matic_robot.slam_map_store.SAVE_DELAY_SECONDS", 0):
        await restored.async_add(synthetic_slam_entry(page_x=1, surface_height=9))
    await _settle(hass)
    assert _log(hass, 1).stat().st_size == hass_storage[INDEX]["data"]["length"]
    assert (await _reloaded(hass))._entries == restored._entries


async def test_a_failed_log_write_is_logged_and_retried(hass, caplog) -> None:
    store = await _filled(hass)
    with (
        patch("custom_components.matic_robot.slam_map_store.SAVE_DELAY_SECONDS", 0),
        patch.object(slam_page_store, "append_pages", side_effect=OSError("full")),
    ):
        await store.async_add(synthetic_slam_entry(page_x=0, surface_height=9))
        await _settle(hass)
    assert "Could not save the Matic map cache" in caplog.text
    await store.async_shutdown()
    assert (await _reloaded(hass))._entries == store._entries


@pytest.mark.parametrize(
    "damage",
    [
        "missing log",
        "foreign log",
        "corrupt record",
        "undecodable duplicate",
        "bad refs",
        "bad layer",
        "bad position",
    ],
)
async def test_damaged_storage_loads_what_survives_and_rewrites(
    hass, hass_storage, damage
) -> None:
    await _filled(hass)
    index = hass_storage[INDEX]["data"]
    log = _log(hass, 1)
    if damage == "missing log":
        log.unlink()
    elif damage == "foreign log":
        log.write_bytes(b"NOTMATIC" + log.read_bytes()[len(FILE_HEADER) :])
    elif damage == "corrupt record":
        data = bytearray(log.read_bytes())
        data[index["tiles"][0][0] + 30] ^= 0xFF
        log.write_bytes(bytes(data))
    elif damage == "undecodable duplicate":
        # A sound record whose page fails to decode, under a kept page's key.
        refs, index["length"] = append_pages(
            log,
            index["length"],
            [(False, synthetic_slam_entry(malformed="surface", page_x=0))],
        )
        index["tiles"].append(list(refs[0]))
    elif damage == "bad layer":
        index["structure_tiles"] = "pages"
    elif damage == "bad refs":
        index["tiles"] = [["x", 1]]
    else:
        index["generation"] = "one"

    store = await _reloaded(hass)
    expected = {
        "missing log": (0, 6),
        "foreign log": (0, 6),
        "corrupt record": (2, 1),
        "undecodable duplicate": (3, 1),
        "bad refs": (0, 1),
        "bad layer": (3, 1),
        "bad position": (0, 6),
    }[damage]
    assert (store.tile_count, store.health.invalid_tiles) == expected
    # The damage is not carried forward: the survivors are rewritten.
    rewritten = hass_storage[INDEX]["data"]
    assert rewritten["length"] == _log(hass, rewritten["generation"]).stat().st_size
    assert (await _reloaded(hass)).health.invalid_tiles == 0


async def test_removal_erases_the_index_every_log_and_the_05_file(
    hass, hass_storage
) -> None:
    store = await _filled(hass)
    _log(hass, 9).write_bytes(FILE_HEADER)
    hass_storage[LEGACY] = {"version": 1, "key": LEGACY, "data": {}}
    await store.async_remove()
    assert INDEX not in hass_storage
    assert LEGACY not in hass_storage
    assert _logs(hass) == []


async def test_a_save_queued_behind_removal_writes_nothing(hass, hass_storage) -> None:
    store = await _filled(hass)
    pages = store._pages
    # A save holds the lock, removal waits for it, and a save started by a
    # timer that already fired queues behind the removal.
    first = hass.async_create_task(pages._async_save())
    removal = hass.async_create_task(pages.async_remove())
    await asyncio.sleep(0)
    late = hass.async_create_task(pages._async_save())
    await asyncio.gather(first, removal, late)
    assert INDEX not in hass_storage
    assert _logs(hass) == []


async def test_home_assistant_final_write_flushes_a_pending_save(
    hass, hass_storage
) -> None:
    store = SlamMapStore(hass, ENTRY)
    await store.async_load()
    with patch("custom_components.matic_robot.slam_map_store.SAVE_DELAY_SECONDS", 60):
        await store.async_add(synthetic_slam_entry())
    assert INDEX not in hass_storage
    hass.bus.async_fire(EVENT_HOMEASSISTANT_FINAL_WRITE)
    await hass.async_block_till_done()
    assert len(hass_storage[INDEX]["data"]["tiles"]) == 1
    await store.async_shutdown()


async def test_unload_stops_listening_for_the_final_write(hass, hass_storage) -> None:
    store = await _filled(hass)
    await store.async_shutdown()
    hass_storage.pop(INDEX)
    hass.bus.async_fire(EVENT_HOMEASSISTANT_FINAL_WRITE)
    await hass.async_block_till_done()
    assert INDEX not in hass_storage
