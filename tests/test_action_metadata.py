"""Action, selector, icon and blueprint copy contract."""

import json
import re
from pathlib import Path

import probatio
import pytest
import yaml
from homeassistant.util.yaml import load_yaml

from custom_components.matic_robot.plan_model import PLAN_SETTING_DEFAULTS
from custom_components.matic_robot.service_schemas import (
    CLEAN_ROOM_SEQUENCE_SCHEMA,
    PREVIEW_ROOM_SEQUENCE_SCHEMA,
    ROOM_CADENCE_SCHEMA,
    SAVE_PLAN_SCHEMA,
)

ROOT = Path(__file__).parents[1]
INTEGRATION = ROOT / "custom_components" / "matic_robot"
BLUEPRINTS = sorted((ROOT / "blueprints/automation/matic_robot").glob("*.yaml"))
STRINGS = json.loads((INTEGRATION / "strings.json").read_text())
SERVICES = yaml.safe_load((INTEGRATION / "services.yaml").read_text())
ADVANCED_ACTIONS = {
    "inspect_hermes_endpoint": "Advanced: Inspect robot data",
    "firmware_snapshot": "Advanced: Record firmware snapshot",
    "firmware_investigator": "Advanced: Choose firmware investigator",
    "firmware_notification": "Advanced: Update firmware notification",
}
DENYLIST = re.compile(
    r"\b(mission|leg|generation|profile|section|round-robin|session|managed|"
    r"identity|authoritative|cadence|interval|qualifying|endpoint|payload|"
    r"fingerprint|sha-256|wire-shape|hermes|token|ledger|epoch|stable id|"
    r"native|oem|coherence|reconciliation|runner lock|handoff|recheck|"
    r"credential|bond|local access|pinned|certificate|tls|workspace|"
    r"map studio|(?<!cleaning )(?<!shared )(?<!this )routine|cleaning system|"
    r"intent)(s|es)?\b|\bverif\w*",
    re.IGNORECASE,
)


def test_action_names_follow_the_glossary() -> None:
    names = {key: service["name"] for key, service in STRINGS["services"].items()}
    assert {key: names[key] for key in ADVANCED_ACTIONS} == ADVANCED_ACTIONS
    assert names["run_selected_plan"] == "Run plan"
    assert names["stop_intelligent_cleaning"] == "Stop cleaning"
    assert names["reset_plan_history"] == "Reset Smart Order"
    ordinary = set(names) - set(ADVANCED_ACTIONS)
    assert not any(names[key].startswith("Advanced:") for key in ordinary)


def test_everyday_action_copy_avoids_internal_terms() -> None:
    for key, service in STRINGS["services"].items():
        if key in ADVANCED_ACTIONS:
            continue
        texts = [service["name"], service["description"]]
        for field in service.get("fields", {}).values():
            texts += [field["name"], field["description"]]
        for text in texts:
            assert DENYLIST.search(text) is None, (key, text)
            assert not re.search(r"\b[a-z]+_[a-z_]+\b", text), (key, text)


def test_id_fields_are_advanced_and_plan_fields_hint_the_default() -> None:
    for key, field in (
        ("run_selected_plan", "preview_token"),
        ("stop_intelligent_cleaning", "expected_run_id"),
        ("save_plan", "plan_id"),
        ("save_plan", "start_timeout"),
        ("save_plan", "completion_timeout"),
        ("firmware_notification", "revision"),
    ):
        assert SERVICES[key]["fields"][field]["advanced"] is True
    plan_fields = [
        (key, service["fields"]["plan"])
        for key, service in SERVICES.items()
        if "plan" in (service or {}).get("fields", {})
    ]
    assert len(plan_fields) == 5
    for key, field in plan_fields:
        assert field["example"] == "Main floor"
        description = STRINGS["services"][key]["fields"]["plan"]["description"]
        assert description.startswith("Plan name or ID.")
        assert description.endswith("Find IDs with List cleaning plans.")
        assert ("Leave empty" in description) is not field.get("required", False)


