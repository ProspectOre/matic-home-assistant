"""The upgrade drill's check that the live map cache moved and the backup kept it."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from scripts.upgrade_drill import (
    ENTRY_ID,
    DrillFailed,
    map_cache,
    require_map_cache,
)


def _write(config: Path, key: str, tiles: int, structure: int) -> None:
    storage = config / ".storage"
    storage.mkdir(exist_ok=True)
    (storage / f"matic_robot.{key}.{ENTRY_ID}").write_text(
        json.dumps({"data": {"tiles": [0] * tiles, "structure_tiles": [0] * structure}})
    )


def test_map_cache_counts_the_pages_of_each_format(tmp_path: Path) -> None:
    assert map_cache(tmp_path) == {}
    _write(tmp_path, "slam_map", 3, 2)
    _write(tmp_path, "slam_pages", 4, 1)
    assert map_cache(tmp_path) == {"v1": 5, "pages": 5}


def _states(**caches: dict[str, int]) -> dict[str, dict[str, Any]]:
    phases = {
        "seed": {"v1": 5},
        "upgrade": {"pages": 6},
        "downgrade": {"v1": 1, "pages": 6},
        "restore": {"v1": 5},
    }
    phases.update(caches)
    return {phase: {"map_cache": cache} for phase, cache in phases.items()}


def test_a_moved_cache_and_a_kept_backup_pass() -> None:
    require_map_cache(_states())


@pytest.mark.parametrize(
    ("caches", "message"),
    [
        ({"seed": {}}, "seed left no 0.5 map cache"),
        ({"seed": {"v1": 0}}, "seed left no 0.5 map cache"),
        ({"upgrade": {"v1": 5, "pages": 5}}, "did not move the map cache"),
        ({"upgrade": {"pages": 4}}, "did not move the map cache"),
        ({"restore": {"pages": 5}}, "lost the 0.5 map cache"),
    ],
)
def test_a_lost_or_unmoved_cache_fails(
    caches: dict[str, dict[str, int]], message: str
) -> None:
    with pytest.raises(DrillFailed, match=message):
        require_map_cache(_states(**caches))
