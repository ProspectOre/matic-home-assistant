# Redesign Slice 3 (Home) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship build slice 3. Home's root becomes the Clean bar (Clean
everything, Choose rooms, Repeat), shortcut tiles, the next robot schedule
and the last clean row. Choosing rooms gets its map chip and composer, and a
room tapped outside choosing opens a room card with Clean and Go to room.

**Architecture:** Home's root moves out of `shell.ts #entry` into a new
startup module, `home-root.ts`, so first paint at idle Home still loads no
space chunk. The last clean and Repeat read the run records the store already
holds (`state.resources.runs`), which Home now loads once the first frame is
up. The composer stays in the lazy `rooms-view.ts` and the room card in the
lazy `map-inspect.ts`. No backend change: every call uses a service the
integration already has.

**Tech Stack:** TypeScript 7 and Lit 3 in `frontend/map-studio-v4/`, built
with esbuild. Tests: Playwright 1.62 (`tests/browser/*.spec.mjs`),
node:test (`tests/node/*.test.mjs`), pytest (`tests/test_frontend.py`,
`tests/test_frontend_translations.py`, `tests/test_owner_walkthrough.py`).

**Spec:** [cleaning.md](../../docs/redesign/cleaning.md) (The Clean bar,
Choosing rooms, Room card), [structure.md](../../docs/redesign/structure.md)
and [build-plan.md](../../docs/redesign/build-plan.md) slice 3 and "Core
jobs". Prototype: https://claude.ai/artifact/UfYGLZB96UtpknCUz4XKub

## Global Constraints

- **Branch.** `feat/redesign-home` from `origin/release/0.6` at `cb4bb906`
  (slice 2 merged). One PR against `release/0.6`.
- **Startup budget.** At or under 98,304 gzip bytes
  (`scripts/startup_graph.mjs:17`); 97,480 at `cb4bb906`. Every task ends
  with `npm run build:map-studio-v4 && node scripts/startup_graph.mjs` and
  writes `Startup graph: N bytes` in its commit body. Over budget: move CSS
  or code into a lazy chunk first; a budget change needs a stated reason in
  the PR (owner, 2026-11-30: no byte target).
- **Idle Home loads no space chunk** (`map_studio_v4_space_chunks.spec.mjs:25`).
  The Clean bar, schedule row and last clean row are startup code. Run
  records load after the first frame, never before it.
- **Line caps** (`scripts/check.py`, `scripts/oversize_files.txt`): shell.ts
  1728, state.ts 1293, effects.ts 1190. New files stay under 1000 lines.
- **Lazy chunks** at most 30 KiB gzip each (`tests/test_frontend.py:178`).
- **Tokens and primitives.** Keep `tokens.ts` rules 1–3; controls stay
  classes on native elements (`controls.ts`): `ms-btn`, `ms-row`, `ms-chip`,
  `ms-select`, `ms-switch-row`, native `<dialog>` modal.
- **Copy.** [Copy style](../../docs/copy-style.md) and the denylist in
  `tests/test_release_metadata.py`. Buttons 1–3 words; a held reason is one
  sentence of at most 90 characters; new keys use `v4_`, go through `t()`,
  and are added to `strings.json` and `translations/en.json` with fallbacks
  equal to the stored text.
- **Accessibility.** 44 px targets, one focus ring, live regions for
  changed meaning, focus return, forced colours, RTL logical properties,
  reduced motion, 200% and 400% zoom, 320 px wide.
- **No leftovers.** Each task deletes what it replaces in the same commit:
  no aliases, dead keys, allowlists, xfails or skipped tests. Specs that
  selected deleted markup select by role and accessible name instead.
- **Delivery.** Commit as the account owner in plain prose with no AI
  attribution or co-author trailers. Stage by path; `.superpowers/` is
  untracked. The PR is pushed only on the owner's approval; request
  `@codex review` on each pushed head; the owner merges. Never enable
  auto-merge.
- **Verification before the PR:** `npm run build:map-studio-v4`,
  `npm run test:build`, `.venv/bin/pytest tests/test_frontend.py
  tests/test_frontend_translations.py tests/test_owner_walkthrough.py
  tests/test_docs.py tests/test_release_metadata.py`, `scripts/check.py
  --all --base origin/release/0.6`, `npm run test:browser` (all five
  projects), `npm run audit:ux`, and the live spec
  (`MATIC_E2E_PYTHON=$PWD/.venv/bin/python npx playwright test --config
  playwright.live.config.mjs`). Slice 2's live spec broke in CI because it
  wasn't run locally.
