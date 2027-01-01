# Installed check

[Testing](testing.md) · [Upgrade drill](upgrade-drill.md) · [Releasing](../CONTRIBUTING.md#releasing)

`scripts/installed_check.py` installs a release candidate on a real Home Assistant host and writes one
receipt per run. The [simulated robot tests](e2e-harness.md) cover behaviour; this check covers what
was actually installed and loaded.

## What it does

Steps run in order and the first failure stops the run. Every step is recorded as passed, failed or
skipped.

For 0.6 candidates, the check lists entities the integration retired as `retired_legacy`.
It matches the robot's exact registry IDs, including entries you renamed. The registry stays
intact and all enabled current entities must still pass.

A disabled cleaning plan makes its Run button unavailable. The check counts that button
under `disabled_plan_buttons` only when its registry ID and attributes identify the same
robot and plan, and the robot's saved plans contain exactly one match marked disabled.
A missing button, an unreadable plan list or a conflicting state fails the check.

Home Assistant requests and SSH file reads time out after 60 seconds; each assistant-tool request
times out after 30 seconds. A stalled operation or connection failure produces a failed receipt.
Timed-out local MCP and SSH subprocesses are stopped. Receipt filenames are unique, so repeated
runs against the same tag do not overwrite earlier evidence.
Backup progress events may arrive more slowly: they share the backup's ten-minute deadline.
Restart polling also has a ten-minute deadline; physical waits allow up to an hour.

| Step | What it checks |
| --- | --- |
| `backup` | Takes a backup with the host's automatic settings and checks every agent stored it encrypted. Fails if no new backup appears. |
| `install` | Downloads the tag through HACS, restarts Home Assistant and waits until it is running again. |
| `served_assets` | The loaded manifest version matches the tag. The icon and Matic Map URLs are content-addressed, so a 200 with the tag's exact bytes shows the running process loaded these files. |
| `installed_files` | With `--ssh`, hashes every installed file on the host and compares the set with the zip (missing, extra and changed files). |
| `entities` | Exactly one Matic vacuum. Current enabled entities must be available, except verified Run buttons for disabled plans. Exact 0.6 retirements are listed as legacy residue. |
| `actions` | The registered `matic_robot` actions are exactly the ones in `services.yaml` at the tag. |
| `assistant_tools` | With `--aspenos`, calls each home-mcp `matic_get_*` tool through its stdio bridge. |
| `physical` | With `--physical --room NAME`, vacuums one room on Quick, waits for the dock, then makes one sink trip. |

Without `--skip-install`, `backup` and `install` always run. With it, the check reads back whatever is
installed now.

## Running it

Run it from the repository's virtual environment on a machine that can reach the host, with the tag
fetched locally (`git fetch origin tag v0.6.0-beta1`) and the release's zip, the file HACS installs
(`gh release download v0.6.0-beta1 --pattern matic_robot.zip`):

```sh
HA_TOKEN=... .venv/bin/python scripts/installed_check.py v0.6.0-beta1 \
  --zip matic_robot.zip \
  --url http://homeassistant.local:8123 \
  --receipts /path/to/private/receipts \
  --ssh homeassistant \
  --aspenos "node /path/to/home-mcp/src/bridge.mjs"
```

Add `--physical --room Kitchen` for the physical steps.

## Checking an unpublished candidate

Before beta publication, install the reviewed commit only after the owner's approval,
[from the zip its Test run kept](../CONTRIBUTING.md#install-a-branch-build), then check those files
by their full commit ID:

```sh
HA_TOKEN=... .venv/bin/python scripts/installed_check.py \
  --commit FULL_REVIEWED_COMMIT_ID --zip matic_robot.zip --skip-install \
  --url http://homeassistant.local:8123 \
  --receipts /path/to/private/receipts --ssh homeassistant
```

`--commit` requires `--skip-install`; it cannot invoke a HACS download or restart.
The check reads committed files even if the local checkout has changes. Its receipt
records the full commit and a null tag. No tag or GitHub release is created. Without
`--physical`, it sends no cleaning or navigation command.

Either way, the run stops before it contacts the host unless the zip holds exactly the commit's
integration files plus the built Matic Map.

## Boundaries

- Installing a candidate and sending robot commands both need the owner's go for that candidate. Only one
  session drives the robot at a time.
- The physical step checks the robot is docked, then waits for the owner to type the room name. Any other
  answer stops the run before anything is sent. The sink trip waits for the owner to refill the robot and
  press Enter once it is docked again.
- The script never restores a backup. The [upgrade drill](upgrade-drill.md) covers rollback on the simulator.
- Receipts include enabled and checked entity counts, retired legacy entity keys, and backup IDs; the
  token is never written. Keep receipts out of this repository. Each receipt names its tag when
  present, commit and Home Assistant version.
