# AGENTS

Facts an agent needs to change this repository. Everything it refers to is in
this repository. [CONTRIBUTING.md](CONTRIBUTING.md) covers setup, pull requests
and review.

## Commands

- `uv run scripts/check.py` runs the formatter, linter, type checker, layer and
  size rules, privacy scan, and the tests whose imports lead to a changed
  file. Run it before every push. CI runs it with `--all`: every test, and on
  a pull request a test must run every line and take every branch the change
  adds to `custom_components/matic_robot`. The rest has no minimum.
- `bash scripts/check.sh` adds the delivery contract and agent-text checks to
  `scripts/check.py --all` and prints only failures. The cloud Stop hook runs
  its `--fast` mode.
- `uv run ruff format .` fixes formatting.
- After changing dependencies in `pyproject.toml`, run `uv lock` and commit
  `uv.lock`. CI installs with `--locked` and fails on a stale lockfile.
- Matic Map's build output is not committed. The tests read it, so
  `scripts/check.py` builds it first, which needs Node.js 24. Frontend changes
  have their own commands; see [CONTRIBUTING.md](CONTRIBUTING.md#frontend).
- Python 3.14 syntax is intended, including `except A, B:` without parentheses.
- Home Assistant 2026.10 is the oldest supported version (`hacs.json`).
  `pyproject.toml` pins the version the tests run on.

## Working

- Run the tests for what you changed, once. Run the full suite once at the end.
- Do what I asked. If you notice other work worth doing, list it at the end and leave it alone.
- A maintainer's agent may merge a routine pull request once `ci` and `review`
  pass on its head. Ask the owner first if it touches workflows, release or
  signing code, `scripts/check.sh`, `scripts/check.py`,
  `scripts/check_public_tree.py`, `.github/scripts/`, acceptance tests or `.claude/`.
- `.claude/settings.json` denies admin and automatic merges, force pushes,
  discarding work and reading captures. It is a guard rail, not a boundary. Do
  not edit it, `.claude/hooks/` or `scripts/check.sh` to make a check pass.

## Layers

`scripts/check.py` fails on an import that crosses one of these lines:

- `custom_components/matic_robot/client/` is the robot protocol client. It
  imports nothing from Home Assistant or from the rest of the integration.
  The rest of the integration imports only the names `client/__init__.py`
  exports, never a module below it. Its tests in `tests/client` also run
  with Home Assistant blocked.
- The plan core holds plan values and accounting rules; `PLAN_CORE` in
  `scripts/check.py` lists its modules. It imports the client and itself,
  never Home Assistant. Its tests in `tests/plan_core` also run with Home
  Assistant blocked.
- Entity platforms, the modules with `async_setup_entry` such as `sensor.py`
  and `vacuum.py`, do not import each other. Shared code goes in a module both
  import.

A name with a leading underscore is private to the integration module that
defines it: no other module in the integration imports it or reads it as
`module._name`. Make a name another module needs public where it is defined.

It also holds every code file to 1,000 lines. `scripts/oversize_files.txt`
records each older, larger file at the size it may not exceed, so put new code
and new tests in a new file.

Every function in the integration is held to 150 lines, from `def` to its last
line. `scripts/long_functions.txt` records each longer one, by file and
qualified name, at its exact length: put additions in a new function, and
when you shorten one, lower its number or delete its line.

A function, class or module constant in the integration that only tests refer
to fails the check: delete it with the tests of it. Names are matched without
their module, and a string holding exactly the name counts as a use. Methods
of a class that inherits from outside the integration, classes registered with
a keyword such as `domain=`, and the names Home Assistant reads from a module
(`HOOKS` in `scripts/check.py`) are reached without a reference. `TEST_ONLY`
there lists any other exception with its reason.
[Architecture](docs/architecture.md) maps the modules.

## Privacy

- Use synthetic fixtures. Keep credentials, serial numbers, MAC and IP
  addresses, room names, maps, photos, captures, backups and Home Assistant
  storage out of files, commits, issues and pull requests. The privacy scan
  rejects the common ones.
- Robot traffic stays on the local network. Keep TLS validation, certificate
  pinning and diagnostic redaction intact.

## OEM baseline for every feature

Before design or implementation, establish the OEM baseline for every feature
and behavior change using the installed Matic app on the Samsung tablet or
another authorized device. Follow the [OEM research workflow](https://github.com/ProspectOre/wiki/blob/main/workflows/oem-protocol-research.md).
Reverse-engineer the relevant OEM behavior using permitted static analysis
and read-only observations. Trace input, decoding, state, UI, and relevant
failure and recovery behavior. Screenshots alone are not protocol evidence.
Do not bypass protections, extract credentials, or redistribute vendor code.

In the PR, record the OEM app build, evidence reference, observed behavior,
intentional differences and remaining verification. If there is no OEM
equivalent, record what was checked and why the feature is integration-only.
If evidence is unavailable, mark it unverified; never guess or claim parity.
Research and synthetic tests do not authorize device changes, robot motion,
or publication and do not replace physical acceptance.

## Robot behavior

- Never guess a command, enum or payload. A new command needs a payload
  fixture recorded from a robot and one check on a robot. If you cannot run
  that check, say so in the pull request.
- Code that reads robot state or sends a command follows
  [working alongside the Matic app](docs/coexistence.md).
- Pairing changes keep the scoped BlueZ agent and cover success, malformed,
  rejected and expired codes, cancellation and a missing adapter.
- Entities become unavailable when the robot is unreachable, and unloading the
  entry releases everything it started. Use Home Assistant's asynchronous APIs.

## Running without a robot

- `tests/e2e` runs Home Assistant and the real client against the simulated
  robot in `tests/e2e/hermes_sim.py`, as part of pytest.
- `uv run tests/live/server.py` serves Home Assistant with that robot paired.
  [CONTRIBUTING.md](CONTRIBUTING.md#run-without-a-robot) has the steps.
- A simulator pass shows that the integration agrees with the simulator. It is
  not evidence about a real robot; do not present it as such.

## CI

- Test runs on GitHub-hosted runners for every pull request and every push
  to `main` or a release branch. A test rejects any other runner. Its `ci`
  check, required along with `review`, needs the build, the tests, the live lane
  on the locked and the newest Home Assistant, every browser shard, the
  upgrades from 0.5, the agent-text check and the HACS and hassfest validators.
  The agent-text checker is vendored; change it only at its shared source.
- Nightly runs `check.py --all` and the live lane on the oldest supported,
  newest stable, beta and development Home Assistant. GitHub starts it from the
  default branch only.
- Test's `build` job builds Matic Map once; the tests, the live lane, the
  browser shards and the upgrades download it, and `check.py --built` tests it without
  rebuilding.
- Test runs the Python tests in parts, one per `pytest` job, with
  `check.py --shard 2/3`. Its `test` job then runs `check.py --sharded`: every
  other check, and the coverage of all parts together.
- Test keeps `matic_robot.zip`, the file HACS installs, for every
  head it runs on. Release publishes the zip Test kept for its commit, never a
  rebuild, and deletes superseded candidates. Only a maintainer with the owner's approval
  runs it; see [CONTRIBUTING.md](CONTRIBUTING.md#releasing).
- `.github/delivery-contract.json` must list every workflow file.
  `.github/scripts/delivery-contract.py` checks that first in Test.

## Writing

Write comments, commits, pull request text and docs plainly and specifically:
no filler, hype or restated summaries. Name branches by purpose. Never add AI
or tool attribution or co-author trailers.