- **Out of scope.** The live queue (slice 7), plan options for one-time
  cleans (slice 8), Activity filters (slice 6), map controls (slice 4).
  PRO-144 device and screen-reader acceptance stays separate.

## Rulings in this plan

- **C-1 Clean everything uses the managed room sequence.** The spec says
  `matic_robot.clean` without rooms. That call is untracked
  (`require_daily_room_dispatch(tracked=False)`) and refuses whenever any
  room has a daily limit. Clean everything instead runs the same path as
  "Clean N rooms" (`preview_room_sequence`, then `clean_room_sequence`) with
  every room on the current floor, each with its own setting. It is
  tracked, honours daily limits and room schedules, and appears in the last
  clean row. Same result for the household; one model for a clean, as slice
  8 intends.
- **C-2 Photos and Activity on the room card wait for slice 6.** They open
  Activity filtered to the room, and Activity has no room filter until
  slice 6. The card ships Clean and Go to room; slice 6 adds the other two.
- **C-3 The schedule row names the schedule, not a room count.** The
  calendar's `matic_next_run` has `name`, `start` and free-text
  `description`, no room count. The row reads "Robot schedule · Tue 9:00 ·
  {name}". A count needs a backend field (slice 9).
- **C-4 Repeat names what the robot will repeat.** `redo_last_clean` repeats
  the robot's newest session record that has ended. In the run records that
  is the newest record with `endedAt` and a non-null `thumbnail` (a
  Home Assistant run carries its robot record's id there,
  `run_history.py:359`). Repeat's summary describes that record and no
  other.

## Review Focus

1. **No finished clean, or the newest run has no robot record.** A fresh
   robot, runs still loading, a run in progress, or a Home Assistant run
   whose robot record hasn't arrived. Expected: Repeat is hidden until a
   record satisfies C-4, and its summary never names a run the robot won't
   repeat. Pinned in Task C2.
2. **The robot refuses Repeat** (a daily limit is set, the robot is busy, no
   previous clean). Expected: one notice with the backend's translated
   reason; Home stays as it was. Pinned in Task C2.
3. **A saved map, another floor or a limited map is showing.** Expected:
   Clean everything cleans only the robot's current floor and is held with
   one reason when the map shown isn't it. Pinned in Task C1.
4. **Someone without access, an offline robot or a robot already
   cleaning.** Expected: the Clean bar and the room card's actions are
   hidden for no access and offline, held with one reason while busy; Stop
   stays one tap away. Pinned in Tasks C1 and C5.
5. **Done on the chip with rooms chosen, at 320 px or 400% zoom.**
   Expected: Done does exactly what Back does from Choose rooms; the chip,
   composer header and Clean button fit without horizontal scrolling.
   Pinned in Task C4.

---

### Task C1: Home root module and the Clean bar (Clean everything, Choose rooms)

**Files:**
- Create: `frontend/map-studio-v4/home-root.ts`
- Modify: `shell.ts` (`#entry` 1167–1222 moves out; the "Clean rooms"
  `shelfRow` card and the "More ways to clean" heading are deleted),
  `effects.ts` (`executeAction` case), `room-preview-controller.ts`
  (`clean()`), `workflow-actions.ts` (held reasons), `strings.json`, `translations/en.json`
- Delete if unused afterwards: `shelf-row.ts`
- Test: `tests/browser/map_studio_v4_home_clean_bar.spec.mjs` (new),
  `tests/browser/map_studio_v4_home_rooms.spec.mjs` ("home by state")

**Interfaces:**
- Produces: `renderHomeRoot(host: HomeRootHost): TemplateResult` in
  `home-root.ts`, where `HomeRootHost` carries `state`, `t`, `dates`,
  `dispatch(intent)`, `dispatchAction(id)` and the shortcut and queue
  renderers the shell passes today. Later tasks add rows to it.
- Produces: `PrimaryAction.id` `"clean-everything"` (`id` is a string; `effects.executeAction` switches on it).
- Produces: `RoomPreviewController.clean(rooms?: readonly string[])`; with
  `rooms`, previews and cleans those room ids instead of the selection.

