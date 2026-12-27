"""An interrupted area upgrade leaves the prior plan file retryable."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

import pytest
from homeassistant.exceptions import HomeAssistantError

from custom_components.matic_robot.area_binding_formats import AREA_SCHEMA_VERSION
from custom_components.matic_robot.client import FloorPlan, Room
from custom_components.matic_robot.plan_storage import (
    STORAGE_KEY,
    STORAGE_MINOR_VERSION,
    STORAGE_VERSION,
)
from custom_components.matic_robot.plans import CleaningPlanManager
from tests import legacy_bindings
from tests.ha_versions import writes_atomically

SERIAL = "synthetic-migration-retry"


def _write_seed(path: Path, payload: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(payload, encoding="utf-8")


def _read_bytes(path: Path) -> bytes:
    return path.read_bytes()


def _read_text(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def _area(floor: FloorPlan) -> dict:
    circles = [{"x": 0.5, "y": 0.5, "radius": 0.2}]
    return {
        "schema_version": AREA_SCHEMA_VERSION,
        "name": "Synthetic Rug",
        "circles": circles,
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
        "map_binding": legacy_bindings.v4(floor, circles),
    }


async def test_area_upgrade_survives_atomic_replace_failure_and_retries(
    hass, tmp_path
) -> None:
    hass.config.config_dir = str(tmp_path)
    floor = FloorPlan(
        42,
        "synthetic-partition",
        b"synthetic-partition",
        (Room("room", "Room", "protocol", b"room", ((0, 0), (2, 0), (0, 2))),),
    )
    seed_manager = CleaningPlanManager(hass)
    seed_manager.repository.robot(SERIAL)["areas"] = {"rug": _area(floor)}
    path = Path(hass.config.path(".storage", STORAGE_KEY))
    envelope = {
        "version": STORAGE_VERSION,
        "minor_version": STORAGE_MINOR_VERSION,
        "key": STORAGE_KEY,
        "data": seed_manager.repository.data,
    }
    await hass.async_add_executor_job(_write_seed, path, json.dumps(envelope))
    manager = CleaningPlanManager(hass)
    await manager.async_load()
    before = await hass.async_add_executor_job(_read_bytes, path)
    assert writes_atomically(manager.repository.store)
    assert (
        manager.repository.robot(SERIAL)["areas"]["rug"]["map_binding"]["version"] == 4
    )

    from atomicwrites import replace_atomic

    injected = False
    replace_attempts = []

    def fail_atomic_replace(source: str, destination: str) -> None:
        nonlocal injected
        replace_attempts.append((source, destination, str(path)))
        if destination == str(path) and not injected:
            injected = True
            raise OSError("synthetic failure before atomic replace")
        replace_atomic(source, destination)

    with patch("atomicwrites.replace_atomic", fail_atomic_replace):
        with pytest.raises(
            HomeAssistantError, match="Cleaning plan state could not be saved"
        ):
            await manager.catalog.async_upgrade_area_bindings(SERIAL, floor)

    assert injected, replace_attempts
    assert await hass.async_add_executor_job(_read_bytes, path) == before

    restarted = CleaningPlanManager(hass)
    await restarted.async_load()
    assert (
        restarted.repository.robot(SERIAL)["areas"]["rug"]["map_binding"]["version"]
        == 4
    )

    await restarted.catalog.async_upgrade_area_bindings(SERIAL, floor)
    saved = json.loads(await hass.async_add_executor_job(_read_text, path))
    assert (
        saved["data"]["robots"][SERIAL]["areas"]["rug"]["map_binding"]["version"] == 7
    )

    after_retry = CleaningPlanManager(hass)
    await after_retry.async_load()
    assert (
        after_retry.repository.robot(SERIAL)["areas"]["rug"]["map_binding"]["version"]
        == 7
    )
