"""Keep CI running on every merge and on every supported Home Assistant."""

from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
import yaml

from scripts import check

ROOT = Path(__file__).parents[1]
GITHUB = ROOT / ".github"
CONTRACT = json.loads((GITHUB / "delivery-contract.json").read_text(encoding="utf-8"))


def _workflow(name: str) -> dict[Any, Any]:
    """Return a parsed workflow. YAML reads its `on` key as True."""
    workflow: dict[Any, Any] = yaml.safe_load(
        (GITHUB / "workflows" / name).read_text(encoding="utf-8")
    )
    return workflow


@pytest.mark.parametrize(
    "name", [name for name, kind in CONTRACT["workflows"].items() if kind == "ci"]
)
def test_ci_runs_for_every_merge_into_main_and_release_branches(name: str) -> None:
    """A shared push group would drop the queued run of an earlier merge."""
    workflow = _workflow(name)
    assert workflow[True]["push"]["branches"] == ["main", "release/**"]
    assert (
        "github.event_name == 'push' && github.sha || github.ref"
        in workflow["concurrency"]["group"]
    )


def test_browser_shards_keep_the_traces_of_retried_tests() -> None:
    """Trace a retry, upload it per shard and print each browser's output."""
    browser = _workflow("test.yml")["jobs"]["browser"]
    steps = browser["steps"]
    shard = "--shard=${{ matrix.shard }}/${{ strategy.job-total }}"
    commands = [step.get("run") for step in steps]
    run = commands.index(f"npm run test:browser -- {shard}")
    upload = steps[run + 1]

    assert browser["strategy"]["matrix"] == {"shard": [1, 2, 3, 4, 5, 6, 7, 8]}
    assert upload["if"] == "failure()"
    assert upload["uses"].startswith("actions/upload-artifact@")
    assert upload["with"] == {
        "name": "browser-traces-${{ matrix.shard }}",
        "path": "test-results/",
    }
    config = (ROOT / "playwright.config.mjs").read_text(encoding="utf-8")
    assert 'trace: "on-first-retry"' in config
    # The trace is the retry's; a crashed first attempt leaves only this.
    assert steps[run]["env"]["DEBUG"] == "pw:browser"
    assert steps[run]["env"]["WEBKIT_DISABLE_DMABUF_RENDERER"] == "1"


def test_the_household_browser_tests_run_alone_and_in_every_sharded_run() -> None:
    """`@household` is a name to run them by, never a filter on the CI shards."""
    scripts = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["scripts"]
    assert scripts["test:browser"] == "playwright test"
    assert scripts["test:browser:household"] == "playwright test --grep @household"
    config = (ROOT / "playwright.config.mjs").read_text(encoding="utf-8")
    filters = [line for line in config.splitlines() if "grep" in line.lower()]
    assert filters
    assert not [line for line in filters if "household" in line]
    tagged = [
        path.name
        for path in (ROOT / "tests" / "browser").glob("*.spec.mjs")
        if "@household" in path.read_text(encoding="utf-8")
    ]
    assert "map_studio_v4_multi_robot_scale.spec.mjs" in tagged
    assert "map_studio_v4_entry_selection.spec.mjs" in tagged


# Asks a copy of the server in another checkout, then this checkout's own
# server, for this checkout's health path. The test job installs no npm
# packages, so the probe reads the server module, not the Playwright config.
_REUSE_PROBE = """
const [own, foreign] = await Promise.all(
  process.argv.slice(1).map((path) => import(path)),
);
const statuses = [];
for (const module of [foreign, own]) {
  const server = module.createGalleryServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address();
  statuses.push((await fetch(`http://127.0.0.1:${port}${own.GALLERY_HEALTH}`)).status);
  server.close();
}
console.log(JSON.stringify(statuses));
"""