- [ ] **Step 1: Write failing browser tests** in the new spec, on the
  stage's `ready` step at 390×844 and 1280×800:
  - `the Clean bar sits under the Now bar with three ways to start`:
    buttons named "Clean everything", "Choose rooms" (Repeat comes in C2)
    in that order inside `group "Ways to clean"`; no "More ways to clean"
    heading and no "Clean rooms" card.
  - `Clean everything previews then cleans every room on the floor once`:
    one `matic_robot.preview_room_sequence` then one
    `matic_robot.clean_room_sequence` whose `rooms` equals every room id of
    the current floor, `return_to_base: true`, `use_room_schedule: true`.
  - `Choose rooms opens the composer`: workflow `rooms`, heading "Choose
    rooms".
  - `the Clean bar is held while cleaning and hidden without access or
    offline` (Review Focus 4), and `Clean everything is held off the
    robot's floor` (Review Focus 3) with reason "Show the robot's current
    floor to clean everything." (`v4_reason_clean_everything_floor`).
  - `the Clean bar fits at 320 px and 400% zoom`: no horizontal overflow;
    buttons wrap to a second line rather than truncating.
- [ ] **Step 2: Run** `npx playwright test tests/browser/map_studio_v4_home_clean_bar.spec.mjs --project chromium`. Expect FAIL.
- [ ] **Step 3: Implement.** Move `#entry` to `renderHomeRoot` unchanged
  first, then replace the Clean rooms card with
  `div.clean-bar[role=group][aria-label="Ways to clean"]` of `ms-btn`
  buttons. Clean everything dispatches `"clean-everything"`; effects call
  `roomPreview.clean(floorRoomIds)` per ruling C-1. Held reasons come from
  `workflow-actions.ts` like Choose rooms' and are described through
  `#home-reason`.
- [ ] **Step 4: Run** the new spec and `map_studio_v4_home_rooms.spec.mjs`,
  `map_studio_v4_space_chunks.spec.mjs`, `map_studio_v4_now_bar.spec.mjs`
  on chromium and mobile-chrome. Expect PASS.
- [ ] **Step 5: Commit** "Put the Clean bar on Home with Clean everything
  and Choose rooms", body with the startup graph.

### Task C2: Repeat and the last clean row

**Files:**
- Create: `frontend/map-studio-v4/last-clean.ts` (startup, pure functions)
- Modify: `home-root.ts`, `effects.ts` (load runs at idle Home; Repeat
  action), `contracts.ts`, `strings.json`, `translations/en.json`
- Test: `tests/node/last-clean.test.mjs` (new),
  `tests/browser/map_studio_v4_home_clean_bar.spec.mjs`

**Interfaces:**
- Consumes: `RunRecord` (`run-history-data.ts:26`, type import only) from
  `state.resources.runs` when `status === "ready"`.
- Produces in `last-clean.ts`:
  - `repeatableRun(runs: readonly RunRecord[]): RunRecord | null`, per C-4.
  - `lastFinishedRun(runs: readonly RunRecord[]): RunRecord | null`, the
    newest record with `endedAt`.
  - `roomsSummary(run: RunRecord, t: Localize): string`: "Kitchen",
    "Kitchen + 2" (`v4_repeat_rooms_more`), or the plan name when there are
    no rooms.
  - `lastCleanLine(run: RunRecord, t, dates): string`: "7 of 8 rooms ·
    stopped: low battery", reusing the `ending` keys run-history.ts uses
    (move `#outcome`'s mapping here and import it there, so there is one
    copy).
- Produces: `PrimaryAction.id` `"repeat-clean"`.

- [ ] **Step 1: Write node tests** for each function: the newest ended
  record with a thumbnail wins over a newer one without; a running record
  (no `endedAt`) is skipped; `[]` gives null; "Kitchen + 2"; a run with
  only areas; low battery and finished endings.
- [ ] **Step 2: Write browser tests:**
  - `Repeat shows what it repeats and sends redo_last_clean once`: label
    "Repeat", description "Kitchen + 2 · yesterday"; one
    `vacuum.send_command {command: "redo_last_clean"}` for the robot's
    vacuum entity.
  - `Repeat is hidden until a run the robot can repeat has loaded`
    (Review Focus 1): no runs, runs loading, only a running run, newest
    ended run without a thumbnail.
  - `a refused Repeat shows the robot's reason once` (Review Focus 2):
    the service rejects with `daily_room_limit_requires_managed`; one error
    notice with the translated text; Home unchanged.
  - `the last clean row opens its run in Activity`: "Last clean · 7 of 8
    rooms · stopped: low battery"; pressing it sends `open-run` with that
    run's id; Activity shows the run.
  - `idle Home loads runs after the first frame` alongside the existing
    space-chunk test: no space chunk; the runs request starts after first
    frame.
