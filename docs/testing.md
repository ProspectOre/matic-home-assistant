# Testing

[Contributing](../CONTRIBUTING.md) · [Simulated robot](e2e-harness.md) ·
[Plan run contract](e2e-contract.md)

CI uses synthetic fixtures. A passing build can confirm behavior against
a simulated robot. Check installation, real robot behavior and device
usability separately.

## What runs on every pull request

| Test | Scope |
| --- | --- |
| Python | Integration behavior, plans (`tests/plans`) and real storage (`tests/store_files`). Cover every new line and branch in the integration. |
| Documentation | `tests/test_docs.py` and `tests/test_release_metadata.py` check links, labels, documented actions, entities and [copy style](copy-style.md). |
| [Simulated robot](e2e-harness.md) | `tests/e2e` runs Home Assistant, setup and the real client against the simulator. `test_snapshots.py` covers entity data and redacted diagnostics. |
| Frontend | `npm run test:build` exercises build tools and browser-independent modules. `npm run test:browser` runs Chromium, Firefox and WebKit. Use `npm run test:browser:household` for multiple robots. |
| Pairing | `npx playwright test --config playwright.pairing.config.mjs` covers first setup through room selection on a phone-sized screen. |
| Live browser | `npx playwright test --config playwright.live.config.mjs` opens the panel and dashboard card in Home Assistant with a simulated robot. |
| Public tree | `scripts/check_public_tree.py` flags private file types, addresses and identifiers. |

`tests/e2e/test_browser_wire.py` checks that the browser’s shared messages in
`tests/browser/fixtures/backend_wire.json` match the integration. For an
intended fixture or snapshot change, rerun the affected test with
`--snapshot-update` and inspect the diff.

## What runs by hand

| Check | What it adds |
| --- | --- |
| [Installed check](installed-check.md) | Which files a real Home Assistant host installed and loaded, and optionally one real room clean. Needs the owner's go. |
| [Upgrade drill](upgrade-drill.md) | Upgrading from an older release and rolling back, on the simulated robot with real store files. |
| [Map capacity lab](performance-map-lab.md) | Size and memory limits of Matic Map on synthetic homes. |
| Interface stage (below) | Any Matic Map state at any screen size, for looking at a layout or reading its copy. |
| Windows screen reader pilot (below) | Whether NVDA and Edge's forced colors work with Matic Map on Windows. |

A new robot command also needs a successful try on a real robot
([Contributing](../CONTRIBUTING.md#changes-and-pull-requests)), and the
[compatibility table](firmware-compatibility.md#robot-firmware) records what
was tried on each firmware.

## Compare a task with the Matic app

For each changed household task, try the same task in the installed Matic app
on the Samsung tablet and in Matic Map. Start from equivalent screens and robot
states. Record the app version, panel commit, steps, and what tells the user
the action succeeded or failed. Compare the result, taps, readability and
recovery. A faster path must still identify the correct robot and target.

Mark a shared task as passing when Matic Map reaches the same outcome and
matches or improves on the app for the checks above. Record what matched,
what improved, and any regression that still needs a fix.
For an integration-only feature such as per-room Smart Stop, compare the
ordinary Stop path and check the added behavior against its plan settings.
Keep observations private and omit home identifiers. When a screen requires
a cleaning run or a device is unavailable, record what remains unverified.
Matic's published documentation can establish intended behavior; a device
comparison requires observations from both apps.

For Ride Along and live coverage, watch both views during the same clean,
from start through dock, with no manual refresh. Record when a position,
trail, or coverage stops advancing in either view. At that time compare
Home Assistant's robot state, its map and pose samples, and the browser's
last update. A fresh state read during a stalled state subscription shows
the robot is reachable; it does not prove that the pose or map stream is
healthy. Distinguish expected pauses, refills, or docking from a stalled
stream, and include recovery time if a stall occurs.

## Interface stage

The stage shows the shipped Matic Map code on synthetic data, one journey at
one screen size per cell. `scripts/walkthrough_cells.json` lists 18 journeys
and 9 setups, 162 cells, each with what to check.

```sh
npm run build:map-studio-v4
npm run stage:walkthrough -- --list
npm run stage:walkthrough -- R01-C01
```

The last command serves the cell on `http://127.0.0.1:4180` and prints its URL
and what to try. `--print` prints the URL without opening a browser, `--port`
picks another port and `--lan` also serves the cell on the local network, for a
real phone or tablet, until you stop the script. A banner on the page has one
button per step of the journey. A misspelled step or setting shows an error and
is never staged as another state.

The [README](../README.md) shows three synthetic views side by side. At 402 × 874 in WebKit, open
`/map-studio-v4-stage-frame#steps=rooms-ready&theme=light&motion=reduce`,
then use `plan-saved-intelligent` in dark mode and `cleaning-progress` in
light mode. Wait for `html[data-stage-ready]` before capturing each view.
Never use a household map.

`npm run audit:ux` captures every staged state at each supported width, runs
axe on it and writes a summary under the git-ignored `tests/browser/.generated/`.
It reports and never gates. The scripts in
[`tests/browser/ux-audit-tools`](../tests/browser/ux-audit-tools/README.md)
measure one thing each: layout, touch targets, keyboard order, contrast,
forced colors and zoom.

## Windows screen reader pilot

**Windows assistive qualification (manual)** is an optional workflow started
from the Actions tab. On a hosted Windows runner it builds Matic Map, turns on
High Contrast, opens the build in Edge and checks that Edge reports forced
colors and that NVDA 2026.2 queues the expected phrases after real Tab and
Insert+Tab key presses. `scripts/qualify_windows_accessibility.ps1` is the
whole procedure.

The [beta 6 check](https://github.com/ProspectOre/matic-home-assistant/actions/runs/53090519240)
confirmed forced colors and queued NVDA speech. It can’t tell whether
a person heard the right words or could complete the task independently.