def test_a_local_browser_run_reuses_only_its_own_checkouts_server(
    tmp_path: Path,
) -> None:
    """Another checkout's server fails this checkout's health check."""
    node = shutil.which("node")
    assert node is not None, "node runs the gallery server"
    server = ROOT / "tests" / "browser" / "gallery_server.mjs"
    foreign = tmp_path / "tests" / "browser" / server.name
    foreign.parent.mkdir(parents=True)
    shutil.copy(server, foreign)
    result = subprocess.run(
        [node, "--input-type=module", "-e", _REUSE_PROBE, str(server), str(foreign)],
        capture_output=True,
        check=True,
        cwd=ROOT,
        text=True,
        timeout=60,
    )
    # Playwright reuses a server whose health URL answers 200 to 403.
    assert json.loads(result.stdout) == [404, 200]
    config = (ROOT / "playwright.config.mjs").read_text(encoding="utf-8")
    assert "url: `${GALLERY_ORIGIN}${GALLERY_HEALTH}`," in config
    assert "baseURL: GALLERY_ORIGIN," in config
    assert "reuseExistingServer: !process.env.CI," in config


def test_live_browser_accepts_an_isolated_server_and_control_port() -> None:
    """Parallel Home Assistant compatibility runs need independent ports."""
    config = (ROOT / "playwright.live.config.mjs").read_text(encoding="utf-8")
    live_robot = (ROOT / "tests" / "live" / "live_robot.mjs").read_text(
        encoding="utf-8"
    )
    assert "process.env.MATIC_LIVE_PORT ?? 8123" in config
    assert "process.env.MATIC_LIVE_CONTROL_PORT ?? port + 1" in config
    assert "port === controlPort" in config
    assert "--port ${port} --control-port ${controlPort}" in config
    assert "baseURL: origin," in config
    assert "liveSimulatorControlURL: `http://127.0.0.1:${controlPort}`" in config
    assert "testInfo.project.metadata.liveSimulatorControlURL" in live_robot
    assert "new URL(baseURL).port) + 1" not in live_robot


@pytest.mark.parametrize(
    ("workflow", "job", "condition"),
    [
        ("test.yml", "live", "${{ !fromJSON(env.RECHECK) }}"),
        ("nightly.yml", "nightly", "matrix.suite == 'live'"),
    ],
)
def test_live_lanes_cover_fresh_and_paired_homes(
    workflow: str, job: str, condition: str
) -> None:
    """The pre-paired suite cannot catch a broken setup or device link."""
    steps = _workflow(workflow)["jobs"][job]["steps"]
    commands = [
        line.strip()
        for step in steps
        if step.get("if") == condition and not step.get("continue-on-error")
        for line in step.get("run", "").splitlines()
    ]
    install = commands.index("npx playwright install --with-deps chromium")
    for suite in ("pairing", "live"):
        run = f"npx playwright test --config playwright.{suite}.config.mjs"
        assert commands.count(run) == 1
        assert commands.index(run) > install


def test_pairing_refuses_an_occupied_home_assistant_port(
    monkeypatch, socket_enabled: None, capsys: pytest.CaptureFixture[str]
) -> None:
    """Never start setup against a different server on the requested port."""
    from tests.live import server

    with socket.socket() as occupied:
        occupied.bind(("127.0.0.1", 0))
        occupied.listen()
        port = occupied.getsockname()[1]
        monkeypatch.setattr(
            sys, "argv", ["server.py", "--unpaired", "--port", str(port)]
        )
        monkeypatch.setattr(
            server, "run", lambda *_a, **_kw: pytest.fail("started Core")
        )
        with pytest.raises(SystemExit) as exc:
            server.main()
        assert exc.value.code == 2
        assert (
            f"Cannot start the test server on port {port}:" in capsys.readouterr().err
        )


def test_live_server_imports_without_pytest() -> None:
    """The live lane starts without pytest or its Home Assistant plugin."""
    script = "\n".join(
        (
            "import importlib",
            "import sys",
            "sys.modules['pytest'] = None",
            "sys.modules['pytest_homeassistant'] = None",
            "importlib.import_module('tests.live.server')",
            "importlib.import_module('tests.e2e.sim_pairing')",
        )
    )
    subprocess.run(
        [sys.executable, "-c", script],
        check=True,
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=30,
    )


