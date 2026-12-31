"""Downloading diagnostics for a paired robot after it has cleaned."""

from __future__ import annotations

import json
from http import HTTPStatus

import pytest
from homeassistant.const import CONF_HOST
from homeassistant.core import HomeAssistant
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import issue_registry as ir
from homeassistant.setup import async_setup_component
from pytest_homeassistant.components.diagnostics import (
    get_diagnostics_for_config_entry,
)
from pytest_homeassistant.typing import ClientSessionGenerator

from custom_components.matic_robot.const import (
    CONF_CERTIFICATE_FINGERPRINT,
    CONF_HERMES_CREDENTIAL,
    CONF_HOSTNAME,
    CONF_SERIAL_NUMBER,
    DOMAIN,
)
from custom_components.matic_robot.repair_placeholders import automation_links
from tests.ha_versions import REDACTS_REPAIRS

from .hermes_sim import SimulatedRobot
from .plan_run import PlanRun, expect_finished


async def test_the_download_describes_the_robot_without_naming_it(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    plan: PlanRun,
    robot: SimulatedRobot,
) -> None:
    await plan.start("Kitchen")
    robot.finish_room()
    robot.finish_session()
    await plan.poll()
    robot.arrive_at_dock()
    expect_finished(
        await plan.outcome(), "completed", "all_rooms_verified", 1, "docked", rooms=1
    )
    await plan.poll()

    diagnostics = await get_diagnostics_for_config_entry(hass, hass_client, plan.entry)

    data = diagnostics
    assert data["entry"]["credential_configured"] is True
    assert data["entry"]["pairing_method"] == "bluetooth"
    assert data["operational"]["activity"] in ("docked", "charging")
    assert data["map"] == {"available": True, "room_count": 2, "pose_available": True}
    # The simulator leaves some endpoints out; none of the rest failed.
    assert data["endpoint_health"]["healthy"] > 0
    assert set(data["endpoint_health"]["failures"].values()) <= {
        "EndpointUnsupportedError"
    }
    assert data["command_health"]["failures"] == {}
    assert data["runtime_code"]["observed_code_matches_installed_source"] is True
    # The robot's address, name, serial, certificate and credential stay out,
    # as do the names of its rooms.
    rendered = json.dumps(diagnostics)
    stored = plan.entry.data
    private = [
        stored[CONF_HOST],
        stored[CONF_HOSTNAME].rstrip("."),
        stored[CONF_SERIAL_NUMBER],
        stored[CONF_CERTIFICATE_FINGERPRINT],
        stored[CONF_HERMES_CREDENTIAL],
        "Kitchen",
        "Study",
    ]
    assert all(private)
    assert [value for value in private if value in rendered] == []


@pytest.mark.skipif(
    not REDACTS_REPAIRS,
    reason="Home Assistant leaves private Repair texts out from 2027.1 on",
)
async def test_the_download_leaves_private_texts_out_of_saved_repairs(
    hass: HomeAssistant, hass_client: ClientSessionGenerator, plan: PlanRun
) -> None:
    """The file is read as Home Assistant serves it, with every kind it saves."""
    hass.states.async_set(
        "automation.synthetic_bedtime", "on", {"friendly_name": "Synthetic bedtime"}
    )
    texts = {
        "firmware_regression": {"previous": "1.0", "current": "2.0", "count": "3"},
        "custom_area_map_changed": {"count": "2", "map_url": "/matic-map#plans"},
        "default_plan_removed": {
            "entities": "- `button.synthetic_nursery_plan`",
            "callers": automation_links(hass, ["automation.synthetic_bedtime"]),
        },
    }
    for key, placeholders in texts.items():
        ir.async_create_issue(
            hass,
            DOMAIN,
            key,
            data={"entry_id": plan.entry.entry_id},
            is_fixable=False,
            is_persistent=True,
            severity=ir.IssueSeverity.WARNING,
            translation_key=key,
            translation_placeholders={
                "name": "Synthetic robot name",
                "device_url": "/config/devices/device/synthetic-device",
                **placeholders,
            },
        )

    assert await async_setup_component(hass, "diagnostics", {})
    await hass.async_block_till_done()
    client = await hass_client()
    url = f"/api/diagnostics/config_entry/{plan.entry.entry_id}"
    response = await client.get(url)
    assert response.status == HTTPStatus.OK
    exported = {
        issue["issue_id"]: issue
        for issue in (await response.json())["issues"]
        if issue["is_persistent"]
    }

    assert exported.keys() == texts.keys()
    rendered = json.dumps(exported).casefold()
    for private in ("synthetic", "bedtime", "nursery", plan.entry.entry_id.casefold()):
        assert private not in rendered
    # What a bug report needs is still there.
    firmware = exported["firmware_regression"]
    assert firmware["translation_key"] == "firmware_regression"
    assert firmware["translation_placeholders"] == {
        "name": "**REDACTED**",
        "device_url": "**REDACTED**",
        "previous": "1.0",
        "current": "2.0",
        "count": "3",
    }

    # Matic has no download for a device, so the Repairs can't leave that way.
    devices = dr.async_entries_for_config_entry(dr.async_get(hass), plan.entry.entry_id)
    response = await client.get(f"{url}/device/{devices[0].id}")
    assert response.status == HTTPStatus.NOT_FOUND

    # In Home Assistant the Repairs keep their texts, and resolving them works.
    registry = ir.async_get(hass)
    for key, placeholders in texts.items():
        issue = registry.async_get_issue(DOMAIN, key)
        assert issue is not None and issue.translation_placeholders is not None
        assert issue.translation_placeholders["name"] == "Synthetic robot name"
        assert placeholders.items() <= issue.translation_placeholders.items()
        ir.async_delete_issue(hass, DOMAIN, key)
    remaining = (await (await client.get(url)).json())["issues"]
    assert not [issue for issue in remaining if issue["is_persistent"]]