- [ ] **Step 3: Run** both. Expect FAIL.
- [ ] **Step 4: Implement.** Effects call `loadRuns()` when Home's root is
  showing, the robot isn't cleaning and `optionalUiReady` is true; the
  existing `watchRuns` keeps them fresh. Repeat dispatches through
  `RobotMotionController.dispatch("vacuum", "send_command", {command:
  "redo_last_clean"})`, so `canStartMotion` gates it like a start.
- [ ] **Step 5: Run** the node and browser tests plus
  `map_studio_v4_deferred_assets.spec.mjs`. Expect PASS.
- [ ] **Step 6: Commit** "Repeat the last clean and show how it ended on
  Home".

### Task C3: Next robot schedule and shortcut tiles

**Files:**
- Modify: `home-root.ts`, `home-shortcuts.ts`, `strings.json`,
  `translations/en.json`
- Test: `tests/browser/map_studio_v4_home_shortcuts.spec.mjs`,
  `tests/browser/map_studio_v4_home_clean_bar.spec.mjs`, gallery state for
  a `nextSchedule`

**Interfaces:**
- Consumes: `state.nextSchedule: ScheduledRun | null` (`contracts.ts:775`),
  `formatDateTime` (`localize.ts`).

- [ ] **Step 1: Write failing tests:**
  - `the robot schedule row names the next run`: "Robot schedule · Tue
    9:00 · Weekday clean" (C-3, key `v4_home_robot_schedule`); pressing it
    opens Activity; no row when `nextSchedule` is null.
  - `a shortcut is a tile with one Run button`: each tile has the plan or
    area name, its one-line summary and a button "Run" whose accessible
    name includes the tile name ("Run Daily clean"); Run starts it at once
    (same calls as today: `run_selected_plan` or `clean_area`); the tile
    name opens the plan in Plans (`#plans/{id}`) or the area in Your areas.
  - Existing edit and reorder tests still pass against the tile markup.
- [ ] **Step 2: Run.** Expect FAIL.
- [ ] **Step 3: Implement** the row in `home-root.ts` under the shortcuts,
  and tiles in `homeShortcuts` (a grid of `ms-row--card` with an `ms-btn`
  Run; two columns from 600 px).
- [ ] **Step 4: Run** the specs, plus `home_pins_ownership.spec.mjs`.
  Expect PASS.
- [ ] **Step 5: Commit** "Show shortcuts as tiles and the next robot
  schedule on Home".

### Task C4: The Choosing rooms chip and composer

**Files:**
- Modify: `map-canvas.ts` (chip, 826–837), `rooms-view.ts`, `home-space.ts`,
  `state.ts` only if Done needs an intent Back doesn't have, `strings.json`,
  `translations/en.json`
- Test: `tests/browser/map_studio_v4_manual_preview.spec.mjs`,
  `tests/browser/map_studio_v4_choose_rooms.spec.mjs` (new)

**Interfaces:**
- Consumes: `toggle-room`, `set-clean-settings`, `patch-room-settings`
  intents; `PlansCatalog.rooms[].sharedCadenceProgress.mopDue`
  (`backend-contracts.ts:368`).

- [ ] **Step 1: Write failing tests:**
  - `the map says Choosing rooms with Done`: a chip "Choosing rooms" with a
    "Done" button at the top of the map on phone and desktop while workflow
    is `rooms`, announced once on entry; it replaces "{count} selected +
    Clear".
  - `Done does what Back does` (Review Focus 5): with two rooms chosen,
    Done and Back give the same state, focus and history.
  - `the composer leads with the count and one settings row`: "3 rooms"
    and "Clear"; one row "Vacuum · Optimal" that opens a modal with
    cleaning mode, vacuum coverage and "Set per room"; a room with its own
    setting shows it on its row.
  - `what wins is shown`: a room whose schedule adds mopping says "Mop
    due" on its row, and the settings modal says "Kitchen's room schedule
    adds mopping this time." (`v4_compose_schedule_adds_mop`).
  - `Save as plan opens a new plan with these rooms`: the composer's
    overflow has one item, "Save as plan"; it opens New plan in Plans with
    the chosen rooms and their settings, using `select-plan {planId: null}`,
    `set-plan-view "edit"` and `patch-plan-draft`.
  - 320 px and 400% zoom: chip, header and "Clean 3 rooms" fit without
    horizontal scrolling.