def test_nightly_installs_a_version_for_every_lane_and_runs_every_suite() -> None:
    """Use Home Assistant's test package only for the pytest suite."""
    job = _workflow("nightly.yml")["jobs"]["nightly"]
    matrix = job["strategy"]["matrix"]
    installs = [step for step in job["steps"] if "HA" in step.get("env", {})]
    pytest_install = next(
        step["run"] for step in installs if step["if"] == "matrix.suite == 'pytest'"
    )
    live_install = next(
        step["run"] for step in installs if step["if"] == "matrix.suite == 'live'"
    )
    conditions = [step.get("if") for step in job["steps"]]

    assert matrix == {
        "ha": ["minimum", "current", "beta", "dev"],
        "suite": ["pytest", "live"],
    }
    assert job["timeout-minutes"] == 30
    assert job["continue-on-error"] == "${{ matrix.ha == 'dev' }}"
    assert job["strategy"]["fail-fast"] is False
    assert "$(jq -r .homeassistant hacs.json)" in pytest_install
    assert "pytest-homeassistant-custom-component" in pytest_install
    assert "homeassistant" in live_install
    assert "pytest-homeassistant" not in live_install
    assert "python -m pip install -e ." in live_install
    assert "current) python -m pip install --upgrade homeassistant" in live_install
    assert (
        "beta) python -m pip install --upgrade 'homeassistant>=0.0.0b0'" in live_install
    )
    assert "install --upgrade --pre" not in live_install
    for lane in matrix["ha"]:
        commands = pytest_install.split(f"\n  {lane})")[1].split(";;")[0]
        assert "uv pip install " in commands
    assert "\n  minimum) python -m pip install " in live_install
    # --upgrade takes the dependencies past what Home Assistant ships.
    assert "/package_constraints.txt" in pytest_install
    assert (
        'uv pip install --upgrade --constraint "$constraints" "$tested" "$helper"'
        " hassil home-assistant-intents" in pytest_install
    )
    for suite in matrix["suite"]:
        assert f"matrix.suite == '{suite}'" in conditions
    # A shallow scheduled checkout changes no file, so without --all check.py
    # would select no test and pass.
    assert {
        "if": "matrix.suite == 'pytest'",
        "run": "python scripts/check.py --all --built",
    } in job["steps"]
    # ruff and mypy return to the lockfile after every lane's install, so a
    # tool release cannot turn the lanes red.
    runs = [step.get("run", "") for step in job["steps"]]
    pin = next(i for i, run in enumerate(runs) if 'tomllib.load(open("uv.lock"' in run)
    assert '("ruff", "mypy")' in runs[pin]
    check = runs.index("python scripts/check.py --all --built")
    assert runs.index(pytest_install) < pin < check


def _commands(job: dict[str, Any]) -> list[str]:
    """Return each step's command, or the action it uses without its ref."""
    return [step.get("run") or step["uses"].split("@")[0] for step in job["steps"]]


@pytest.mark.parametrize(
    ("workflow", "job", "reader"),
    [
        ("nightly.yml", "nightly", "scripts/check.py"),
        ("nightly.yml", "nightly", "npx playwright test"),
        (
            "windows-assistive-qualification.yml",
            "windows-assistive-qualification",
            "./scripts/qualify_windows_accessibility.ps1",
        ),
    ],
)
def test_matic_map_is_built_before_a_job_reads_it(
    workflow: str, job: str, reader: str
) -> None:
    """The bundle is not committed. Test shares one build; see below."""
    commands = [
        step.get("run", "") for step in _workflow(workflow)["jobs"][job]["steps"]
    ]
    built = next(i for i, run in enumerate(commands) if "npm run build:" in run)

    assert "npm run build:map-studio-v4" in commands[built].splitlines()
    assert built < min(i for i, run in enumerate(commands) if reader in run)


