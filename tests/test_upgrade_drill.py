"""Upgrade drill store comparison tests."""

from __future__ import annotations

import ast
import json
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from custom_components.matic_robot.plan_storage import STORAGE_MINOR_VERSION
from scripts import upgrade_drill
from scripts.upgrade_drill import (
    PHASE_OUTPUT_LIMIT,
    PLAN_STORE_FLOOR,
    DrillFailed,
    _expected_smart_stop_migration,
    _phase_failure_output,
    compare,
    compare_floor_catalogs,
    history_path,
    integration_stores,
    plan_state,
    require_unchanged_history,
    require_unchanged_stores,
    run_phase,
)


def _state(runs: int, cadence: int = 3) -> dict[str, Any]:
    return {
        "plan": {
            "finish_current_room": False,
            "finish_current_room_threshold": 50,
            "rooms": [{"room_id": "kitchen", "cadence": {"mop_every_n": cadence}}],
        },
        "area_plan": {
            "finish_current_room": False,
            "finish_current_room_threshold": 50,
            "rooms": [],
            "entries": [],
        },
        "smart_stop_plan": {
            "finish_current_room": False,
            "finish_current_room_threshold": 50,
            "rooms": [{"room_id": "kitchen"}],
            "entries": [{"kind": "room", "room_id": "kitchen"}],
        },
        "smart_stop_area_plan": {
            "finish_current_room": False,
            "finish_current_room_threshold": 50,
            "rooms": [],
            "entries": [{"kind": "area", "area_id": "entry_rug"}],
        },
        "completed_runs": {"kitchen": runs},
        "areas": {},
        "area_completed_runs": {},
    }


def test_plan_state_reads_the_drill_robot(tmp_path: Path) -> None:
    storage = tmp_path / ".storage"
    storage.mkdir()
    robot = {
        "plans": {
            "evening": {
                "rooms": [],
                "entries": [],
            },
            "entry-area": {
                "rooms": [],
                "entries": [{"kind": "area", "area_id": "entry_rug"}],
            },
            "smart-stop-room": {
                "rooms": [{"room_id": "kitchen"}],
                "entries": [{"kind": "room", "room_id": "kitchen"}],
            },
            "smart-stop-area": {
                "rooms": [],
                "entries": [{"kind": "area", "area_id": "entry_rug"}],
            },
        },
        "rotations": {
            "evening": {"rooms": {"kitchen": {"completed_runs": 2}}},
            "entry-area": {
                "areas": {"entry_rug": {"completed_runs": 4}},
            },
        },
        "areas": {
            "entry_rug": {
                "name": "Entry rug",
                "circles": [{"x": 1.0, "y": 0.75, "radius": 0.25}],
                "map_binding": {
                    "mission_id": 7,
                    "partition_id": "partition",
                    "geometry_sha256": "a" * 64,
                },
            }
        },
        "area_history": {"entry_rug": {"completed_runs": 4}},
        "last_run": {"outcome": "completed"},
    }
    (storage / "matic_robot.plans").write_text(
        json.dumps({"minor_version": 13, "data": {"robots": {"SIM": robot}}})
    )
    (storage / "matic_robot.slam_history.matic-upgrade-drill").write_text(
        json.dumps(
            {
                "version": 2,
                "minor_version": 1,
                "data": {
                    "generation": 3,
                    "snapshots": [
                        {"id": "a" * 24, "record_id": "b" * 32, "retention": "kept"}
                    ],
                },
            }
        )
    )
    options = {"matic_floor_scope": "floor", "matic_floor_catalogs": {"floor": {}}}
    (storage / "core.entity_registry").write_text(
        json.dumps(
            {
                "data": {
                    "entities": [
                        {"platform": "matic_robot", "entity_id": "sensor.x"},
                        {
                            "platform": "matic_robot",
                            "entity_id": "vacuum.sim",
                            "options": {"vacuum": options},
                        },
                    ]
                }
            }
        )
    )
    assert plan_state(tmp_path)["floor_catalogs"] == {
        "options": options,
        "store": None,
    }
    (storage / "matic_robot.floor_catalogs.matic-upgrade-drill").write_text(
        json.dumps({"data": {"catalog": options}})
    )
    state = plan_state(tmp_path)
    assert state.pop("floor_catalogs")["store"] == options
    assert state == {
        "minor_version": 13,
        "plan": {"rooms": [], "entries": []},
        "area_plan": {
            "rooms": [],
            "entries": [{"kind": "area", "area_id": "entry_rug"}],
        },
        "smart_stop_plan": {
            "rooms": [{"room_id": "kitchen"}],
            "entries": [{"kind": "room", "room_id": "kitchen"}],
        },
        "smart_stop_area_plan": {
            "rooms": [],
            "entries": [{"kind": "area", "area_id": "entry_rug"}],
        },
        "completed_runs": {"kitchen": 2},
        "last_run": "completed",
        "run_history": 0,
        "areas": {
            "entry_rug": {
                "name": "Entry rug",
                "circles": [{"x": 1.0, "y": 0.75, "radius": 0.25}],
                "outline": None,
                "map": {
                    "mission_id": 7,
                    "partition_id": "partition",
                    "geometry_sha256": "a" * 64,
                },
            }
        },
        "area_completed_runs": {"entry_rug": {"plan": 4, "global": 4}},
        "slam_history": {
            "version": 2,
            "minor_version": 1,
            "generation": 3,
            "records": [
                {
                    "id": "a" * 24,
                    "record_id": "b" * 32,
                    "retention": "kept",
                    "deleted_until": None,
                    "deleted_retention": None,
                }
            ],
        },
        "map_cache": {},
    }