- [ ] **Step 2: Run.** Expect FAIL.
- [ ] **Step 3: Implement.** The chip is `ms-chip` in `map-canvas.ts`; Done
  dispatches the same intent as Back. Move the settings disclosure into a
  modal; delete the old disclosure and its keys.
- [ ] **Step 4: Run** the new and existing rooms specs,
  `room_candidates.spec.mjs` and the axe checks. Expect PASS.
- [ ] **Step 5: Commit** "Show Choosing rooms on the map and simplify the
  composer".

### Task C5: The room card

**Files:**
- Modify: `map-inspect.ts` (`roomDetails` 168–188), `hass-adapter.ts`
  (project `last_completed_by_room` from the history sensor), `contracts.ts`,
  `effects.ts` (room clean), `strings.json`, `translations/en.json`
- Test: `tests/browser/map_studio_v4_inspect.spec.mjs`

**Interfaces:**
- Consumes: `RoomPreviewController.clean(rooms)` from Task C1;
  `go_to_room` (`effects.ts:1040`).
- Produces: `state.roomsLastCleaned: Readonly<Record<string, string>>`
  (room id → ISO time), from the history sensor's `last_completed_by_room`.

- [ ] **Step 1: Write failing tests:**
  - `tapping a room at Home opens its card`: title "Kitchen", line
    "Cleaned yesterday · Mop due" (either part omitted when unknown),
    buttons "Clean" and "Go to room"; Close returns focus to the map.
  - `Clean on the card cleans that room with its own setting`: one
    preview and one `clean_room_sequence` with `rooms: [kitchen]`.
  - `Go to room sends the robot there without cleaning`: one
    `matic_robot.go_to_room`.
  - `the card's actions follow access and activity` (Review Focus 4):
    hidden without access or offline; held with one reason while cleaning.
  - The old "Choose for a clean" action is gone.
- [ ] **Step 2: Run.** Expect FAIL.
- [ ] **Step 3: Implement** in `roomDetails`; per ruling C-2 there are no
  Photos or Activity buttons yet.
- [ ] **Step 4: Run** the inspect spec and the startup graph. Expect PASS.
- [ ] **Step 5: Commit** "Clean or visit a room from its card".

### Task C6: Stage, gallery, docs and core-job tap counts

**Files:**
- Modify: `frontend/map-studio-v4-review/gallery-state.ts` (scenarios:
  last clean partial, repeatable run, next schedule, room card),
  `scripts/walkthrough_cells.json`, household docs found by
  `rg -l 'Clean rooms|More ways to clean|Choose for a clean' docs README.md`,
  `docs/redesign/build-plan.md` (record rulings C-1 to C-4 where they
  change the spec)
- Create: `tests/browser/map_studio_v4_core_jobs.spec.mjs`
- Test: `tests/test_owner_walkthrough.py`, `tests/test_docs.py`

- [ ] **Step 1: Write the tap-count test** at 390×844 from launch, counting
  presses: Clean everything 1, Repeat the last clean 1, Clean one room 2
  (tap room, Clean), See how the last clean ended 0 (visible on Home), its
  detail 1, Stop 1.
- [ ] **Step 2: Run.** Expect PASS once C1–C5 are in; fix any count over.
- [ ] **Step 3: Update** the stage, scenarios and docs; each doc under 150
  lines.
- [ ] **Step 4: Run** `.venv/bin/pytest tests/test_owner_walkthrough.py
  tests/test_docs.py tests/test_release_metadata.py` and
  `npm run stage:walkthrough`. Expect PASS.
- [ ] **Step 5: Commit** "Describe the new Home in the guides and the
  stage".

### Task C7: Qualification and PR

- [ ] **Step 1: Run the full verification list** in Global Constraints,
  including the live spec. Expect every suite to pass and the startup graph
  at most 98,304.
- [ ] **Step 2: Run `npm run audit:ux`** and fix regressions.
- [ ] **Step 3: Stop for the owner's approval**, then push, open the PR
  against `release/0.6` and request `@codex review`. The PR lists startup
  bytes before and after, rulings C-1 to C-4, and what slices 6 to 9 still
  owe Home (room card Photos and Activity, the live queue, one-time clean
  options, a schedule room count).