def test_one_job_builds_matic_map_and_shares_it() -> None:
    """No other job in Test builds Matic Map or reruns the build tests."""
    jobs = _workflow("test.yml")["jobs"]
    build = jobs["build"]
    upload = build["steps"][-1]

    assert next(iter(jobs)) == "build"
    assert _commands(build)[1:] == [
        "python3 .github/scripts/delivery-contract.py .",
        "python3 -B -m unittest discover -s .github/scripts"
        " -p test_delivery_contract.py",
        "actions/setup-node",
        "npm ci",
        "npm run test:build",
        "npm run build:map-studio-v4",
        "actions/upload-artifact",
    ]
    assert upload["with"]["name"] == "matic-map"
    assert upload["with"]["path"].split() == [
        "custom_components/matic_robot/matic_icons.js",
        "custom_components/matic_robot/map_studio_v4/",
        "tests/browser/.generated/",
    ]
    # The review build sits under a dot directory, which is skipped otherwise.
    assert upload["with"]["include-hidden-files"] is True
    assert upload["with"]["if-no-files-found"] == "error"
    assert upload["with"]["overwrite"] is True
    for name, job in jobs.items():
        assert name == "build" or not any(
            "npm run build:" in run or "test:build" in run for run in _commands(job)
        )


@pytest.mark.parametrize(
    ("job", "reader"),
    [
        ("pytest", "python scripts/check.py --shard "),
        ("live", "npx playwright test --config playwright.live.config.mjs"),
        ("browser", "npm run test:browser -- --shard="),
        ("upgrade", "python scripts/upgrade_drill.py"),
    ],
)
def test_every_lane_downloads_the_build_before_reading_it(
    job: str, reader: str
) -> None:
    lane = _workflow("test.yml")["jobs"][job]
    commands = _commands(lane)
    download = commands.index("actions/download-artifact")

    assert lane["needs"] == "build"
    assert lane["steps"][download]["with"] == {"name": "matic-map"}
    if job == "live":
        # An edit run skips the build, so the replaying lanes must skip this.
        assert lane["steps"][download]["if"] == "${{ !fromJSON(env.RECHECK) }}"
    assert download < next(i for i, run in enumerate(commands) if reader in run)


def test_the_upgrade_job_drills_every_supported_release_and_the_refusal() -> None:
    """The tags decide the list, and an empty one must fail instead of passing."""
    upgrade = _workflow("test.yml")["jobs"]["upgrade"]
    drill = upgrade["steps"][-1]["run"].splitlines()

    assert drill[:3] == [
        "git fetch --depth 1 origin 'refs/tags/v0.5.*:refs/tags/v0.5.*'",
        "git rev-parse --verify --quiet v0.5.4",
        "for tag in $(git tag --list 'v0.5.[04-9]' 'v0.5.[1-9][0-9]'); do",
    ]


def test_the_live_lane_also_runs_on_the_newest_home_assistant() -> None:
    """The lockfile trails Home Assistant, so only this lane loads the newest."""
    live = _workflow("test.yml")["jobs"]["live"]
    install = next(step for step in live["steps"] if "NEWEST" in step.get("env", {}))
    replay = next(
        step for step in live["steps"] if "last-code-run.sh" in step.get("run", "")
    )

    assert live["strategy"] == {
        "fail-fast": False,
        "matrix": {"ha": ["locked", "newest"]},
    }
    assert install["env"]["NEWEST"] == "${{ matrix.ha == 'newest' && 'true' || '' }}"
    # The dev group holds the helper, which would pin Home Assistant back.
    assert "uv sync --locked ${NEWEST:+--no-dev}" in install["run"]
    assert (
        'if [ -n "$NEWEST" ]; then uv pip install --upgrade homeassistant; fi'
        in install["run"]
    )
    # An edit run looks its lane up by check name, which holds the matrix value.
    assert replay["run"] == (
        '.github/scripts/last-code-run.sh "live (${{ matrix.ha }})"'
    )


def test_a_failed_build_skips_every_lane_and_an_edit_run_still_replays() -> None:
    """Lanes that replay in an edit run must run while the build is skipped."""
    jobs = _workflow("test.yml")["jobs"]
    edit_run = "${{ !(github.event.action == 'edited' && !github.event.changes.base) }}"

    assert jobs["build"]["if"] == edit_run
    assert jobs["browser"]["if"] == edit_run
    assert jobs["upgrade"]["if"] == edit_run
    assert jobs["pytest"]["if"] == edit_run
    assert jobs["live"]["if"] == (
        "${{ !cancelled() && needs.build.result != 'failure' }}"
    )
    # The coverage of a failed part is missing, so nothing can be joined.
    assert jobs["test"]["if"] == (
        "${{ !cancelled() && needs.build.result != 'failure' && "
        """!contains(fromJSON('["failure", "cancelled"]'), needs.pytest.result) }}"""
    )


