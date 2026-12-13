# Build plan

[Redesign](README.md) · [Audit](audit.md) · [Visual system](visual-system.md)

Each slice has a reviewed PR and tests. Stack dependent slices on their
prerequisites and bring the reviewed changes into `release/0.6` in the order
below. The [redesign](README.md#reading-the-evidence) defines the evidence tags.

## Slices

| # | Slice | Needs | Tag |
| --- | --- | --- | --- |
| 1 | **Foundations**: type, grouping and motion tokens; one row, chip, switch row, select row, segmented control, modal and toast; delete the duplicates. | — | panel |
| 2 | **Shell**: three spaces, Now bar (with Pause and Resume), tab bar, one Back rule, deep links, saved maps as an Activity detail. Plans, Activity and robot settings load as lazy chunks; `state.ts` and `effects.ts` split per space. | 1 | panel |
| 3 | **Home**: Clean bar (Clean everything, Choose rooms, Repeat), shortcut tiles, next Matic app schedule, last clean row, room card actions, the "Choosing rooms" chip and composer. | 2 | panel |
| 4 | **Map controls**: View menu, Layers sheet with inline legends, on-map Follow, compass, one legend area, consistent keys. | 2 | panel |
| 5 | **Plans**: list with Run, plan next-run view, grouped edit form with Rules summaries, custom areas list, draw flow with Review. | 2, 9 (robot cleaning defaults) | panel |
| 6 | **Activity**: day-grouped timeline and filters, run detail with trail scrubber, Clean again and photos from the clean, saved maps with Keep, Delete and Restore, photo grid with captions; robot settings with Maps and storage and Map details. | 2 | panel |
| 7 | **Live queue**: the robot's own queue in the panel, room menus, Add a room. Plan runs first from the executor's remaining rooms. A current custom area is read-only and named in the queue; Smart Stop labels and status follow the stored run policy and robot readback. | 3 | backend |
| 8 | **One model for a clean**: plan options for one-time cleans; Clean once for an unsaved area outline. | 3, 5 | backend |
| 9 | **Home Assistant screens**: `configuration_url`, Repair deep links, vocabulary, trigger names, setup and options tidy; new-install entity defaults. | 2 (deep links) | backend |
| 10 | **Map diagnostics** can capture a map and check room changes outside the everyday Activity flow. | 6 | backend |

After the shell, Home, map controls, Activity and Home Assistant screens can
proceed together. Plans uses the robot defaults from slice 9. The live queue
builds on Home, one-time cleans use Home and Plans, and map recovery uses
Activity.

## Core jobs on a 390 px phone

| Job | Starting point before the redesign | Target from Home |
| --- | --- | --- |
| Clean one room | 3 | 2 (tap room → Clean) |
| Clean everything | rooms + 2 | 1 |
| Repeat the last clean | not possible | 1 |
| Run a plan | 1 on Home, else 3 | 1 on Home, else 2 (Plans → Run) |
| Stop | 1 | 1 |
| See how the last clean ended | 2 | 0 on Home's last-clean row, 1 for its detail |
| Skip a room while cleaning | 3 | 2 (row menu → Skip) |
| Find a photo of the kitchen | 3 + scrolling | 2 (tap Kitchen → Photos) |
| Change a plan's rooms | 5+ | 3 (Plans → plan → Edit, tap rooms, Save) |
| Recover a deleted map | Administrators only | 5 (Activity → Maps → Map history → Recently deleted → Restore) |

Treat the counts as design targets. Record taps, scrolling and the visible
result in each journey. For plan edits, count selecting the rooms and saving
the change as well as reaching the editor.

Slice 3 uses the managed room sequence for Clean everything. Repeat uses the
latest ended clean with a robot record. The schedule row shows its name.
Room Photos and Activity actions arrive with the room filters in slice 6.

Slice 7's staged mixed-plan check covers an active custom area with Smart Stop
on and off. The queue names the area without room-edit controls, shows no
percentage, labels Stop from the run's stored policy, and reports finishing
or docking only as the robot's run and activity read back those states.

## Bytes

The baseline at `abd42dee` used 98,122 of 98,304 gzip bytes (`node
scripts/startup_graph.mjs`). Minified, before CSS compaction, the
largest startup modules are `shell.ts` 12%, `map-canvas.ts` 7.7%,
`effects.ts` 7.1%, `state.ts` 6.7%, `shell-styles.ts` 5.4% and
`renderer-controller.ts` 4.4%.

| Slice | Leaves the startup graph | Joins it |
| --- | --- | --- |
| 1 | Duplicate components and their CSS in `shell-styles.ts`, `workflow-styles.ts`, `controls.ts` | New tokens |
| 2 | Plans, Activity, robot settings views and their reducer and effect branches; the Maps shelf; global saved-map mode | Tab bar, Now bar layout |
| 3 | Home's three task cards | Clean bar, last clean row |
| 4 | Rail toggles, overflow Layers menu, second appearance switch | View and Layers buttons (sheets are lazy) |

Rule: startup holds only what first paint needs, and per-space code loads as
lazy chunks. Each PR records the startup graph (`startup_graph.mjs`) before and
after. The `STARTUP_BUDGET_BYTES` test is the guard; a change to it states its
reason in the PR.

## Qualification

- For each shared task, follow the [Matic app comparison](../testing.md#compare-a-task-with-the-matic-app) and record the outcome for that slice.
- Exercise photos, saved maps, comparison, Wi-Fi and the live queue in the
  interface stage. Check keyboard focus, screen-reader labels, forced colors,
  RTL, 200% and 400% zoom, reduced motion and the startup budget.
- Run the full source checks, browser matrix and live Home Assistant journeys
  together on the integrated commit. Use the same commit to rehearse the
  supported [upgrade and rollback](../upgrade-drill.md).
- Record the supervised robot and [installed check](../installed-check.md),
  the isolated backup restore, and device screen-reader results (PRO-144)
  against the candidate. The owner decides when to release under PRO-88.

## Not in this proposal

Editing the robot's own rooms, zones and schedules (PRO-86, PRO-111),
follow-me (PRO-123), a dashboard card (PRO-89) and streamed robot position
(PRO-164) keep their own items. The redesign leaves room for each: room card
actions, the Now bar overflow and Activity.
