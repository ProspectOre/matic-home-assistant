"""Privacy regression tests for integration diagnostics."""

from __future__ import annotations

import json
import re
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace

import pytest

from custom_components.matic_robot.client.models import (
    MapZone,
    RobotInfo,
    RobotOperationalState,
    RobotTelemetry,
)
from custom_components.matic_robot.diagnostics import (
    ISSUE_KEYS_TO_REDACT,
    async_get_config_entry_diagnostics,
)
from custom_components.matic_robot.robot_health import RobotHealth


def diagnostic_entry(hass) -> SimpleNamespace:
    info = RobotInfo(
        serial_number="private-serial",
        name="Private robot name",
        hostname="private-host.local",
        port=16320,
        ip4_address="192.0.2.25",
        ip6_address="2001:db8::25",
        encrypted=True,
        requires_auth=True,
        network_auth=True,
        hardware_revision="synthetic-hardware",
    )
    operational = RobotOperationalState(
        100,
        (),
        (),
        True,
        False,
        False,
        False,
        False,
        False,
        current_area="Private bedroom",
        previous_area="Private bathroom",
    )
    operational = replace(operational, bag_full=True, bag_missing=False)
    robot_health = RobotHealth(hass, "synthetic-entry")
    robot_health.track_bag_state(replace(operational, bag_full=False))
    robot_health.track_bag_state(operational)
    robot_health.track_bag_state(replace(operational, bag_full=False))
    operational = replace(operational, bag_full=False)
    robot_health.track_bag_state(operational)
    entry = SimpleNamespace(
        data={
            "host": "192.0.2.25",
            "hostname": "private-host.local",
            "serial_number": "private-serial",
            "certificate_fingerprint": "private-fingerprint",
            "hermes_credential": "private-credential",
        },
        entry_id="synthetic-entry",
        runtime_data=SimpleNamespace(
            client=SimpleNamespace(
                activity_journal=SimpleNamespace(
                    snapshot=[],
                    transport_snapshot=[
                        {"kind": "hermes_link_lost", "reason": "socket_closed"}
                    ],
                ),
                endpoint_health={"current_version": "ok", "wifi_status": "failure"},
                command_health={
                    "user_command": "acknowledged",
                    "voice_enabled_command": "unacknowledged",
                },
            ),
            firmware_tracker=SimpleNamespace(
                summary=lambda entry_id: {"observed_version": "test-version"}
            ),
            photos=SimpleNamespace(
                photo_count=3,
                total_bytes=1234,
                records=[
                    SimpleNamespace(robot_copy=copy) for copy in (True, False, True)
                ],
            ),
            live_coverage=SimpleNamespace(
                evidence=lambda: [{"status": "no_tile_entries"}]
            ),
            session=SimpleNamespace(
                info=info,
                state=SimpleNamespace(
                    value=SimpleNamespace(operational=operational, session_active=None)
                ),
                telemetry=SimpleNamespace(
                    value=RobotTelemetry(
                        software_version="test-version",
                        zones=(
                            MapZone(
                                mission_id=7,
                                kind="no_go",
                                class_value=1,
                                outline=((12.345, 0.5), (13.345, 0.5), (13.345, 1.5)),
                            ),
                            MapZone(
                                mission_id=7,
                                kind="unknown",
                                class_value=3,
                                outline=((22.345, 0.5), (23.345, 0.5), (23.345, 1.5)),
                                field_paths=("key/2:0=3", "value/2:2/5:2"),
                            ),
                        ),
                    )
                ),
                floor=SimpleNamespace(value=None),
                error=SimpleNamespace(value=None),
                health=robot_health,
                pose_on=lambda _floor: None,
            ),
            cleaning_plans=SimpleNamespace(),
            slam_map=SimpleNamespace(),
            slam_history=SimpleNamespace(),
        ),
    )

    return entry