def test_plan_setting_defaults_in_the_action_form_are_the_backend_defaults() -> None:
    """services.yaml is data Home Assistant reads, so its copy is pinned here."""
    fields = SERVICES["save_plan"]["fields"]
    legacy_fields = {"finish_current_room", "finish_current_room_threshold"}
    current_defaults = {
        key: value
        for key, value in PLAN_SETTING_DEFAULTS.items()
        if key not in legacy_fields
    }
    assert {key: fields[key]["default"] for key in current_defaults} == current_defaults
    for key in legacy_fields:
        assert "default" not in fields[key]
        assert fields[key]["advanced"] is True
    for key in ("clean_room_sequence", "preview_room_sequence"):
        assert (
            SERVICES[key]["fields"]["return_to_base"]["default"]
            == PLAN_SETTING_DEFAULTS["return_to_base"]
        )
    saved = SAVE_PLAN_SCHEMA(
        {"entity_id": "vacuum.robot", "name": "Plan", "rooms": [{"room": "Room 1"}]}
    )
    saved_defaults = {
        key: saved[key]
        for key in PLAN_SETTING_DEFAULTS
        if key not in {"finish_current_room", "finish_current_room_threshold"}
    }
    assert saved_defaults == {
        "enabled": True,
        "run_behavior": "intelligent",
        "return_to_base": True,
        "occupancy_aware": False,
        "before_after_photos": False,
        "start_timeout": 120,
        "completion_timeout": 21600,
    }
    assert "finish_current_room" not in saved
    assert "finish_current_room_threshold" not in saved
    sequence = CLEAN_ROOM_SEQUENCE_SCHEMA(
        {"entity_id": "vacuum.robot", "rooms": [{"room": "Room 1"}]}
    )
    assert sequence["return_to_base"] is True


def test_a_sequence_takes_rooms_entries_or_every_room() -> None:
    target = {"entity_id": "vacuum.robot"}
    rooms = [{"room": "Room 1"}]
    for schema in (CLEAN_ROOM_SEQUENCE_SCHEMA, PREVIEW_ROOM_SEQUENCE_SCHEMA):
        assert schema({**target, "all_rooms": True})["all_rooms"] is True
        assert "all_rooms" not in schema({**target, "all_rooms": False, "rooms": rooms})
        for refused in ({}, {"all_rooms": False}, {"all_rooms": True, "rooms": rooms}):
            with pytest.raises(probatio.Invalid, match="exactly one"):
                schema({**target, **refused})


def test_room_objects_declare_their_fields() -> None:
    for key, field in (
        ("clean_room_sequence", "rooms"),
        ("preview_room_sequence", "rooms"),
    ):
        selector = SERVICES[key]["fields"][field]["selector"]["object"]
        assert list(selector["fields"]) == ["room", "cleaning_mode", "coverage_setting"]
        assert selector["multiple"] is True
        assert selector["translation_key"] == "plan_room"
    assert set(STRINGS["selector"]["plan_room"]["fields"]) == {
        "room",
        "cleaning_mode",
        "coverage_setting",
    }


def test_plan_entry_objects_offer_a_room_or_an_area() -> None:
    entry_fields = [
        "room",
        "area",
        "cleaning_mode",
        "coverage_setting",
        "smart_stop",
        "smart_stop_threshold",
        "cadence",
    ]
    selector = SERVICES["save_plan"]["fields"]["rooms"]["selector"]["object"]
    assert list(selector["fields"]) == entry_fields
    assert not any(item.get("required") for item in selector["fields"].values())

    assert selector["multiple"] is True
    assert selector["translation_key"] == "plan_entry"
    assert list(STRINGS["selector"]["plan_entry"]["fields"]) == entry_fields
    smart_stop = selector["fields"]["smart_stop"]
    assert smart_stop["selector"] == {"boolean": None}
    assert "default" not in smart_stop
    threshold = selector["fields"]["smart_stop_threshold"]["selector"]["number"]
    assert threshold == {
        "min": 0,
        "max": 100,
        "step": 1,
        "unit_of_measurement": "%",
        "mode": "box",
    }
    threshold_copy = STRINGS["selector"]["plan_entry"]["fields"]["smart_stop_threshold"]
    assert threshold_copy["name"] == "Smart Stop threshold"
    assert threshold_copy["description"].startswith("Rooms only.")
    assert "percentage" in threshold_copy["description"]
    cadence = selector["fields"]["cadence"]["selector"]["object"]
    assert cadence["translation_key"] == "room_cadence"
    # The action UI offers every field the action's schema accepts.
    assert (
        set(cadence["fields"])
        == {str(key) for key in ROOM_CADENCE_SCHEMA.schema}
        == set(STRINGS["selector"]["room_cadence"]["fields"])
    )