def test_rollback_must_keep_the_plan_and_room_history() -> None:
    seed = _state(1)
    upgrade = _state(2)
    upgrade["plan"] = _expected_smart_stop_migration(seed["plan"])
    upgrade["area_plan"] = _expected_smart_stop_migration(seed["area_plan"])
    upgrade["smart_stop_plan"] = _expected_smart_stop_migration(seed["smart_stop_plan"])
    upgrade["smart_stop_area_plan"] = _expected_smart_stop_migration(
        seed["smart_stop_area_plan"]
    )
    restore = _state(1)
    compare({"seed": seed, "upgrade": upgrade, "restore": restore})
    compare({"seed": seed, "downgrade": upgrade, "restore": restore})
    with pytest.raises(DrillFailed, match="downgrade changed the saved plan"):
        changed = _state(2, cadence=4)
        changed["plan"] = _expected_smart_stop_migration(changed["plan"])
        changed["area_plan"] = _expected_smart_stop_migration(changed["area_plan"])
        changed["smart_stop_plan"] = _expected_smart_stop_migration(
            changed["smart_stop_plan"]
        )
        changed["smart_stop_area_plan"] = _expected_smart_stop_migration(
            changed["smart_stop_area_plan"]
        )
        compare({"seed": seed, "downgrade": changed})
    with pytest.raises(DrillFailed, match="restore lost completed runs"):
        compare({"seed": _state(2), "restore": _state(1)})


