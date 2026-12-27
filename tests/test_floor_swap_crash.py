"""Home Assistant crashes just after the robot changed floors."""

from __future__ import annotations

import asyncio
from copy import deepcopy
from typing import Any
from unittest.mock import MagicMock

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er

from tests.test_floor_catalog_store import (
    DOWN,
    DOWNSTAIRS,
    KEY,
    OPTIONS_05,
    UP,
    UPSTAIRS,
    _load,
    _options,
    _vacuum,
)


def _mapped_upstairs(hass: HomeAssistant, entity_id: str) -> dict[str, Any]:
    """The person maps the bedroom to another Area, which only core saves."""
    options = _options(hass, entity_id) | {
        "area_mapping": {"changed_by_hand": ["bedroom"]}
    }
    er.async_get(hass).async_update_entity_options(entity_id, "vacuum", options)
    return deepcopy(options)


@pytest.mark.parametrize("from_05", [True, False])
@pytest.mark.parametrize("saved", ["neither", "ours", "core", "both"])
async def test_each_floor_keeps_its_own_rooms_after_a_crash(
    hass: HomeAssistant, hass_storage: dict[str, Any], saved: str, from_05: bool
) -> None:
    left = {} if from_05 else {"matic_unscoped_catalog": None}
    entity_id = _vacuum(hass, OPTIONS_05 | left)
    catalog = await _load(hass, entity_id)
    core_before = _mapped_upstairs(hass, entity_id)
    ours_before = deepcopy(hass_storage[KEY])

    catalog.reconcile(hass, entity_id, DOWNSTAIRS, MagicMock())
    async with asyncio.timeout(5):
        # Ours is saved at once; core waits ten seconds.
        while hass_storage[KEY] == ours_before:  # noqa: ASYNC110
            await asyncio.sleep(0.01)
    if saved in ("neither", "core"):
        hass_storage[KEY] = ours_before
    if saved in ("neither", "ours"):
        er.async_get(hass).async_update_entity_options(entity_id, "vacuum", core_before)

    after = await _load(hass, entity_id)
    report = MagicMock()
    after.reconcile(hass, entity_id, DOWNSTAIRS, report)
    assert _options(hass, entity_id)["area_mapping"] == {"kitchen_area": ["kitchen"]}
    after.reconcile(hass, entity_id, UPSTAIRS, report)
    # Core's file alone holds the last change by hand, so losing that loses it.
    area = "bedroom_area" if saved == "core" else "changed_by_hand"
    assert _options(hass, entity_id)["area_mapping"] == {area: ["bedroom"]}
    assert set(after._catalog["matic_floor_catalogs"]) == {UP, DOWN}
    report.assert_not_called()
    await after.async_flush()


async def test_a_mapping_that_fits_no_floor_leaves_the_floor_as_it_was(
    hass: HomeAssistant,
) -> None:
    entity_id = _vacuum(hass, OPTIONS_05)
    catalog = await _load(hass, entity_id)
    await catalog.async_flush()
    for options in ({}, {"last_seen_segments": [{"id": "x", "name": "x"}]}):
        er.async_get(hass).async_update_entity_options(entity_id, "vacuum", options)
        after = await _load(hass, entity_id)
        assert after._catalog["matic_floor_scope"] == UP