def test_one_time_sequence_accepts_option_entries_and_keeps_legacy_rooms() -> None:
    entry = {
        "room": "Kitchen",
        "cleaning_mode": "vacuum",
        "coverage_setting": "standard",
        "smart_stop": True,
        "smart_stop_threshold": 65,
    }
    preview = PREVIEW_ROOM_SEQUENCE_SCHEMA(
        {"entity_id": "vacuum.robot", "entries": [entry]}
    )
    assert preview["entries"] == [entry]
    legacy = CLEAN_ROOM_SEQUENCE_SCHEMA(
        {"entity_id": "vacuum.robot", "rooms": [{"room": "Kitchen"}]}
    )
    assert len(legacy["rooms"]) == 1
    with pytest.raises(probatio.Invalid):
        PREVIEW_ROOM_SEQUENCE_SCHEMA(
            {
                "entity_id": "vacuum.robot",
                "rooms": [{"room": "Kitchen"}],
                "entries": [entry],
            }
        )


def test_save_plan_legacy_smart_stop_fields_remain_advanced_and_deprecated() -> None:
    fields = SERVICES["save_plan"]["fields"]
    translated = STRINGS["services"]["save_plan"]["fields"]
    for key, expected_name in (
        ("finish_current_room", "Legacy Smart Stop"),
        ("finish_current_room_threshold", "Legacy Smart Stop threshold"),
    ):
        assert fields[key]["advanced"] is True
        assert "default" not in fields[key]
        assert translated[key]["name"] == expected_name
        assert translated[key]["description"].startswith("Deprecated.")


def _selects() -> list[dict]:
    found = []

    def walk(node: object) -> None:
        if isinstance(node, dict):
            selector = node.get("selector")
            if isinstance(selector, dict) and isinstance(selector.get("select"), dict):
                found.append(selector["select"])
            for value in node.values():
                walk(value)

    walk(SERVICES)
    return found


def test_every_pick_list_is_translated() -> None:
    selects = _selects()
    assert selects
    for select in selects:
        labels = STRINGS["selector"][select["translation_key"]]["options"]
        assert set(select["options"]) == set(labels)
    items = STRINGS["selector"]["robot_data_item"]["options"]
    assert len(items) == 44
    for label in items.values():
        assert len(label.split()) <= 5
        assert "_" not in label


def test_every_action_has_an_icon() -> None:
    icons = json.loads((INTEGRATION / "icons.json").read_text())["services"]
    assert set(icons) == set(SERVICES)
    assert {icons[key]["service"] for key in ADVANCED_ACTIONS} == {"mdi:wrench-outline"}


def test_blueprints_are_named_and_every_input_is_described() -> None:
    names = set()
    inputs = 0
    for path in BLUEPRINTS:
        blueprint = load_yaml(path)["blueprint"]
        names.add(blueprint["name"])
        assert DENYLIST.search(blueprint["description"]) is None
        for key, item in blueprint["input"].items():
            inputs += 1
            assert item["description"].strip(), (path.name, key)
        if "plan" in blueprint["input"]:
            assert blueprint["input"]["plan"]["name"] == "Plan"
            assert blueprint["input"]["plan"]["default"] == ""
        if "vacuum" in blueprint["input"]:
            assert blueprint["input"]["vacuum"]["name"] == "Robot"
    assert names == {
        "Matic: Clean when everyone leaves",
        "Matic: Clean during quiet hours",
        "Matic: Clean after pets leave",
        "Matic: Clean on a schedule",
        "Matic: Send firmware alerts",
        "Matic: Photo trip on alert",
        "Matic: Saved photo trip",
        "Matic: Floor hazard alert",
    }
    # The firmware blueprint derives the robot from its sensor; the photo
    # blueprints ask for a place or route, a notify target and their options.
    assert inputs == 46


def _unique_keys(pairs: list[tuple[str, object]]) -> dict[str, object]:
    keys = [key for key, _value in pairs]
    duplicates = sorted({key for key in keys if keys.count(key) > 1})
    assert not duplicates, f"duplicate keys: {duplicates}"
    return dict(pairs)


def test_strings_name_each_key_once() -> None:
    # A repeated key silently replaces the earlier text when the JSON loads.
    for path in (INTEGRATION / "strings.json", INTEGRATION / "translations/en.json"):
        json.loads(path.read_text(), object_pairs_hook=_unique_keys)
