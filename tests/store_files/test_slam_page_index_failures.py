"""A map index that fails to reach the disk commits nothing and deletes nothing."""

from __future__ import annotations

import json
from pathlib import Path

from homeassistant.util.file import WriteError

from custom_components.matic_robot.slam_snapshot import SnapshotMetadata
from tests.ha_versions import Write, hook_every_writer
from tests.slam_store_probes import encode_snapshot
from tests.test_slam_map import synthetic_slam_entry, synthetic_structure_entry
from tests.test_slam_page_store import (
    INDEX,
    LEGACY,
    _filled,
    _log,
    _logs,
    _reloaded,
    _settle,
)


def _fail_index_writes(monkeypatch) -> list[str]:
    """Fail the atomic writer for the index file only; return the attempts."""
    attempts: list[str] = []

    def write(key: str, mode: str, payload: str | bytes, original_write: Write) -> None:
        if key == INDEX:
            attempts.append(key)
            raise WriteError("synthetic disk full")
        original_write(mode, payload)

    hook_every_writer(monkeypatch, write)
    return attempts


def _index(hass) -> dict:
    path = Path(hass.config.path(".storage", INDEX))
    return json.loads(path.read_text())["data"]


async def test_a_failed_index_write_keeps_the_committed_log(
    hass, monkeypatch, caplog
) -> None:
    store = await _filled(hass)
    committed = _index(hass)
    attempts = _fail_index_writes(monkeypatch)
    # The rewrite moves to a new generation; its index never lands.
    store._pages._rewrite = True
    await store._pages._async_save()
    await _settle(hass)

    assert attempts == [INDEX]
    assert "Could not save the Matic map cache" in caplog.text
    assert _index(hass) == committed
    assert _exists(_log(hass, committed["generation"]))
    monkeypatch.undo()
    assert (await _reloaded(hass))._entries == store._entries


def _seed_legacy(hass) -> Path:
    """Write a 0.5 map file and return its path."""
    photo = (synthetic_slam_entry(),)
    structure = (synthetic_structure_entry(),)
    health = SnapshotMetadata(None, False, 0, 0, (1024, 16 * 1024 * 1024), None)
    legacy = Path(hass.config.path(".storage", LEGACY))
    legacy.parent.mkdir(parents=True, exist_ok=True)
    legacy.write_text(
        json.dumps(
            {
                "version": 1,
                "minor_version": 1,
                "key": LEGACY,
                "data": encode_snapshot(photo, structure, health),
            }
        )
    )
    return legacy


def _exists(path: Path) -> bool:
    return path.exists()


async def test_a_failed_index_write_during_migration_keeps_the_05_file(
    hass, monkeypatch
) -> None:
    legacy = _seed_legacy(hass)
    attempts = _fail_index_writes(monkeypatch)
    store = await _reloaded(hass)
    await store.async_shutdown()

    assert attempts
    assert _exists(legacy)
    monkeypatch.undo()
    migrated = await _reloaded(hass)
    assert list(migrated._entries.values()) == [synthetic_slam_entry()]
    await migrated.async_shutdown()
    assert not _exists(legacy)
    assert _logs(hass) == [f"{INDEX}.{_index(hass)['generation']}.bin"]