def test_the_python_tests_run_in_parts_and_one_job_joins_their_coverage() -> None:
    """Every part runs, and the changed lines are held against all of them."""
    jobs = _workflow("test.yml")["jobs"]
    shards = jobs["pytest"]["strategy"]["matrix"]["shard"]
    upload = jobs["pytest"]["steps"][-1]["with"]
    download = next(
        step["with"]
        for step in jobs["test"]["steps"]
        if "pattern" in step.get("with", {})
    )

    # The command counts the parts itself, so their numbers must be 1 to N.
    assert shards == list(range(1, len(shards) + 1))
    assert (
        "python scripts/check.py --shard ${{ matrix.shard }}/${{ strategy.job-total }}"
        in _commands(jobs["pytest"])
    )
    assert jobs["test"]["needs"] == ["build", "pytest"]
    assert upload["name"] == "coverage-${{ matrix.shard }}"
    assert upload["path"] == f"{check.PARTS.as_posix()}/"
    # Coverage's data files start with a dot.
    assert upload["include-hidden-files"] is True
    assert upload["if-no-files-found"] == "error"
    assert download == {
        "pattern": "coverage-*",
        "path": check.PARTS.as_posix(),
        "merge-multiple": True,
    }


def test_release_publishes_the_zip_test_built_for_its_commit() -> None:
    """Release rebuilds nothing: it finds, checks, attests and publishes."""
    workflow = _workflow("release.yml")
    (job,) = workflow["jobs"].values()
    steps = {step.get("id"): step for step in job["steps"]}
    download = next(
        step
        for step in job["steps"]
        if step.get("uses", "").startswith("actions/download-artifact@")
    )

    assert list(workflow[True]) == ["workflow_dispatch"]
    assert list(workflow[True]["workflow_dispatch"]["inputs"]) == ["tag"]
    assert workflow["permissions"] == {"contents": "read"}
    assert job["permissions"] == {
        "actions": "read",
        "attestations": "write",
        "contents": "write",
        "id-token": "write",
    }
    assert job["steps"][0]["with"] == {"persist-credentials": False}
    assert _commands(job)[2:] == [
        'python scripts/release.py check "$TAG"',
        "python scripts/release.py built",
        "actions/download-artifact",
        "python scripts/release.py verify",
        "actions/attest",
        'python scripts/release.py publish "$TAG"',
        'python scripts/release.py prune "$TAG"',
    ]
    assert steps["test"]["run"] == "python scripts/release.py built"
    assert download["with"] == {
        "name": "matic_robot.zip",
        "path": "dist",
        "run-id": "${{ steps.test.outputs.run-id }}",
        "github-token": "${{ github.token }}",
        "skip-decompress": True,
    }
    assert "digest-mismatch" not in download["with"]
    assert not any("npm" in run for run in _commands(job))


def test_the_allowed_install_script_is_the_locked_esbuild() -> None:
    """Every job builds with esbuild, and Dependabot moves only its version."""
    package = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    esbuild = package["devDependencies"]["esbuild"]

    assert package["allowScripts"] == {f"esbuild@{esbuild}": True}


def test_dependabot_updates_npm_but_not_the_browser_runtime() -> None:
    """Playwright must match the browser job's image, which Dependabot cannot move."""
    dependabot = yaml.safe_load((GITHUB / "dependabot.yml").read_text(encoding="utf-8"))
    npm = next(
        update
        for update in dependabot["updates"]
        if update["package-ecosystem"] == "npm"
    )

    assert {"dependency-name": "@playwright/test"} in npm["ignore"]


