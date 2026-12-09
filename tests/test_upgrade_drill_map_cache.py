"""The upgrade drill's check that every map page moved intact and the backup kept it."""

from __future__ import annotations

import base64
import json
from pathlib import Path
from typing import Any

import pytest

from custom_components.matic_robot.client import HermesCollectionEntry
from custom_components.matic_robot.slam_page_log import append_pages, log_path
from scripts.upgrade_drill import (
    ENTRY_ID,
    DrillFailed,
    map_cache,
    require_map_cache,
)

PAGES = [
    (False, HermesCollectionEntry(b"tile-1", b"floor")),
    (False, HermesCollectionEntry(b"tile-2", b"rug")),
    (True, HermesCollectionEntry(b"wall-1", b"wall")),
]


def _write_v1(config: Path) -> None:
    def item(entry: HermesCollectionEntry) -> dict[str, str]:
        return {
            "key": base64.b64encode(entry.key).decode(),
            "value": base64.b64encode(entry.value).decode(),
        }

    (config / f"matic_robot.slam_map.{ENTRY_ID}").write_text(
        json.dumps(
            {
                "data": {
                    "tiles": [item(e) for s, e in PAGES if not s],
                    "structure_tiles": [item(e) for s, e in PAGES if s],
                }
            }
        )
    )


def _write_pages(config: Path) -> Path:
    stem = f"matic_robot.slam_pages.{ENTRY_ID}"
    log = log_path(config, stem, 3)
    refs, length = append_pages(log, 0, PAGES)
    (config / stem).write_text(
        json.dumps(
            {
                "data": {
                    "generation": 3,
                    "length": length,
                    "tiles": [
                        r for (s, _), r in zip(PAGES, refs, strict=True) if not s
                    ],
                    "structure_tiles": [
                        r for (s, _), r in zip(PAGES, refs, strict=True) if s
                    ],
                }
            }
        )
    )
    return log


@pytest.fixture
def storage(tmp_path: Path) -> Path:
    path = tmp_path / ".storage"
    path.mkdir()
    return path


def test_both_formats_read_the_same_pages(tmp_path: Path, storage: Path) -> None:
    assert map_cache(tmp_path) == {}
    _write_v1(storage)
    _write_pages(storage)
    cache = map_cache(tmp_path)
    assert len(cache["v1"]) == 3
    assert cache["pages"] == cache["v1"]


@pytest.mark.parametrize("damage", ["missing", "corrupt", "header"])
def test_an_intact_index_over_a_damaged_log_reads_unreadable_pages(
    tmp_path: Path, storage: Path, damage: str
) -> None:
    _write_v1(storage)
    log = _write_pages(storage)
    data = bytearray(log.read_bytes())
    match damage:
        case "missing":
            log.unlink()
        case "corrupt":
            data[-1] ^= 0xFF
            log.write_bytes(bytes(data))
        case "header":
            log.write_bytes(b"X" + bytes(data[1:]))
    cache = map_cache(tmp_path)
    assert cache["pages"] != cache["v1"]
    with pytest.raises(DrillFailed, match="changed the map's pages"):
        require_map_cache(
            {
                "seed": {"map_cache": {"v1": cache["v1"]}},
                "migrate": {"map_cache": {"pages": cache["pages"]}},
                "upgrade": {"map_cache": {"pages": cache["v1"]}},
                "restore": {"map_cache": {"v1": cache["v1"]}},
            }
        )


def test_a_record_of_the_wrong_layer_or_length_is_unreadable(
    tmp_path: Path, storage: Path
) -> None:
    _write_v1(storage)
    _write_pages(storage)
    index = storage / f"matic_robot.slam_pages.{ENTRY_ID}"
    stored = json.loads(index.read_text())
    tiles, walls = stored["data"]["tiles"], stored["data"]["structure_tiles"]
    # A wall record named as a floor tile, a tile cut short and one too short
    # to hold a record.
    stored["data"]["tiles"] = [walls[0], [tiles[1][0], tiles[1][1] - 1], [8, 4]]
    index.write_text(json.dumps(stored))
    pages = map_cache(tmp_path)["pages"]
    assert {key: value for key, value in pages.items() if key.startswith("0:")} == {
        f"0:unreadable-{number}": "unreadable" for number in range(3)
    }


SEED = {"0:aa": "1", "0:bb": "2", "1:cc": "3"}


def _states(**caches: dict[str, Any]) -> dict[str, dict[str, Any]]:
    phases: dict[str, dict[str, Any]] = {
        "seed": {"v1": SEED},
        "migrate": {"pages": dict(SEED)},
        "upgrade": {"pages": dict(SEED)},
        "downgrade": {"v1": {"0:aa": "1"}, "pages": dict(SEED)},
        "restore": {"v1": dict(SEED)},
    }
    phases.update(caches)
    return {phase: {"map_cache": cache} for phase, cache in phases.items()}


def test_a_moved_cache_and_a_kept_backup_pass() -> None:
    require_map_cache(_states())


@pytest.mark.parametrize(
    ("caches", "message"),
    [
        ({"seed": {}}, "seed left no 0.5 map cache"),
        ({"seed": {"v1": {}}}, "seed left no 0.5 map cache"),
        ({"migrate": {"v1": SEED}}, "migrate did not move the map cache"),
        # The migration lost a page that a live map later sent again.
        ({"migrate": {"pages": {"0:aa": "1", "0:bb": "2"}}}, "migrate changed"),
        ({"upgrade": {"v1": SEED, "pages": SEED}}, "did not move the map cache"),
        ({"upgrade": {"pages": {"0:aa": "1", "0:bb": "2"}}}, "changed the map's"),
        ({"upgrade": {"pages": {**SEED, "0:bb": "9"}}}, "changed the map's"),
        ({"upgrade": {"pages": {**SEED, "0:dd": "4"}}}, "changed the map's"),
        ({"restore": {"pages": SEED}}, "lost the 0.5 map cache"),
    ],
)
def test_a_lost_changed_or_unmoved_cache_fails(
    caches: dict[str, dict[str, Any]], message: str
) -> None:
    with pytest.raises(DrillFailed, match=message):
        require_map_cache(_states(**caches))
