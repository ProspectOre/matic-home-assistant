"""Saved maps kept, named, exported, deleted and brought back over HTTP."""

from __future__ import annotations

from typing import Any
from uuid import uuid4

import pytest
from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import MockConfigEntry
from pytest_homeassistant_custom_component.typing import ClientSessionGenerator

from custom_components.matic_robot.http import (
    HISTORY_API_URL,
    HISTORY_CURRENT_API_URL,
    HISTORY_EXPORT_API_URL,
    HISTORY_IMPORT_API_URL,
    HISTORY_MANAGE_API_URL,
)

from .sim_mission import SimFloor
from .test_assist import _map_ready, settled_map

__all__ = ["settled_map"]

pytestmark = pytest.mark.usefixtures("frontend")


async def test_a_saved_map_is_kept_exported_deleted_and_imported_again(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    floor: SimFloor,
    hass_client: ClientSessionGenerator,
) -> None:
    await _map_ready(loaded_entry, floor)
    http = await hass_client()

    def url(template: str) -> str:
        return template.format(entry_id=loaded_entry.entry_id)

    async def post(template: str, **body: Any) -> tuple[int, Any]:
        response = await http.post(url(template), json=body)
        return response.status, await response.json()

    async def saved() -> dict[str, Any]:
        return await (await http.get(url(HISTORY_MANAGE_API_URL))).json()

    async def change(action: str, **fields: Any) -> tuple[int, Any]:
        catalog = await saved()
        return await post(
            HISTORY_MANAGE_API_URL,
            action=action,
            record_ids=[record["id"]],
            expected_generation=catalog["generation"],
            request_id=uuid4().hex,
            **fields,
        )

    status, captured = await post(HISTORY_CURRENT_API_URL)
    assert (status, captured["created"]) == (200, True)
    record = captured["snapshot"]

    assert (await change("keep", name="Before the move"))[0] == 200
    (kept,) = (await saved())["records"]
    assert (kept["name"], kept["retention"]) == ("Before the move", "kept")
    status, archive = await post(
        HISTORY_EXPORT_API_URL,
        record_ids=[record["id"]],
        expected_generation=(await saved())["generation"],
    )
    assert status == 200

    # A kept map goes only when the person says so, and comes back until purged.
    status, refused = await change("delete")
    assert (status, refused["error"]) == (
        400,
        "history-kept-record-requires-explicit-delete",
    )
    assert (await change("delete", allow_kept=True))[0] == 200
    assert (await http.get(record["scene_url"])).status == 404
    assert (await change("restore"))[0] == 200
    assert (await http.get(record["scene_url"])).status == 200
    assert (await change("delete", allow_kept=True))[0] == 200
    assert (await change("permanent_delete"))[0] == 200
    assert (await saved())["records"] == []

    status, _ = await post(
        HISTORY_IMPORT_API_URL,
        archive=archive,
        expected_generation=(await saved())["generation"],
        request_id=uuid4().hex,
    )
    assert status == 200
    (imported,) = (await saved())["records"]
    assert (imported["name"], imported["imported"]) == ("Before the move", True)
    floors = (await (await http.get(url(HISTORY_API_URL))).json())["floors"]
    assert [len(item["snapshots"]) for item in floors if item["id"] == "archive"] == [1]