def test_ci_requires_every_lane_and_an_edit_run_reports_its_last_code_run() -> None:
    """The one required check fails when any lane, browser shards included, does."""
    jobs = _workflow("test.yml")["jobs"]
    ci = jobs["ci"]
    gate = next(step for step in ci["steps"] if step.get("name"))
    replay = next(
        step for step in ci["steps"] if "last-code-run.sh" in step.get("run", "")
    )

    assert ci["needs"] == [name for name in jobs if name != "ci"]
    assert ci["if"] == "always()"
    assert {
        "pytest",
        "test",
        "live",
        "browser",
        "upgrade",
        "agent-text",
        "hacs",
        "hassfest",
    } <= set(ci["needs"])
    assert gate["env"]["RESULTS"] == "${{ toJSON(needs) }}"
    # An edit run's replays wait for the whole code run, up to 55 minutes.
    edit_run = "${{ github.event.action == 'edited' && !github.event.changes.base"
    assert ci["timeout-minutes"] == f"{edit_run} && 60 || 5 }}}}"
    for lane in ("test", "live"):
        assert jobs[lane]["timeout-minutes"] == f"{edit_run} && 60 || 20 }}}}"
    # The gate runs on every event. Only the lanes an edit run skips are left
    # out of it, and each browser shard's last code run is replayed instead.
    assert "if" not in gate
    assert gate["env"]["SKIPPED"] == (
        "${{ fromJSON(env.RECHECK) && 'build pytest browser upgrade' || '' }}"
    )
    assert replay["if"] == "${{ fromJSON(env.RECHECK) }}"
    # The build replays first: a newer build failure skips the lanes after
    # it, and their replays pass over skipped runs to an older success.
    assert replay["run"].startswith(".github/scripts/last-code-run.sh build\n")
    for lane in ("pytest", "browser"):
        shards = jobs[lane]["strategy"]["matrix"]["shard"]
        assert (
            f"for shard in {' '.join(map(str, shards))}; do\n"
            f'  .github/scripts/last-code-run.sh "{lane} ($shard)"\n'
        ) in replay["run"]
    assert ".github/scripts/last-code-run.sh upgrade\n" in replay["run"]
    assert "last-code-run.sh ci" not in replay["run"]
    for lane in ("agent-text", "hacs", "hassfest"):
        assert "if" not in jobs[lane]
    assert ci["permissions"] == {
        "actions": "read",
        "checks": "read",
        "contents": "read",
    }
    # An edit run changes no code, so the shards skip and `ci` replays.
    assert jobs["browser"]["if"] == (
        "${{ !(github.event.action == 'edited' && !github.event.changes.base) }}"
    )


@pytest.mark.parametrize(
    ("edit_run", "results", "passes"),
    [
        # A title edit that adds attribution fails, whatever the code run did.
        (
            True,
            {"build": "skipped", "pytest": "skipped", "agent-text": "failure"},
            False,
        ),
        # A title edit that removes it passes on a green code run.
        (
            True,
            {"build": "skipped", "pytest": "skipped", "agent-text": "success"},
            True,
        ),
        (True, {"build": "skipped", "test": "failure", "agent-text": "success"}, False),
        # A code run counts every lane, a skipped one included.
        (False, {"build": "success", "browser": "skipped"}, False),
        (False, {"build": "success", "pytest": "skipped"}, False),
        (False, {"build": "success", "browser": "success"}, True),
    ],
)
def test_ci_gate_reads_fresh_lanes_on_an_edit_run(
    edit_run: bool, results: dict[str, str], passes: bool
) -> None:
    """An edit run is judged on its fresh lanes, not an earlier ci verdict."""
    gate = next(
        step
        for step in _workflow("test.yml")["jobs"]["ci"]["steps"]
        if step.get("name")
    )
    env = {
        "PATH": os.environ["PATH"],
        "RESULTS": json.dumps({lane: {"result": r} for lane, r in results.items()}),
        "SKIPPED": "build pytest browser upgrade" if edit_run else "",
    }
    run = subprocess.run(
        ["bash", "-eo", "pipefail", "-c", gate["run"]], env=env, check=False
    )
    assert (run.returncode == 0) is passes
