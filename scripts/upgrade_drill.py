#!/usr/bin/env python3
"""Upgrade from an older release, then roll back, against the simulated robot.

The older release runs from a temporary Git worktree with its own tests and
this checkout's simulator harness copied in. Phases share real store files:

1. seed (older): save a plan with a room schedule, finish one run and leave a
   second one cleaning when Home Assistant stops. The stores are copied as
   the pre-upgrade backup.
2. migrate (this checkout): start on another copy against a robot with no
   map, so only the migration can write the map cache.
3. upgrade (this checkout): settle the interrupted run and run the plan.
4. restore (older): run the plan on the pre-upgrade version-1 backup.
5. downgrade (older): only on the separate test copy, start on the newer
   stores, list the converted area as invalid, and leave history unchanged.

Afterwards the saved plan and room/area history must survive. The SLAM history
store must migrate with automatic, kept, and trash records, reject the old
reader without writes, and remain readable by the old release after restoring
the matching backup.

A release whose seed leaves a plan file below 1.13 is below the upgrade floor
and gets the refusal drill instead: this checkout must not start and must
leave every integration store file byte for byte, and the older release then
runs the plan on those same files. See docs/upgrade-drill.md.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import zlib
from copy import deepcopy
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
DRILL = "tests/e2e/upgrade_drill.py"
HARNESS = ("tests/__init__.py", "tests/e2e")
PLAN = "evening"
AREA_PLAN = "entry-area"
SMART_STOP_PLAN = "smart-stop-room"
SMART_STOP_AREA_PLAN = "smart-stop-area"
ENTRY_ID = "matic-upgrade-drill"
SCOPE = "matic_floor_scope"
CATALOG_KEYS = (SCOPE, "matic_floor_catalogs", "matic_unscoped_catalog")
PHASE_OUTPUT_LIMIT = 4000
# plan_storage.STORAGE_MINOR_VERSION, the oldest plan file this checkout reads.
PLAN_STORE_FLOOR = 13


class DrillFailed(RuntimeError):
    """A phase failed or the stores lost something across phases."""


def _phase_failure_output(stdout: str, stderr: str) -> str:
    """Keep pytest's useful failure and stderr diagnostics within a safe bound."""
    stdout = stdout.strip()
    stderr = stderr.strip()
    output = "\n".join(part for part in (stdout, stderr) if part)
    if len(output) <= PHASE_OUTPUT_LIMIT:
        return output

    # Keep pytest's assertion even when teardown noise follows it, and retain
    # captured per-test diagnostics and stderr independently.
    traceback_markers = (
        "AssertionError",
        "Traceback (most recent call last)",
        "\nE   ",
        "Error:",
    )
    marker_positions = [
        position
        for marker in traceback_markers
        if (position := stdout.find(marker)) >= 0
    ]
    # Pytest also prints "E      [100%]" as its first progress line.
    if stdout.startswith("E   ") and not stdout.partition("\n")[0].endswith("%]"):
        marker_positions.append(0)
    marker_position = min(marker_positions, default=stdout.find("FAILED "))
    stdout_limit = PHASE_OUTPUT_LIMIT * 3 // 5
    stderr_limit = PHASE_OUTPUT_LIMIT - stdout_limit - 64
    if marker_position >= 0:
        trace_limit = stdout_limit * 3 // 5
        start = max(0, marker_position - trace_limit // 3)
        trace_excerpt = stdout[start : start + trace_limit]
    else:
        trace_excerpt = stdout[-stdout_limit:]

    capture_headings = []
    offset = 0
    for line in stdout.splitlines(keepends=True):
        if "Captured " in line and line.lstrip().startswith("-"):
            capture_headings.append((offset, line))
        offset += len(line)
    capture_excerpt = ""
    capture_budget = stdout_limit - len(trace_excerpt) - 32
    for index, (offset, _heading) in enumerate(capture_headings):
        end = (
            capture_headings[index + 1][0]
            if index + 1 < len(capture_headings)
            else stdout.find("=== short test summary", offset)
        )
        if end < 0:
            end = len(stdout)
        section = stdout[offset:end].strip()
        section_limit = min(400, capture_budget)
        if section_limit <= 0:
            break
        if len(section) > section_limit:
            # Keep the exception behind a failed setup even after a long
            # sequence of component and fixture logs.
            cause = re.search(r"(?m)^[\w.]+(?:Error|Exception): .+$", section)
            suffix = " … captured output truncated …"
            if cause:
                suffix += "\n" + cause[0][: section_limit // 2]
            if section_limit > len(suffix):
                section = f"{section[: section_limit - len(suffix)]}{suffix}"
            else:
                section = section[:section_limit]
        capture_excerpt += f"\n{section}"
        capture_budget -= len(section) + 1
    stdout_excerpt = f"{trace_excerpt}{capture_excerpt}"
    if len(stderr) > stderr_limit:
        head_size = stderr_limit // 2
        tail_size = stderr_limit - head_size - 24
        stderr_excerpt = (
            f"{stderr[:head_size]}\n… stderr truncated …\n{stderr[-tail_size:]}"
        )
    else:
        stderr_excerpt = stderr
    excerpt = "\n".join(part for part in (stdout_excerpt, stderr_excerpt) if part)
    return excerpt[-PHASE_OUTPUT_LIMIT:]


def plan_state(config: Path) -> dict[str, Any]:
    """Return the drill robot's plan store as the phases left it."""
    store = json.loads((config / ".storage" / "matic_robot.plans").read_text())
    (robot,) = store["data"]["robots"].values()
    rotation = robot.get("rotations", {}).get(AREA_PLAN, {})
    area_records = rotation.get("areas", {})
    try:
        history_store = json.loads(history_path(config).read_text())
        history_data = history_store["data"]
        history_records = history_data["snapshots"]
    except (KeyError, OSError, TypeError, json.JSONDecodeError) as err:
        raise DrillFailed(f"SLAM history store is missing or invalid: {err}") from err
    if not isinstance(history_records, list):
        raise DrillFailed("SLAM history snapshots are not a list")
    history = {
        "version": history_store.get("version"),
        "minor_version": history_store.get("minor_version"),
        "generation": history_data.get("generation", 0),
        "records": [
            {
                "id": item.get("id"),
                "record_id": item.get("record_id"),
                "retention": item.get("retention", "automatic"),
                "deleted_until": item.get("deleted_until"),
                "deleted_retention": item.get("deleted_retention"),
            }
            for item in history_records
            if isinstance(item, dict)
        ],
    }
    return {
        "floor_catalogs": floor_catalogs(config),
        "minor_version": store["minor_version"],
        "plan": robot["plans"][PLAN],
        "area_plan": robot["plans"][AREA_PLAN],
        "smart_stop_plan": robot["plans"][SMART_STOP_PLAN],
        "smart_stop_area_plan": robot["plans"][SMART_STOP_AREA_PLAN],
        "completed_runs": {
            room_id: record["completed_runs"]
            for room_id, record in robot["rotations"][PLAN]["rooms"].items()
        },
        "last_run": robot["last_run"]["outcome"],
        "run_history": len(robot.get("run_history", [])),
        "areas": {
            area_id: {
                "name": area.get("name"),
                "circles": area.get("circles"),
                "outline": area.get("outline"),
                "map": {
                    key: area.get("map_binding", {}).get(key)
                    for key in ("mission_id", "partition_id", "geometry_sha256")
                },
            }
            for area_id, area in robot.get("areas", {}).items()
        },
        "area_completed_runs": {
            area_id: {
                "plan": area_records.get(area_id, {}).get("completed_runs", 0),
                "global": robot.get("area_history", {})
                .get(area_id, {})
                .get("completed_runs", 0),
            }
            for area_id in robot.get("areas", {})
        },
        "slam_history": history,
        "map_cache": map_cache(config),
    }


LAYERS = (("tiles", 0), ("structure_tiles", 1))
PAGE_LOG_HEADER = b"MATICPG\x01"
PAGE_RECORD = struct.Struct("<HBHI")
PAGE_MAGIC = 0x4750


def map_cache(config: Path) -> dict[str, dict[str, str]]:
    """Return the live map's pages in each format the phase left on disk.

    0.5 keeps one JSON file of base64 pages; 0.6 keeps a JSON index naming
    records in a binary log beside it. Each page maps ``layer:key`` to the
    SHA-256 of its bytes, so phases compare page by page. A log record that
    is missing or fails its checks maps to ``unreadable``.
    """
    storage = config / ".storage"
    cache: dict[str, dict[str, str]] = {}
    legacy = storage / f"matic_robot.slam_map.{ENTRY_ID}"
    if legacy.exists():
        data = json.loads(legacy.read_text())["data"]
        cache["v1"] = {
            f"{layer}:{base64.b64decode(item['key']).hex()}": hashlib.sha256(
                base64.b64decode(item["value"])
            ).hexdigest()
            for name, layer in LAYERS
            for item in data.get(name, ())
        }
    index = storage / f"matic_robot.slam_pages.{ENTRY_ID}"
    if index.exists():
        data = json.loads(index.read_text())["data"]
        log = storage / f"matic_robot.slam_pages.{ENTRY_ID}.{data['generation']}.bin"
        raw = log.read_bytes()[: data["length"]] if log.exists() else b""
        pages: dict[str, str] = {}
        for name, layer in LAYERS:
            for number, (offset, length) in enumerate(data.get(name, ())):
                page = page_record(raw, offset, length, layer)
                if page is None:
                    pages[f"{layer}:unreadable-{number}"] = "unreadable"
                else:
                    key, value = page
                    pages[f"{layer}:{key.hex()}"] = hashlib.sha256(value).hexdigest()
        cache["pages"] = pages
    return cache


def page_record(
    log: bytes, offset: int, length: int, layer: int
) -> tuple[bytes, bytes] | None:
    """Read one page log record, or None when it fails its checks."""
    if not log.startswith(PAGE_LOG_HEADER) or offset + length > len(log):
        return None
    record = log[offset : offset + length]
    if length < PAGE_RECORD.size + 4:
        return None
    magic, stored_layer, key_length, value_length = PAGE_RECORD.unpack_from(record)
    if (
        magic != PAGE_MAGIC
        or stored_layer != layer
        or PAGE_RECORD.size + key_length + value_length + 4 != length
        or zlib.crc32(record[:-4]) != int.from_bytes(record[-4:], "little")
    ):
        return None
    start = PAGE_RECORD.size
    return record[start : start + key_length], record[start + key_length : -4]


def require_map_cache(states: dict[str, dict[str, Any]]) -> None:
    """Check the migration moved every 0.5 page intact and the backup kept them.

    The migrate phase starts this checkout on a copy of the seeded stores
    against a robot with no map, so its pages can only come from the
    migration. The upgrade, against the mapped robot, must keep them.
    """
    seed = states["seed"]["map_cache"]
    if set(seed) != {"v1"} or not seed["v1"]:
        raise DrillFailed(f"seed left no 0.5 map cache: {sorted(seed)}")
    for phase in ("migrate", "upgrade"):
        cache = states[phase]["map_cache"]
        if set(cache) != {"pages"}:
            raise DrillFailed(f"{phase} did not move the map cache: {sorted(cache)}")
        if cache["pages"] != seed["v1"]:
            changed = sorted(set(seed["v1"].items()) ^ set(cache["pages"].items()))
            raise DrillFailed(f"{phase} changed the map's pages: {changed[:5]}")
    if states["restore"]["map_cache"] != seed:
        raise DrillFailed("the restored backup lost the 0.5 map cache")


def seed_legacy_smart_stop(config: Path) -> None:
    """Add old persisted plan-wide settings after the older runtime seed runs."""
    path = config / ".storage" / "matic_robot.plans"
    store = json.loads(path.read_text())
    (robot,) = store["data"]["robots"].values()
    for plan_id in (SMART_STOP_PLAN, SMART_STOP_AREA_PLAN):
        plan = robot["plans"][plan_id]
        plan["finish_current_room"] = True
        plan["finish_current_room_threshold"] = 73
    path.write_text(json.dumps(store))


def history_path(config: Path) -> Path:
    """Return the SLAM history store file under ``config``."""
    return config / ".storage" / f"matic_robot.slam_history.{ENTRY_ID}"


def integration_stores(config: Path) -> dict[str, bytes]:
    """Return every store file the integration owns under ``config``."""
    return {
        path.name: path.read_bytes()
        for path in (config / ".storage").glob("matic_robot.*")
    }


def require_unchanged_stores(before: dict[str, bytes], config: Path) -> None:
    """Raise unless the refused start left every integration store as saved."""
    after = integration_stores(config)
    changed = sorted(
        name
        for name in before.keys() | after.keys()
        if before.get(name) != after.get(name)
    )
    if changed:
        raise DrillFailed(f"refused start changed {', '.join(changed)}")


def require_unchanged_history(before: bytes, config: Path) -> None:
    """Raise unless the old release left the v2 history file byte for byte."""
    history = history_path(config)
    if not history.is_file() or history.read_bytes() != before:
        raise DrillFailed("old SLAM history reader rewrote the v2 store file")


def floor_catalogs(config: Path) -> dict[str, Any]:
    """Return the vacuum's entity options and the floor catalog store."""
    storage = config / ".storage"
    registry = json.loads((storage / "core.entity_registry").read_text())
    (vacuum,) = (
        entity
        for entity in registry["data"]["entities"]
        if entity["platform"] == "matic_robot"
        and entity["entity_id"].startswith("vacuum.")
    )
    store = storage / f"matic_robot.floor_catalogs.{ENTRY_ID}"
    return {
        "options": vacuum["options"].get("vacuum", {}),
        "store": json.loads(store.read_text())["data"]["catalog"]
        if store.exists()
        else None,
    }


def compare_floor_catalogs(states: dict[str, dict[str, Any]]) -> None:
    """Raise unless the floor catalogs move to the store and stay for 0.5,
    which restores its floor scope when it starts again."""
    seed = states["seed"]["floor_catalogs"]["options"]
    if not seed.get("area_mapping") or SCOPE not in seed:
        raise DrillFailed("seed did not map an Area in a floor catalog")
    catalog = {key: value for key, value in seed.items() if key in CATALOG_KEYS}
    left = {key: value for key, value in seed.items() if key != SCOPE}
    upgraded = states["upgrade"]["floor_catalogs"]
    if upgraded["store"] != catalog:
        raise DrillFailed("upgrade did not move the floor catalogs to its store")
    if upgraded["options"] != left:
        raise DrillFailed("upgrade changed the floor catalogs left for 0.5")
    if states["downgrade"]["floor_catalogs"]["options"] != seed:
        raise DrillFailed("downgrade did not restore 0.5's floor catalogs")
    if states["restore"]["floor_catalogs"]["options"] != seed:
        raise DrillFailed("restored backup lost the floor catalogs")


def compare_plans(states: dict[str, dict[str, Any]]) -> None:
    """Compare each phase with its independently expected plan representation.

    0.6 migrates the old plan-wide Smart Stop pair into per-entry settings,
    so comparing the literal seed and upgraded shapes would reject a valid
    migration. The backup restore must still match the original legacy shape.
    """
    seed = states["seed"]
    migrated_plans = {
        "plan": _expected_smart_stop_migration(seed["plan"]),
        "area_plan": _expected_smart_stop_migration(seed["area_plan"]),
        "smart_stop_plan": _expected_smart_stop_migration(seed["smart_stop_plan"]),
        "smart_stop_area_plan": _expected_smart_stop_migration(
            seed["smart_stop_area_plan"]
        ),
    }
    for phase, state in states.items():
        if phase in {"seed", "restore"}:
            expected = {
                "plan": seed["plan"],
                "area_plan": seed["area_plan"],
                "smart_stop_plan": seed["smart_stop_plan"],
                "smart_stop_area_plan": seed["smart_stop_area_plan"],
            }
        else:
            expected = migrated_plans
        for key, description in (
            ("plan", "saved plan"),
            ("area_plan", "saved custom-area plan"),
            ("smart_stop_plan", "saved Smart Stop plan"),
            ("smart_stop_area_plan", "saved Smart Stop area plan"),
        ):
            if state.get(key) != expected[key]:
                raise DrillFailed(f"{phase} changed the {description}")
        for room_id, runs in seed["completed_runs"].items():
            if state["completed_runs"].get(room_id, 0) < runs:
                raise DrillFailed(f"{phase} lost completed runs for {room_id}")
        if state.get("areas", {}) != seed.get("areas", {}):
            raise DrillFailed(f"{phase} changed the saved areas or their geometry")
        for area_id, runs in seed.get("area_completed_runs", {}).items():
            current = state.get("area_completed_runs", {}).get(area_id, {})
            for scope, count in runs.items():
                if current.get(scope, 0) < count:
                    raise DrillFailed(
                        f"{phase} lost {scope} completed runs for area {area_id}"
                    )


def _expected_smart_stop_migration(plan: dict[str, Any]) -> dict[str, Any]:
    """Derive the documented 0.6 entry policy from an older stored plan."""
    expected = deepcopy(plan)
    enabled = expected.pop("finish_current_room", False) is True
    threshold = expected.pop("finish_current_room_threshold", 50)
    if (
        not isinstance(threshold, int)
        or isinstance(threshold, bool)
        or not 0 <= threshold <= 100
    ):
        threshold = 50
    rooms = expected.get("rooms", [])
    if isinstance(rooms, list):
        for room in rooms:
            if isinstance(room, dict):
                room.setdefault("smart_stop", enabled)
                room.setdefault("smart_stop_threshold", threshold)
    entries = expected.get("entries", [])
    if isinstance(entries, list):
        for entry in entries:
            if isinstance(entry, dict) and entry.get("kind") == "area":
                entry.setdefault("smart_stop", enabled)
    return expected


def compare(states: dict[str, dict[str, Any]]) -> None:
    """Raise unless plan and legacy history survive the safe rollback flow."""
    compare_plans(states)
    legacy = states["seed"].get("slam_history")
    if legacy is not None:
        upgraded = states["upgrade"].get("slam_history", {})
        refused = states["downgrade"].get("slam_history", {})
        restored = states["restore"].get("slam_history", {})
        if legacy.get("version") != 1 or upgraded.get("version") != 2:
            raise DrillFailed("SLAM history did not migrate from storage v1 to v2")
        legacy_ids = {item.get("id") for item in legacy.get("records", [])}
        upgraded_records = upgraded.get("records", [])
        if not legacy_ids or not legacy_ids.issubset(
            {item.get("id") for item in upgraded_records}
        ):
            raise DrillFailed("SLAM history migration lost legacy snapshot identity")
        retentions = [item.get("retention") for item in upgraded_records]
        for retention in ("automatic", "kept", "trash"):
            if retention not in retentions:
                raise DrillFailed(
                    f"upgraded SLAM history did not preserve {retention} records"
                )
        if refused != upgraded:
            raise DrillFailed("old SLAM history reader changed the v2 store")
        if restored.get("version") != 1:
            raise DrillFailed("restored backup is not readable SLAM history v1")
        restored_ids = {item.get("id") for item in restored.get("records", [])}
        if not legacy_ids.issubset(restored_ids):
            raise DrillFailed("restored SLAM history backup lost legacy records")


def require_smart_stop_evidence(states: dict[str, dict[str, Any]]) -> None:
    """Require the upgrade phase to exercise both per-entry policy types."""
    seed = states["seed"]
    upgraded = states["upgrade"]
    room_policy = next(
        (
            room
            for room in upgraded["smart_stop_plan"].get("rooms", [])
            if isinstance(room, dict)
            and room.get("smart_stop") is True
            and room.get("smart_stop_threshold") not in (None, 50)
        ),
        None,
    )
    area_policy = next(
        (
            entry
            for entry in upgraded["smart_stop_area_plan"].get("entries", [])
            if isinstance(entry, dict)
            and entry.get("kind") == "area"
            and entry.get("smart_stop") is True
        ),
        None,
    )
    if (
        seed["smart_stop_plan"].get("finish_current_room") is not True
        or room_policy is None
    ):
        raise DrillFailed(
            "upgrade did not preserve an enabled nondefault room threshold"
        )
    if (
        seed["smart_stop_area_plan"].get("finish_current_room") is not True
        or area_policy is None
    ):
        raise DrillFailed("upgrade did not preserve the enabled custom-area switch")


def require_area_evidence(states: dict[str, dict[str, Any]]) -> None:
    """Require the seed phase to exercise a saved and completed custom area."""
    seed = states["seed"]
    area = seed["areas"].get("entry_rug")
    entries = seed["area_plan"].get("entries", [])
    completed = seed["area_completed_runs"].get("entry_rug", {})
    if area is None or not any(
        entry.get("kind") == "area" and entry.get("area_id") == "entry_rug"
        for entry in entries
        if isinstance(entry, dict)
    ):
        raise DrillFailed("seed did not preserve the saved area in its plan")
    if completed.get("plan", 0) < 1 or completed.get("global", 0) < 1:
        raise DrillFailed("seed did not complete the saved area in the managed plan")


def run_phase(
    checkout: Path,
    phase: str,
    config: Path,
    *,
    skip_area_plan: bool = False,
    skip_smart_stop_area_plan: bool = False,
) -> None:
    """Run one drill phase with the integration from ``checkout``."""
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "pytest",
            f"{DRILL}::test_{phase}",
            "-q",
            "--tb=short",
            "-p",
            "no:cacheprovider",
            # Older tags lack our pytest options. respx can import httpx
            # before Home Assistant installs its alias.
            "-p",
            "no:respx",
        ],
        cwd=checkout,
        env={
            **os.environ,
            "MATIC_DRILL_CONFIG": str(config),
            "MATIC_DRILL_SKIP_AREA_PLAN": "1" if skip_area_plan else "0",
            "MATIC_DRILL_SKIP_SMART_STOP_AREA_PLAN": (
                "1" if skip_smart_stop_area_plan else "0"
            ),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode:
        details = _phase_failure_output(result.stdout, result.stderr)
        raise DrillFailed(f"{phase} failed:\n{details}")


def prepare_older(tag: str, worktree: Path) -> None:
    """Check out the older release and copy this checkout's harness into it."""
    subprocess.run(
        ["git", "-C", str(ROOT), "worktree", "add", "--detach", str(worktree), tag],
        capture_output=True,
        check=True,
    )
    shutil.rmtree(worktree / "tests" / "e2e", ignore_errors=True)
    for path in HARNESS:
        source = ROOT / path
        if source.is_dir():
            shutil.copytree(
                source, worktree / path, ignore=shutil.ignore_patterns("__pycache__")
            )
        else:
            shutil.copy2(source, worktree / path)


def check_downgrade(older: Path, live: Path) -> None:
    """Even an older release that fails setup can overwrite a newer history."""
    history = history_path(live).read_bytes()
    try:
        run_phase(older, "downgrade", live)
    finally:
        require_unchanged_history(history, live)


def drill(tag: str, work: Path) -> dict[str, dict[str, Any]]:
    """Run every phase and return the plan store after each one."""
    older = work / "older"
    prepare_older(tag, older)
    try:
        live, backup = work / "config", work / "backup"
        live.mkdir()
        states = {}
        run_phase(older, "seed", live)
        states["seed"] = plan_state(live)
        if states["seed"]["minor_version"] < PLAN_STORE_FLOOR:
            stores = integration_stores(live)
            run_phase(ROOT, "refused", live)
            require_unchanged_stores(stores, live)
            run_phase(
                older,
                "restore",
                live,
                skip_area_plan=True,
                skip_smart_stop_area_plan=True,
            )
            states["restore"] = plan_state(live)
            compare_plans(states)
            return states
        seed_legacy_smart_stop(live)
        states["seed"] = plan_state(live)
        shutil.copytree(live, backup)
        migrated = work / "migrated"
        shutil.copytree(live, migrated)
        run_phase(ROOT, "migrate", migrated)
        states["migrate"] = plan_state(migrated)
        run_phase(ROOT, "upgrade", live)
        states["upgrade"] = plan_state(live)
        # Exercise the documented way back before testing an in-place
        # downgrade, which may fail even when the backup works.
        run_phase(older, "restore", backup)
        states["restore"] = plan_state(backup)
        compare_plans(states)
        check_downgrade(older, live)
        states["downgrade"] = plan_state(live)
    finally:
        subprocess.run(
            ["git", "-C", str(ROOT), "worktree", "remove", "--force", str(older)],
            capture_output=True,
            check=False,
        )
    require_area_evidence(states)
    require_map_cache(states)
    compare(states)
    require_smart_stop_evidence(states)
    compare_floor_catalogs(states)
    return states


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("tag", help="older release tag, for example v0.5.4")
    args = parser.parse_args(argv)
    with tempfile.TemporaryDirectory(prefix="matic-upgrade-drill-") as work:
        try:
            states = drill(args.tag, Path(work))
        except DrillFailed as err:
            print(err, file=sys.stderr)
            return 1
    for phase, state in states.items():
        runs = sorted(state["completed_runs"].values())
        areas = sorted(
            record["plan"] for record in state["area_completed_runs"].values()
        )
        slam_history = state["slam_history"]
        retentions = sorted(item["retention"] for item in slam_history["records"])
        map_pages = {name: len(pages) for name, pages in state["map_cache"].items()}
        print(
            f"{phase:10} last run {state['last_run']:10} room runs {runs} "
            f"area runs {areas} plan history {state['run_history']} "
            f"SLAM v{slam_history['version']} {retentions} "
            f"map pages {map_pages}"
        )
    if "upgrade" not in states:
        print(
            f"passed: {args.tag} is below the upgrade floor; this checkout did "
            "not start, left every store file unchanged, and the older release "
            "ran its plan on them"
        )
        return 0
    print(
        "passed: plan/area history survived; SLAM history migrated v1→v2, the "
        "old reader left its bytes unchanged, and the restored v1 backup was "
        "usable; every map page moved to its page log intact and the backup "
        "kept 0.5's"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