def test_seed_blocks_respx_without_the_current_pytest_config(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Older tags lack the plugin exclusion in this checkout's pyproject.toml."""
    monkeypatch.delenv("PYTEST_ADDOPTS", raising=False)
    monkeypatch.setenv("PYTEST_DISABLE_PLUGIN_AUTOLOAD", "1")
    fixture = tmp_path / "test_plugins.py"
    fixture.write_text(
        "def test_seed(pytestconfig):\n"
        "    assert pytestconfig.pluginmanager.is_blocked('respx')\n"
    )
    monkeypatch.setattr(upgrade_drill, "DRILL", fixture.name)
    run_phase(tmp_path, "seed", tmp_path / "config")


def test_phase_failure_keeps_assertion_and_stderr_with_noisy_tails(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    stdout = (
        "AssertionError: expected coverage\n"
        + ("stdout teardown noise\n" * 500)
        + "FAILED tests/e2e/test_upgrade.py::test_coverage\n"
    )
    stderr = "simulator stderr diagnostic\n" + ("stderr teardown noise\n" * 500)

    result = SimpleNamespace(returncode=1, stdout=stdout, stderr=stderr)
    monkeypatch.setattr(
        "scripts.upgrade_drill.subprocess.run", lambda *args, **kwargs: result
    )

    with pytest.raises(DrillFailed) as error:
        run_phase(tmp_path, "upgrade", tmp_path / "config")

    message = str(error.value)
    assert "AssertionError: expected coverage" in message
    assert "simulator stderr diagnostic" in message
    assert message.count("stdout teardown noise") < 500
    assert message.count("stderr teardown noise") < 500
    assert len(message.partition("\n")[2]) <= PHASE_OUTPUT_LIMIT


def test_phase_failure_includes_captured_pytest_diagnostics(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("PYTEST_DISABLE_PLUGIN_AUTOLOAD", "1")
    fixture = tmp_path / "test_failure_fixture.py"
    fixture.write_text(
        "import sys\n"
        "def test_upgrade():\n"
        "    print('simulator captured stdout diagnostic')\n"
        "    print('simulator captured stderr diagnostic', file=sys.stderr)\n"
        "    print('teardown noise ' * 1200)\n"
        "    assert False, 'expected coverage assertion'\n"
    )
    monkeypatch.setattr("scripts.upgrade_drill.DRILL", fixture.name)

    with pytest.raises(DrillFailed) as error:
        run_phase(tmp_path, "upgrade", tmp_path / "config")

    message = str(error.value)
    assert "expected coverage assertion" in message
    assert "simulator captured stdout diagnostic" in message
    assert "simulator captured stderr diagnostic" in message
    assert len(message.partition("\n")[2]) <= PHASE_OUTPUT_LIMIT


def test_phase_failure_ignores_progress_and_keeps_the_logged_exception() -> None:
    error = "homeassistant.exceptions.UnsupportedStorageVersionError: wrong history"
    stdout = (
        "E                                                               [100%]\n"
        + "setup wrapper\n" * 300
        + "E   assert False\n"
        + "---------------- Captured log setup ----------------\n"
        + "loading fixture\n" * 200
        + error
        + "\n"
        + "teardown noise\n" * 200
    )

    excerpt = _phase_failure_output(stdout, "stderr diagnostic")

    assert "E   assert False" in excerpt
    assert error in excerpt
    assert "stderr diagnostic" in excerpt
    assert len(excerpt) <= PHASE_OUTPUT_LIMIT


def test_phase_failure_prefers_earliest_traceback_over_later_assertion() -> None:
    stdout = (
        "Traceback (most recent call last):\n"
        + ("teardown noise\n" * 500)
        + "AssertionError: late summary\n"
        + ("summary noise\n" * 500)
        + "FAILED test_example.py::test_failure\n"
    )

    excerpt = _phase_failure_output(stdout, "stderr diagnostic")

    assert excerpt.startswith("Traceback (most recent call last):")
    assert "stderr diagnostic" in excerpt
    assert len(excerpt) <= PHASE_OUTPUT_LIMIT


def test_phase_failure_with_small_capture_budget_keeps_bounded_prefix() -> None:
    stdout = (
        "traceback context\n"
        + ("diagnostic noise\n" * 70)
        + "---------------- Captured stdout call ----------------\n"
        + ("stdout captured noise\n" * 10)
        + "---------------- Captured stderr call ----------------\n"
        + "stderr captured diagnostic\n"
    )
    stdout = stdout[:2350].ljust(2360, "x")

    excerpt = _phase_failure_output(stdout, "subprocess stderr\n" + ("s" * 2100))

    assert excerpt.startswith("traceback context")
    assert len(excerpt) <= PHASE_OUTPUT_LIMIT


def test_rollback_must_keep_custom_area_identity_geometry_and_history() -> None:
    seed = _state(1)
    seed["areas"] = {
        "entry_rug": {
            "name": "Entry rug",
            "circles": [{"x": 1.0, "y": 0.75, "radius": 0.25}],
            "outline": None,
            "map": {
                "mission_id": 7,
                "partition_id": "partition",
                "geometry_sha256": "a" * 64,
            },
        }
    }
    seed["area_completed_runs"] = {"entry_rug": {"plan": 1, "global": 1}}
    intact = _state(2)
    intact["plan"] = _expected_smart_stop_migration(intact["plan"])
    intact["smart_stop_plan"] = _expected_smart_stop_migration(
        intact["smart_stop_plan"]
    )
    intact["smart_stop_area_plan"] = _expected_smart_stop_migration(
        intact["smart_stop_area_plan"]
    )
    intact["area_plan"] = _expected_smart_stop_migration(seed["area_plan"])
    intact["areas"] = seed["areas"]
    intact["area_completed_runs"] = {"entry_rug": {"plan": 2, "global": 2}}
    compare({"seed": seed, "upgrade": intact})

    changed = _state(2)
    changed["plan"] = _expected_smart_stop_migration(changed["plan"])
    changed["smart_stop_plan"] = _expected_smart_stop_migration(
        changed["smart_stop_plan"]
    )
    changed["smart_stop_area_plan"] = _expected_smart_stop_migration(
        changed["smart_stop_area_plan"]
    )
    changed["area_plan"] = _expected_smart_stop_migration(seed["area_plan"])
    changed["areas"] = {
        "entry_rug": {
            **seed["areas"]["entry_rug"],
            "circles": [{"x": 1.1, "y": 0.75, "radius": 0.25}],
        }
    }
    changed["area_completed_runs"] = intact["area_completed_runs"]
    with pytest.raises(DrillFailed, match="changed the saved areas"):
        compare({"seed": seed, "upgrade": changed})

    missing_history = _state(2)
    missing_history["plan"] = seed["plan"]
    missing_history["smart_stop_plan"] = seed["smart_stop_plan"]
    missing_history["smart_stop_area_plan"] = seed["smart_stop_area_plan"]
    missing_history["area_plan"] = seed["area_plan"]
    missing_history["areas"] = seed["areas"]
    missing_history["area_completed_runs"] = {"entry_rug": {"plan": 0, "global": 0}}
    with pytest.raises(DrillFailed, match="lost plan completed runs for area"):
        compare({"seed": seed, "restore": missing_history})


def test_history_migration_requires_safe_downgrade_refusal_and_matching_restore() -> (
    None
):
    seed = _state(1)
    seed["slam_history"] = {
        "version": 1,
        "records": [{"id": "legacy-snapshot"}],
    }
    migrated = _state(2)
    migrated["plan"] = _expected_smart_stop_migration(seed["plan"])
    migrated["area_plan"] = _expected_smart_stop_migration(seed["area_plan"])
    migrated["smart_stop_plan"] = _expected_smart_stop_migration(
        seed["smart_stop_plan"]
    )
    migrated["smart_stop_area_plan"] = _expected_smart_stop_migration(
        seed["smart_stop_area_plan"]
    )
    migrated["slam_history"] = {
        "version": 2,
        "records": [
            {"id": "legacy-snapshot", "retention": "automatic"},
            {"id": "kept-snapshot", "retention": "kept"},
            {"id": "trash-snapshot", "retention": "trash"},
        ],
    }
    restored = _state(1)
    restored["slam_history"] = {
        "version": 1,
        "records": [{"id": "legacy-snapshot"}],
    }
    states = {
        "seed": seed,
        "upgrade": migrated,
        "downgrade": {
            **migrated,
            "completed_runs": _state(2)["completed_runs"],
            "slam_history": migrated["slam_history"],
        },
        "restore": restored,
    }
    compare(states)
    changed_downgrade = {
        **states,
        "downgrade": {
            **states["downgrade"],
            "slam_history": {"version": 1, "records": []},
        },
    }
    with pytest.raises(
        DrillFailed, match="old SLAM history reader changed the v2 store"
    ):
        compare(changed_downgrade)

    missing_trash = {
        **states,
        "upgrade": {
            **migrated,
            "slam_history": {
                "version": 2,
                "records": migrated["slam_history"]["records"][:2],
            },
        },
        "downgrade": {
            **states["downgrade"],
            "slam_history": {
                "version": 2,
                "records": migrated["slam_history"]["records"][:2],
            },
        },
    }
    with pytest.raises(DrillFailed, match="did not preserve trash records"):
        compare(missing_trash)

    missing_backup = {
        **states,
        "restore": {
            **restored,
            "slam_history": {"version": 1, "records": []},
        },
    }
    with pytest.raises(
        DrillFailed, match="restored SLAM history backup lost legacy records"
    ):
        compare(missing_backup)


def test_saved_plan_migration_is_checked_against_expected_per_entry_settings() -> None:
    seed = _state(1)
    seed["smart_stop_plan"]["finish_current_room"] = True
    seed["smart_stop_plan"]["finish_current_room_threshold"] = 73
    seed["smart_stop_plan"]["rooms"] = [
        {"room_id": "kitchen", "cadence": {"mop_every_n": 3}}
    ]
    seed["smart_stop_area_plan"]["finish_current_room"] = True
    seed["smart_stop_area_plan"]["entries"] = [{"kind": "area", "area_id": "entry_rug"}]
    expected_plan = _expected_smart_stop_migration(seed["smart_stop_plan"])
    expected_area_plan = _expected_smart_stop_migration(seed["smart_stop_area_plan"])
    assert expected_plan["rooms"] == [
        {
            "room_id": "kitchen",
            "cadence": {"mop_every_n": 3},
            "smart_stop": True,
            "smart_stop_threshold": 73,
        }
    ]
    assert expected_area_plan["entries"] == [
        {"kind": "area", "area_id": "entry_rug", "smart_stop": True}
    ]

    upgraded = _state(2)
    upgraded["plan"] = _expected_smart_stop_migration(seed["plan"])
    upgraded["area_plan"] = _expected_smart_stop_migration(seed["area_plan"])
    upgraded["smart_stop_plan"] = expected_plan
    upgraded["smart_stop_area_plan"] = expected_area_plan
    restored = _state(1)
    restored["smart_stop_plan"] = seed["smart_stop_plan"]
    restored["smart_stop_area_plan"] = seed["smart_stop_area_plan"]
    compare({"seed": seed, "upgrade": upgraded, "restore": restored})

    wrong_threshold = _state(2)
    wrong_threshold["plan"] = _expected_smart_stop_migration(seed["plan"])
    wrong_threshold["area_plan"] = _expected_smart_stop_migration(seed["area_plan"])
    wrong_threshold["smart_stop_plan"] = deepcopy(expected_plan)
    wrong_threshold["smart_stop_plan"]["rooms"][0]["smart_stop_threshold"] = 50
    wrong_threshold["smart_stop_area_plan"] = expected_area_plan
    with pytest.raises(DrillFailed, match="upgrade changed the saved Smart Stop plan"):
        compare({"seed": seed, "upgrade": wrong_threshold})


def test_floor_catalogs_move_to_the_store_and_stay_in_the_options() -> None:
    seed = {
        "area_mapping": {"kitchen": ["room-1"]},
        "matic_floor_scope": "floor",
        "matic_floor_catalogs": {"floor": {"area_mapping": {"kitchen": ["room-1"]}}},
    }
    catalog = {key: value for key, value in seed.items() if key != "area_mapping"}
    left = {key: value for key, value in seed.items() if key != "matic_floor_scope"}

    def states(**phases: dict) -> dict:
        default = {
            "seed": {"options": seed, "store": None},
            "upgrade": {"options": left, "store": catalog},
            "downgrade": {"options": seed, "store": catalog},
            "restore": {"options": seed, "store": None},
        }
        return {
            phase: {"floor_catalogs": phases.get(phase, value)}
            for phase, value in default.items()
        }

    compare_floor_catalogs(states())
    for phases, message in (
        ({"seed": {"options": left, "store": None}}, "seed did not map"),
        ({"upgrade": {"options": left, "store": None}}, "did not move"),
        ({"upgrade": {"options": seed, "store": catalog}}, "upgrade changed"),
        ({"downgrade": {"options": left, "store": catalog}}, "did not restore"),
        ({"restore": {"options": left, "store": None}}, "restored backup lost"),
    ):
        with pytest.raises(DrillFailed, match=message):
            compare_floor_catalogs(states(**phases))


def test_downgrade_must_leave_the_history_file_byte_for_byte(tmp_path: Path) -> None:
    path = history_path(tmp_path)
    path.parent.mkdir()
    stored = b'{"version": 2, "data": {"snapshots": [{"id": "a", "scene": "x"}]}}'
    path.write_bytes(stored)
    require_unchanged_history(stored, tmp_path)

    path.write_bytes(b'{"version": 2, "data": {"snapshots": [{"id": "a"}]}}')
    with pytest.raises(DrillFailed, match="rewrote the v2 store file"):
        require_unchanged_history(stored, tmp_path)


@pytest.mark.parametrize("change", ["overwrite", "remove", "none"])
def test_failed_downgrade_still_checks_history(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, change: str
) -> None:
    path = history_path(tmp_path)
    path.parent.mkdir()
    path.write_bytes(b'{"version": 2}')

    def fail(_older: Path, phase: str, _live: Path) -> None:
        assert phase == "downgrade"
        if change == "overwrite":
            path.write_bytes(b'{"version": 1}')
        elif change == "remove":
            path.unlink()
        raise DrillFailed("setup failed")

    monkeypatch.setattr(upgrade_drill, "run_phase", fail)
    reason = "setup failed" if change == "none" else "rewrote the v2 store"
    with pytest.raises(DrillFailed, match=reason) as failure:
        upgrade_drill.check_downgrade(tmp_path / "older", tmp_path)
    if change != "none":
        assert str(failure.value.__context__) == "setup failed"


def _seed_stores(config: Path, minor_version: int) -> None:
    storage = config / ".storage"
    storage.mkdir(parents=True)
    (storage / "matic_robot.plans").write_text(
        json.dumps({"minor_version": minor_version})
    )
    (storage / "matic_robot.firmware").write_text("{}")
    (storage / "core.entity_registry").write_text("{}")


def test_refused_start_must_leave_every_integration_store(tmp_path: Path) -> None:
    _seed_stores(tmp_path, 12)
    stores = integration_stores(tmp_path)
    assert sorted(stores) == ["matic_robot.firmware", "matic_robot.plans"]
    require_unchanged_stores(stores, tmp_path)

    (tmp_path / ".storage" / "matic_robot.plans").write_text("{}")
    (tmp_path / ".storage" / "matic_robot.photos.entry").write_text("{}")
    with pytest.raises(
        DrillFailed, match=r"changed matic_robot\.photos\.entry, matic_robot\.plans"
    ):
        require_unchanged_stores(stores, tmp_path)


def test_release_below_the_floor_gets_the_refusal_drill(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    assert PLAN_STORE_FLOOR == STORAGE_MINOR_VERSION
    phases: list[tuple[str, str]] = []

    def run(
        checkout: Path,
        phase: str,
        config: Path,
        *,
        skip_area_plan: bool = False,
        skip_smart_stop_area_plan: bool = False,
    ) -> None:
        phases.append((checkout.name, phase))
        if phase == "seed":
            _seed_stores(config, PLAN_STORE_FLOOR - 1)

    state = {**_state(2), "minor_version": PLAN_STORE_FLOOR - 1}
    monkeypatch.setattr(upgrade_drill, "prepare_older", lambda tag, worktree: None)
    monkeypatch.setattr(upgrade_drill, "run_phase", run)
    monkeypatch.setattr(upgrade_drill, "plan_state", lambda config: state)

    assert upgrade_drill.drill("v0.5.0", tmp_path) == {"seed": state, "restore": state}
    assert phases == [
        ("older", "seed"),
        (upgrade_drill.ROOT.name, "refused"),
        ("older", "restore"),
    ]


def test_harness_imports_only_what_the_drill_copies() -> None:
    """The older release's tree gets the harness alone, so it must stand alone.

    A function may still import one of that tree's own test modules.
    """
    root = Path(upgrade_drill.ROOT)
    copied = tuple(path.replace("/", ".") for path in upgrade_drill.HARNESS)
    outside = [
        f"{module.relative_to(root)}: {node.module}"
        for harness in upgrade_drill.HARNESS
        for module in sorted((root / harness).glob("*.py"))
        if not module.name.startswith("test_")
        for node in ast.parse(module.read_text()).body
        if isinstance(node, ast.ImportFrom)
        and not node.level
        and node.module is not None
        and node.module.split(".")[0] == "tests"
        and not node.module.startswith(copied)
    ]
    assert outside == []