async def test_diagnostics_redact_access_material_but_keep_local_context(hass) -> None:
    entry = diagnostic_entry(hass)
    diagnostics = await async_get_config_entry_diagnostics(hass, entry)
    rendered = repr(diagnostics)

    for private_value in (
        "192.0.2.25",
        "2001:db8::25",
        "private-host.local",
        "private-serial",
        "private-fingerprint",
        "private-credential",
    ):
        assert private_value not in rendered
    assert diagnostics["robot"]["hardware_revision"] == "synthetic-hardware"
    assert diagnostics["telemetry"]["software_version"] == "test-version"
    # The raw class lets an owner tie an unmapped zone to its type in the app.
    assert diagnostics["telemetry"]["zone_kinds"] == ["no_go", "unknown"]
    assert diagnostics["telemetry"]["zone_class_values"] == [1, 3]
    assert diagnostics["telemetry"]["zone_field_paths"] == [
        [],
        ["key/2:0=3", "value/2:2/5:2"],
    ]
    # Zone geometry is household map data and stays out of diagnostics.
    assert "12.345" not in rendered
    assert "23.345" not in rendered
    bag_observation = diagnostics["operational"]["bag_observation"]
    assert bag_observation["full"] is False
    assert bag_observation["missing"] is False
    assert bag_observation["full_events_observed"] == 1
    assert bag_observation["replacement_events_observed"] == 1
    assert bag_observation["last_full_at"]
    assert bag_observation["last_replaced_at"]
    assert diagnostics["transport_observations"] == [
        {"kind": "hermes_link_lost", "reason": "socket_closed"}
    ]
    assert diagnostics["live_coverage"] == [{"status": "no_tile_entries"}]
    assert diagnostics["photos"] == {
        "saved": 3,
        "bytes": 1234,
        "cleared_from_robot": 1,
    }
    assert diagnostics["endpoint_health"] == {
        "observed": 2,
        "healthy": 1,
        "failures": {"wifi_status": "failure"},
    }
    assert diagnostics["command_health"] == {
        "observed": 2,
        "acknowledged": 1,
        "failures": {"voice_enabled_command": "unacknowledged"},
    }
    assert diagnostics["firmware_tracking"]["observed_version"] == "test-version"


@pytest.mark.parametrize(
    ("data", "expected"),
    [
        pytest.param({"pairing_method": "import"}, "import", id="imported"),
        pytest.param({"pairing_method": "bluetooth"}, "bluetooth", id="paired"),
        # Saved before the method was recorded: only Bluetooth existed then.
        pytest.param({}, "bluetooth", id="earlier-entry"),
        pytest.param({"hermes_credential": None}, None, id="no-credential"),
    ],
)
async def test_diagnostics_name_the_pairing_method_never_the_pairing(
    hass, data, expected
) -> None:
    entry = diagnostic_entry(hass)
    entry.data.update(data)
    if data.get("hermes_credential", "") is None:
        del entry.data["hermes_credential"]

    diagnostics = await async_get_config_entry_diagnostics(hass, entry)

    assert diagnostics["entry"]["pairing_method"] == expected
    assert "private-credential" not in repr(diagnostics)


@pytest.mark.parametrize("replace_runtime", [True, False])
async def test_runtime_change_during_executor_capture_cannot_report_a_match(
    hass, monkeypatch, replace_runtime
):
    entry = diagnostic_entry(hass)

    def replacing(_root, _package, _classes):
        if replace_runtime:
            entry.runtime_data = SimpleNamespace()
        else:
            entry.runtime_data.client = SimpleNamespace(
                **vars(entry.runtime_data.client)
            )
        return SimpleNamespace(
            report={"observed_code_matches_installed_source": True},
            bindings_unchanged=lambda: True,
        )

    monkeypatch.setattr(
        "custom_components.matic_robot.diagnostics.capture_runtime_code", replacing
    )
    diagnostics = await async_get_config_entry_diagnostics(hass, entry)
    assert diagnostics["runtime_code"]["runtime_changed_during_capture"] is True
    assert (
        diagnostics["runtime_code"]["observed_code_matches_installed_source"] is False
    )


async def test_runtime_code_bindings_changed_after_executor_fail_closed(
    hass, monkeypatch
):
    entry = diagnostic_entry(hass)

    def changed(_root, _package, _classes):
        return SimpleNamespace(
            report={"observed_code_matches_installed_source": True},
            bindings_unchanged=lambda: False,
        )

    monkeypatch.setattr(
        "custom_components.matic_robot.diagnostics.capture_runtime_code", changed
    )
    diagnostics = await async_get_config_entry_diagnostics(hass, entry)
    assert diagnostics["runtime_code"]["bindings_changed_during_capture"] is True
    assert (
        diagnostics["runtime_code"]["observed_code_matches_installed_source"] is False
    )


def test_every_value_in_a_repair_text_is_redacted_or_known_to_be_harmless() -> None:
    """A Repair that shows a new value must say here if a download may hold it."""
    harmless = {
        "action",
        "count",
        "current",
        "end",
        "map_url",
        "previous",
        "reachable",
        "start",
        "total",
        "version",
    }
    source = Path("custom_components/matic_robot/translations/en.json")
    issues = json.loads(source.read_text())["issues"]
    shown = set(re.findall(r"\{(\w+)\}", json.dumps(issues)))

    assert shown - ISSUE_KEYS_TO_REDACT == harmless
