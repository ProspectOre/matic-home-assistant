# Redesign Foundations and Shell Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship build slices 1 (Foundations) and 2 (Shell) of the approved
redesign. Slice 1 gives the panel one type, grouping and motion system and
one of each control. Slice 2 replaces the ten-workflow panel with three
spaces (Home, Plans, Activity), a Now bar that always holds Pause, Resume
and Stop, a tab bar, one Back rule and deep links.

**Architecture:** Two PRs, one per slice, in order. Slice 1 changes CSS and
markup only. It keeps every behaviour and every workflow id, and it removes
more startup bytes than it adds. Slice 2 keeps the `Workflow` ids as the
internal route inside each space. It adds a `Space` layer on top of them:
- the reducer, which gains spaces, parents and the Back rule;
- a Now bar and tabs rendered by the shell;
- per-space lazy chunks, whose removals from the startup graph pay for the
  Now bar and tabs.

**Tech Stack:** TypeScript 7 and Lit 3 in `frontend/map-studio-v4/`, built
with esbuild. Tests run on Playwright 1.62 (`tests/browser/*.spec.mjs`),
node:test (`tests/node/*.test.mjs`) and pytest (`tests/test_frontend.py`,
`tests/test_owner_walkthrough.py`).

**Spec:**
- `docs/redesign/` on branch `docs/ux-greenfield` (commit `bd164720`). Read
  [structure.md](../../docs/redesign/structure.md),
  [visual-system.md](../../docs/redesign/visual-system.md) and
  [build-plan.md](../../docs/redesign/build-plan.md) before starting.
- Prototype: https://claude.ai/artifact/UfYGLZB96UtpknCUz4XKub

## Global Constraints

- **Target branch.** Every PR targets `release/0.6`. The owner chose this
  on 2026-11-30.
  - The branches stack: `docs/ux-greenfield` (the spec), then
    `feat/redesign-foundations`, then `feat/redesign-shell`.
  - Each rebases onto `origin/release/0.6` once the branch below it merges.
- **Startup budget.** The startup graph stays at or under 98,304 gzip bytes
  (`STARTUP_BUDGET_BYTES = 96*1024`, `scripts/startup_graph.mjs:16`).
  - The baseline was 98,122. There is no owner byte target (owner, 2026-11-30): keep startup lean, and change the budget test only with a stated reason.
  - Every task ends by running `npm run build:map-studio-v4 && node
    scripts/startup_graph.mjs` and writing the total in its commit body as
    `Startup graph: N bytes`.
  - If a task would exceed the budget, move its CSS into a lazy chunk. Do
    not trim anything else to make room.
- **Lazy chunks.** Each lazy chunk is at most 30 KiB gzip
  (`tests/test_frontend.py:173-174`).
- **Tokens.** Keep `tokens.ts` rules 1 to 3 (`tokens.ts:3-24`):
  - `:host` holds only surface-independent values.
  - Every painted element sets `--ms-local`.
  - Light and dark come from `light-dark()`.
  - CSS is authored compact.
- **Primitives.** Controls stay classes on native elements
  (`controls.ts:3-22`). Add no custom elements for controls.
- **Copy.** Every user-visible string follows
  [copy style](../../docs/copy-style.md) and the `_DENYLIST` in
  `tests/test_release_metadata.py:347`.
  - Buttons are 1 to 3 words and lead with the outcome.
  - A disabled reason is one sentence of at most 90 characters.
  - New keys use the `v4_` prefix and go through `t()`.
- **Accessibility.** Targets are 44 px (`--ms-control`), with one focus
  ring. Keep live regions, skip links, focus return, forced colors, RTL
  logical properties, reduced motion at the token level, and 200% and 400%
  zoom.
- **No leftovers.**
  - Each task deletes what it replaces in the same commit. Leave no aliases,
    no compatibility classes and no dead keys.
  - Use no allowlists, xfails or skipped tests.
  - When a browser spec selected on a deleted class, rewrite it to select
    by role and accessible name.
- **Delivery.**
  - Commit as the account owner, in plain prose. Add no AI attribution and
    no co-author trailers.
  - Open one PR per slice and request `@codex review` on every pushed head.
  - The owner merges manually. Never enable auto-merge.
- **Verification before a PR.** Run all of these:
  - `npm run build:map-studio-v4`
  - `npm run test:build`
  - `.venv/bin/pytest tests/test_frontend.py tests/test_frontend_translations.py tests/test_owner_walkthrough.py tests/test_docs.py tests/test_release_metadata.py`
  - `npm run test:browser`
- **The spec must land first.** `docs/redesign` exists only in commit
  `bd164720` on `docs/ux-greenfield`. It lands on the target branch as its
  own docs PR before slice 1's PR opens, so each slice can link it.
- **This plan file is untracked.** `.superpowers/` isn't ignored, so stage
  files by path (`git add <paths>`), never `git add -A`.
- **Out of scope.** Real-device and screen-reader acceptance (PRO-144)
  stays separate. Do not claim it from browser results.

## Review Focus

1. **A draft is open and the person switches tab, presses Back, presses Esc
   or uses browser Back.** The draft is an unsaved plan edit or a drawn
   area. Expected: one "Discard changes?" prompt, never silent loss and
   never two prompts. Pinned in Task B3.
2. **The robot starts or stops while a saved map or comparison is open.**
   Expected: the Now bar shows the live robot state, and its Stop works
   from that detail. Pinned in Task B2.
3. **A deep link names a plan, run or room that no longer exists, or the
   hash is the review stage's `#w=…&h=…&step=N`.** Expected: an unknown id
   lands on that space's root with no error, and the stage hash is ignored.
   Pinned in Task B6.
4. **A landscape phone under 480 px tall, or 400% zoom.** Expected: the Now
   bar with Stop is visible at peek, and the tabs are reachable at half.
   Pinned in Task B3.
5. **Someone without access, or a robot that is offline.** Expected: the
   actions they can't take are hidden, the reason appears once in the Now
   bar, and the tabs still work. Pinned in Task B2.

---

## Part A: Slice 1, Foundations (PR `feat/redesign-foundations`)

**Run the tasks in this order: A1, A6, A7, A5, A4, A2, A3, A8.** A6, A7
and the select and map-chip parts of A5 and A4 delete CSS from startup
modules, and that makes room for the rest.

Where a shared class lives:
- In `controls.ts` or `base` only when a startup module (`shell.ts`,
  `map-canvas.ts`, `panel.ts`) renders it.
- Otherwise in a new lazily adopted `list-styles.ts` (`export const
  listStyles`). Every lazy view that uses the class adds it to its
  `static styles`.

Each task names its classes. The implementer puts each in one of those two
places by this rule and records which in the commit body.

### Task A1: Type and motion tokens

**Files:**
- Modify: `frontend/map-studio-v4/tokens.ts:25-118`
- Modify: every `css` block that uses `--ms-t-xs|sm|md|lg|xl`,
  `--ms-lh-*`, `--ms-track-tight`, `--ms-fast`, `--ms-base` or `--ms-ease`.
  Find them with `rg -n -- '--ms-(t-(xs|sm|md|lg|xl)|lh-|track-tight|fast|base|ease)\b' frontend/map-studio-v4`.
- Modify: `plan-views.ts:93`, which has a raw `120ms`.
- Test: `tests/test_frontend.py`

**Interfaces:**
- Produces these tokens:
  - `--ms-t-title` is `600 1.375rem/1.75rem var(--ms-font)`
  - `--ms-t-head` is `600 1.0625rem/1.375rem var(--ms-font)`
  - `--ms-t-body` is `400 .9375rem/1.25rem var(--ms-font)`
  - `--ms-t-meta` is `400 .8125rem/1.125rem var(--ms-font)`
  - `--ms-t-mono` is `500 .8125rem/1.125rem var(--ms-font)`
  - All five are used through `font: var(--ms-t-…)`.
- Produces `.ms-num { font-variant-numeric: tabular-nums }` in `base`.
- Produces `--ms-d1` 120ms, `--ms-d2` 220ms and `--ms-d3` 320ms.
- Produces `--ms-ease-out` `cubic-bezier(.2,0,0,1)` for entering and
  `--ms-ease-in` `cubic-bezier(.4,0,1,1)` for leaving.
- Under reduced motion, `--ms-d1..3` become `0s` and both eases become
  `linear`.
- `--ms-w-medium` (500) stays, for button labels. Bold (600 and above)
  appears only through `--ms-t-title` and `--ms-t-head`.

- [ ] **Step 1: Write the failing tests** in `tests/test_frontend.py`:
  - `test_type_tokens_are_the_five_roles`. Assert that `tokens.ts` defines
    exactly the five `--ms-t-*` names above. Assert that no source under
    `frontend/map-studio-v4/` matches
    `--ms-t-(xs|sm|md|lg|xl)\b|--ms-lh-|--ms-track-tight`.
  - `test_motion_uses_three_durations`. Assert that `tokens.ts` defines
    `--ms-d1`, `--ms-d2`, `--ms-d3`, `--ms-ease-out` and `--ms-ease-in`.
    Assert that no source matches `--ms-(fast|base|ease)\b`. Assert that no
    css block outside `tokens.ts` contains a literal `\d+ms`.
  - `test_bold_is_for_titles_and_the_now_bar`. Assert that no css block
    outside `tokens.ts` contains `font-weight:\s*(600|700|bold)` or
    `var(--ms-w-bold)`.
- [ ] **Step 2: Run** `.venv/bin/pytest tests/test_frontend.py -k "type_tokens or motion_uses or bold_is" -q`.
  Expect 3 failures.
- [ ] **Step 3: Edit the tokens and migrate every use.** Map sizes this way:
  - xs and sm become `--ms-t-meta`.
  - md becomes `--ms-t-body`.
  - lg becomes `--ms-t-head`.
  - xl becomes `--ms-t-title`.
  - Durations: fast becomes d1, base becomes d2, and camera transitions use
    d3.
  - Delete `--ms-w-bold`, `--ms-lh-*` and `--ms-track-tight` once nothing
    uses them.
- [ ] **Step 4: Run** the three tests and `npm run build:map-studio-v4`.
  Expect them to pass, and `test_every_ms_custom_property_is_defined` still
  passes.
- [ ] **Step 5: Run** `npx playwright test tests/browser/map_studio_v4.spec.mjs --project chromium -g "reduced motion|44"`.
  Expect a pass.
- [ ] **Step 6: Commit** "Give the panel five type roles and three
  durations". Include the `Startup graph:` line.

### Task A2: Inset groups and one row (plan views)

**Files:**
- Modify: `controls.ts:79-116` (`.ms-row`)
- Modify: `plan-views.ts:43-115`, which holds `.plan-row`, `.run-row`,
  `.edit-row`, `.sched-row`, `.row-lines`, `.row-expanded`, `.empty-card`,
  `.split`, `.sr-only` and `.edit-check`.
- Modify: `plan-cadence.ts:634,699,723`
- Test: `tests/test_frontend.py`
- Test: the plan specs under `tests/browser/` that select on those classes.
  Find them with `rg -l '\.(plan-row|run-row|edit-row|sched-row|row-lines|row-expanded|empty-card)' tests/browser`.

**Interfaces:**
- `.ms-group` is one rounded surface: `--ms-local: var(--ms-surface-card)`,
  `border-radius: var(--ms-radius-md)` and no border.
  - Consecutive rows get a hairline separator,
    `.ms-group > .ms-row + .ms-row`, drawn with `box-shadow` or a
    pseudo-element.
  - The separator is inset by `--ms-row-inset`: `var(--ms-space-4)`, or
    `calc(var(--ms-icon) + var(--ms-space-4) * 2)` when the row has
    `__lead`.
- `.ms-group-title` uses `font: var(--ms-t-meta)` and the quiet colour. It
  sits above the group, not inside it.
- `.ms-row` loses its own border.
  - Its slots are `__lead`, `__body`, `__title`, `__detail` (one line,
    ellipsis), `__value` (trailing text, `.ms-num` when numeric) and
    `__trail` (switch, chevron or button).
  - `.ms-row--expanded` is the only expanded-row style.
- `.ms-empty` is the only empty state: one sentence and one button.
- `.ms-sr-only` replaces every `.sr-only` copy. It goes in `base` because
  the shell renders it.
- `.ms-split` follows the placement rule.
- Every local copy is deleted.
- `.ms-row--card` is kept only for Home shortcut tiles.

- [ ] **Step 1: Write the failing test**
  `test_plan_views_use_the_shared_row_and_group`.
  - Assert that none of `.plan-row`, `.run-row`, `.edit-row`, `.sched-row`,
    `.row-lines`, `.row-expanded`, `.empty-card`, `.edit-check` or
    `.sr-only {` appears in `plan-views.ts` or `plan-cadence.ts`.
  - Assert that `.ms-group {` is defined exactly once, in `controls.ts` or
    `list-styles.ts`.
- [ ] **Step 2: Run it.** Expect a failure.
- [ ] **Step 3: Rewrite the plan list, the run preview, the edit rows and the
  schedule rows** as `.ms-group` containing `.ms-row`, with group titles
  above. Checkboxes in edit rows use the native checkbox with `.ms-check`,
  moved from `rooms-view.ts:146-152` into `form-controls.ts`.
- [ ] **Step 4: Update the affected browser specs** to role locators, for
  example `getByRole("row" | "checkbox" | "button", { name })`. Run each
  spec with `--project chromium`. Expect them to pass.
- [ ] **Step 5: Run** `.venv/bin/pytest tests/test_frontend.py -q` and the
  build. Expect a pass, with `test_plan_row_lines_ship_without_schedule_lines`
  rewritten to the new class names.
- [ ] **Step 6: Commit** "Group plan lists instead of boxing each row".
  Include the startup line.

### Task A3: Inset groups and one row (rooms, workflow panel, Wi-Fi)

**Files:**
- Modify: `rooms-view.ts:106-160`, which holds `.room-row`, `.settings-row`,
  `.row-lines`, `.row-expanded`, `.split` and `.sr-only`.
- Modify: `workflow-panel.ts:170-216`, which holds `.area-row`, `.checkbox`,
  `.empty-card`, `.split` and `.sr-only`.
- Modify: `wifi-legend.ts:80-81` (`.wifi-row`), `precision-controls.ts:46`
  and `map-canvas.ts:249` (`.sr-only`).
- Modify: the `.subtle`, `.hint` and `.quiet` copies in 8 files. Find them
  with `rg -n '\.(subtle|hint|quiet)\b' frontend/map-studio-v4`. Replace them
  with a single `.ms-meta`, placed by the placement rule.
- Test: `tests/test_frontend.py`
- Test: `tests/browser/map_studio_v4_home_rooms.spec.mjs` and every spec
  that selects `.room-row`, `.ms-check` or `.area-row`.

**Interfaces:**
- Consumes: Task A2's `.ms-group`, `.ms-row__*`, `.ms-row--expanded`,
  `.ms-empty`, `.ms-sr-only` and `.ms-split`.
- Produces: `.ms-meta`, which uses `font: var(--ms-t-meta)` and the quiet
  colour. It is the only secondary-text class.

- [ ] **Step 1: Write the failing test** `test_one_row_one_group_one_meta`.
  - Assert that no source defines any of these classes: `.room-row`,
    `.settings-row`, `.area-row`, `.wifi-row`, `.checkbox`, `.row-lines`,
    `.row-expanded`, `.empty-card`, `.sr-only`, `.split`, `.subtle`, `.hint`,
    `.quiet`.
  - Assert that `.ms-meta {` appears once.
- [ ] **Step 2: Run it.** Expect a failure.
- [ ] **Step 3: Migrate the templates and delete the CSS.**
  `test_rooms_view_ships_in_the_lazy_workflow_chunk` must still hold.
- [ ] **Step 4: Rewrite the spec selectors to roles and run the changed
  specs.** Expect a pass.
- [ ] **Step 5: Run** pytest and the build. Expect a pass.
- [ ] **Step 6: Commit** "Use one row, one group and one secondary text
  style everywhere". Include the startup line.

### Task A4: One chip

**Files:**
- Modify: `controls.ts:117` (`.ms-chip`)
- Modify: `plan-views.ts:48-49,71`, which holds `.chip-default`,
  `.chip-attention` and `.pos-badge`, rendered at `:209`, `:287`, `:292`,
  `:555`, `:561`, `:724` and `:729`.
- Modify: `map-canvas.ts:171-190,269`, which holds `.map-chip` and
  `.selection-chip`, rendered at `:716` and `:832`.
- Modify: `photo-gallery.ts:83,385` (`.shot .badge`)
- Test: `tests/test_frontend.py:299`
  (`test_the_chip_ships_once_as_a_shared_control`)
- Test: the specs that select `.pos-badge`, `.selection-chip`, `.map-chip`
  or `.ms-chip`.

**Interfaces:**
- `.ms-chip` is neutral. `.ms-chip--selected` uses the accent fill from
  `--ms-resolved-accent-fill`. `.ms-chip--attention` uses the warning tint
  and always carries a leading `icon()`, so state survives forced colors.
- An interactive chip is a `button.ms-chip` with a 44 px hit area through
  padding or `::after`. A static chip is a `span`.
- An order number is a neutral chip with `.ms-num`.

- [ ] **Step 1: Extend `test_the_chip_ships_once_as_a_shared_control`.**
  Assert that no source contains `chip-default`, `chip-attention`,
  `pos-badge`, `map-chip`, `selection-chip`, or `class="badge"` in
  `photo-gallery.ts`.
- [ ] **Step 2: Run it.** Expect a failure.
- [ ] **Step 3: Replace the five variants and delete their CSS,** including
  the forced-colors rule at `map-canvas.ts:269`.
- [ ] **Step 4: Add a browser test** `an attention chip keeps its meaning in
  forced colors` to `tests/browser/map_studio_v4_map_surfaces.spec.mjs`.
  - Emulate `forcedColors: "active"`.
  - Assert that the attention chip on a plan with a held room contains an
    `svg`.
  - Assert that its text is visible.
  - Run it. Expect a pass.
- [ ] **Step 5: Rewrite the old selectors and run** the changed specs and
  pytest. Expect a pass.
- [ ] **Step 6: Commit** "Replace five chip styles with one". Include the
  startup line.

### Task A5: Switch row, select row and segmented control

**Files:**
- Modify: `switch-styles.ts:4-50` and `form-controls.ts:8-16`, which hold
  `.mop-setting` and `.mop-setting-copy`.
- Modify: `.switch-row` and `.switch-copy` in `plan-views.ts:73-77`,
  `rooms-view.ts:134-136` and `workflow-panel.ts:214-216`.
- Modify: `.scope-row` in `plan-views.ts:143-144`, and its render in
  `plan-cadence.ts:723`.
- Modify: `mop-control.ts:16`, `home-shortcuts.ts:156`, `plan-cadence.ts:699`
  and `map-options.ts:75-91`.
- Modify: `shell-styles.ts:60-69,359-360`, which holds the select skins and
  the gradient chevron, and `map-canvas.ts:140,149`.
- Modify: `shell.ts:1067,1489`.
- Modify: `controls.ts:78` (`.ms-segment`), and the map rail's 3D/2D pair
  in `map-canvas.ts`.
- Test: `tests/test_frontend.py`
- Test: the specs that select `.floor-switcher` or `.robot-switcher`.

**Interfaces:**
- `.ms-switch-row` lives in `switch-styles.ts`. It is a `label` containing
  `.ms-row__body`, with title and optional `.ms-meta`, and an
  `input.ms-switch` in the trailing slot. The whole row is the hit target.
- `.ms-select` is the only select skin.
  - It is a native `<select>` with a single masked chevron that flips under
    `:dir(rtl)`.
  - Phones show the system picker sheet and wide screens show the browser
    menu, which is what the spec's select row asks for.
  - The robot and floor selects both use it.
- `.ms-segmented` is a container with `role="radiogroup"` holding
  `button[role=radio][aria-checked]`.
  - The checked segment gets the card surface and `--ms-shadow-1` over a
    sunken track.
  - Transitions use `--ms-d1`.
  - It replaces `.ms-segment` and the rail's 3D/2D pair.
  - Slice 2's tabs reuse it with tab roles.

- [ ] **Step 1: Write the failing test** `test_one_switch_row_one_select_one_segmented`.
  - Assert that no source defines `.switch-row`, `.switch-copy`,
    `.mop-setting`, `.scope-row`, `.context-switcher`, `.floor-switcher`,
    `.robot-switcher` or `.ms-segment {`.
  - Assert that `.ms-switch-row {`, `.ms-select` and `.ms-segmented {` are
    each defined once.
- [ ] **Step 2: Run it.** Expect a failure.
- [ ] **Step 3: Migrate the renders and delete the CSS.**
  `map-options.ts` keeps injecting `switchStyles.cssText`, which now carries
  `.ms-switch-row`.
- [ ] **Step 4: Add a browser test** `the map view control is one radio
  group` to `map_studio_v4_map_surfaces.spec.mjs`.
  - Assert `getByRole("radiogroup", { name: /view/i })`.
  - Assert that arrow keys move the checked radio and switch 3D/2D.
  - Run it. Expect a pass.
- [ ] **Step 5: Rewrite the select spec selectors to
  `getByRole("combobox", { name })` and run** the changed specs and pytest.
  Expect a pass.
- [ ] **Step 6: Commit** "Use one switch row, one select and one segmented
  control". Include the startup line.

### Task A6: One modal on native `<dialog>`

**Files:**
- Modify: `shell-styles.ts:263-286,378`, which holds `.dialog-backdrop`,
  `.dialog`, `.dialog-actions` and the forced-colors rule.
- Modify: `shell.ts`:
  - render at `:1673-1690`
  - `.app ?inert` at `:1477`
  - toast inert at `:1662`
  - initial focus at `:525`
  - `#dialogKeyboard` at `:938`
  - Escape handling at `:916-936`
- Modify: `photo-gallery.ts:69-84,131,417`, the viewer.
- Modify: `controls.ts`, which receives `.ms-modal`.
- Test: `tests/browser/map_studio_v4_dialog_navigation.spec.mjs` and
  `map_studio_v4_map_surfaces.spec.mjs:1896`.

**Interfaces:**
- `.ms-modal` styles a native `dialog`:
  - The surface is overlay with `--ms-shadow-3`.
  - `::backdrop` uses `var(--ms-scrim)`.
  - It enters with opacity and translate over `--ms-d2` with
    `--ms-ease-out`.
  - It has a forced-colors border.
  - `.ms-modal__actions` holds the buttons.
- The shell renders one `<dialog class="ms-modal">` whenever
  `state.dialog !== null`.
  - In `updated()`, call `showModal()` when it is opening, and `close()`
    when `state.dialog` becomes null.
  - Initial focus uses the `autofocus` attribute on the element that today
    carries `data-dialog-initial-focus`.
  - The `cancel` event calls `preventDefault()` and dispatches
    `dismiss-top-layer`, so the reducer keeps ownership of draft rules.
- The photo viewer uses the same class and the same cancel rule.

- [ ] **Step 1: Write the failing test** `the discard prompt is a native
  modal` in `map_studio_v4_dialog_navigation.spec.mjs`.
  - Open a plan edit and change its name.
  - Press Back.
  - Assert that `dialog.ms-modal` matches `:modal`.
  - Press Tab five times. Assert that focus stays inside the dialog.
  - Press Escape. Assert that the dialog closes and the draft remains.
  - Add a pytest `test_one_modal_primitive`. Assert that `shell.ts` has no
    `aria-modal` and no `#dialogKeyboard`, and that no source defines
    `.dialog-backdrop`.
- [ ] **Step 2: Run both.** Expect failures.
- [ ] **Step 3: Implement it.** Delete the custom trap, the inert wiring and
  the old CSS.
- [ ] **Step 4: Run** `map_studio_v4_dialog_navigation.spec.mjs` and
  `map_studio_v4_photos.spec.mjs` on chromium and webkit, plus pytest.
  Expect a pass.
- [ ] **Step 5: Commit** "Show every modal in a native dialog". Include the
  startup line.

### Task A7: One toast placement and a quieter notice policy

**Files:**
- Modify: `shell-styles.ts:165-206`, the `.notice` and `.notice-toast`
  rules.
- Modify: `shell.ts:414,428,1471,1655`.
- Modify: `sheet-controller.ts:243`.
- Test: `tests/browser/map_studio_v4_notices.spec.mjs`
- Test: `tests/test_frontend.py`

**Interfaces:**
- The shell sets one custom property, `--ms-toast-offset`, on the toast's
  container from one method, `#toastOffset(): string`.
  - Narrow screens use the sheet's top edge.
  - Wide screens use the map's bottom edge.
  - Full map uses above the HUD.
  - `.notice-toast` has one placement rule, built on
    `inset-block-end: var(--ms-toast-offset)`.
- The notice policy is a pure function,
  `shouldToast(notice: Notice, status: StatusPresentation, slotVisible: boolean): boolean`,
  in `shell-presentation.ts`.
  - Success and error always toast.
  - Info and warning toast only when the inline slot is hidden and the
    notice text differs from `status.title` and `status.detail`.

- [ ] **Step 1: Write the failing tests.**
  - Node test `shouldToast skips a notice that repeats the status line`,
    covering four cases, in `tests/node/shell_presentation.test.mjs`
    (create it, following `tests/node/task_presentation.test.mjs`).
  - Pytest `test_toast_has_one_placement_rule`: the selector
    `.notice-toast` appears in at most two rule heads, the base rule and
    `[hidden]`.
- [ ] **Step 2: Run them.** Expect failures.
- [ ] **Step 3: Implement it.**
- [ ] **Step 4: Run** `npm run test:build`, pytest and the notices spec on
  chromium and mobile. Expect a pass, including the existing axe toast-region
  test at `map_studio_v4.spec.mjs:10579`.
- [ ] **Step 5: Commit** "Place the toast once and stop repeating the
  status line". Include the startup line.

### Task A8: Slice 1 qualification and PR

- [ ] **Step 1: Run the full verification list** from Global Constraints.
  Expect every suite to pass and the startup graph to be within the budget test.
- [ ] **Step 2: Run `npm run audit:ux`** and compare the screenshots against
  the prototype. Fix any regression in contrast, RTL or forced colors.
- [ ] **Step 3: Push and open the PR,** then request `@codex review`.
  - Write the body in plain prose.
  - List the deleted classes and the before and after startup bytes.
  - Say that behaviour and workflow ids are unchanged.

---

## Part B: Slice 2, Shell (PR `feat/redesign-shell`)

**Run the tasks in this order: B1, B5, B2, B3, B4, B6, B7, B8.** B5 moves
per-space code out of the startup graph. B2 to B4 add to it (the Now bar and
the tabs) and spend that room, so B5 has to come first. In B5, the
`robot-settings.ts` chunk starts as the old `support` body; B4 then turns it
into robot settings.

### Task B1: Spaces, parents and one Back rule in the reducer

**Files:**
- Modify: `contracts.ts`:
  - `Workflow` at `:61-72` (rename `support` to `robot`)
  - `ViewState` at `:480-519`
  - `WorkspaceIntent` at `:523-624`
  - `workspaceIntentTypes` at `:802-865`
- Create: `frontend/map-studio-v4/spaces.ts`
- Modify: `state.ts`:
  - `reduceWorkspace` at `:382`
  - `dismiss-top-layer` at `:761-786`
  - `open-workflow` at `:456-463`
  - `set-history` at `:704`
  - `return-live` at `:795-801`
- Modify: `layer-history.ts:8-16`, `sheet-controller.ts:14-26` and
  `effects.ts:85,780-803`, renaming `support` to `robot`.
- Test: `tests/node/workspace_reducer.test.mjs`

**Interfaces:**
- `spaces.ts` exports:
  - `type Space = "home" | "plans" | "activity"`
  - `const SPACE_ROOT: Readonly<Record<Space, Workflow>>`, which is
    `{ home: "none", plans: "plans", activity: "runs" }`
  - `spaceOf(workflow: Workflow, state: Pick<WorkspaceState, "robotReturn">): Space`. It maps:
    - none and rooms to home
    - plans, plan, areas, draw and areaReview to plans
    - runs, photos and history to activity
    - robot to `state.robotReturn`
  - `parentOf(state: WorkspaceState): Workflow | null`. It returns:
    - rooms → none
    - plan → plans, or none when `planOrigin === "home"`
    - areas → plans
    - draw → areaReview when `selection.areaId`, else areas
    - areaReview → areas
    - photos → runs
    - history → runs
    - robot → `SPACE_ROOT[robotReturn]`
    - a space root → null
- `ViewState` gains:
  - `readonly places: Readonly<Record<Space, Workflow>>`, the last workflow
    open in each space
  - `readonly robotReturn: Space`
  - `selection.runId: string | null`
- New intents:
  - `{ type: "open-space"; space: Space }`. It restores
    `places[space]`, or uses the draft guard when leaving a dirty draft.
  - `{ type: "open-robot-settings" }`
  - `{ type: "open-run"; runId: string }`
- `dismiss-top-layer` moves to `parentOf` for workflows. The layers above
  workflows keep their current order: menu, help, dialog, precision, full
  map.
- Invariant: after every reduction, `dataMode === "history"` implies
  `workflow === "history"`. Leaving `history` by any path applies
  `return-live`, which also clears `comparisonActive`.
- `layerDepth` counts the chain of `parentOf` plus the layers above it.
- With that invariant, the read-only guards have no caller. Delete them in
  this task:
  - `readOnlyWorkflows` (`state.ts:42-49`) and its use in `open-workflow`
  - `READ_ONLY_WORKFLOWS` (`effects.ts:85`)
  - the return-live branch ("Show live map") and the read-only branch of
    `selectGlobalPrimaryAction` (`state.ts:1168-1180`)
  - the "Saved map is read only" Home copy (`shell-presentation.ts:222`)
  - its translation keys

- [ ] **Step 1: Write the failing node tests** in
  `workspace_reducer.test.mjs`:
  - `spaceOf maps every workflow`. Use a table with one row per `Workflow`
    value.
  - `parentOf gives one Back rule`. Use the table above.
  - `open-space keeps each space's place`. Open plans, then plan p1, then
    `open-space home`, then `open-space plans`. Expect workflow plan and
    `selection.planId` p1.
  - `open-space with a dirty plan draft asks to discard`. Expect
    `dialog === "discardDraft"` and the workflow unchanged.
  - `leaving a saved map always returns live`. For each of
    `dismiss-top-layer`, `open-space home` and `open-workflow runs` after
    `set-history`, expect `dataMode` live and `comparisonActive` false.
  - `robot settings return to the space they were opened from`.
- [ ] **Step 2: Run** `npm run test:build`. Expect the new tests to fail.
- [ ] **Step 3: Implement `spaces.ts` and the reducer changes.** Delete the
  ad-hoc parent branches in `dismiss-top-layer`. Rename `support` to `robot`
  everywhere, `gallery-state.ts` included.
- [ ] **Step 4: Run** `npm run test:build` and `npm run typecheck:map-studio-v4`.
  Expect a pass, with `layerDepth` tests at `:291` updated to the parent
  chain.
- [ ] **Step 5: Commit** "Add spaces and one Back rule to the panel state".
  Include the startup line.

### Task B2: The Now bar, with Pause

**Files:**
- Create: `frontend/map-studio-v4/now-bar.ts`
- Modify: `state.ts`. Remove the stop, stop-now and resume branches from
  `selectGlobalPrimaryAction` (`:1168-1254`) and delete
  `selectStopSecondaryAction` (`:1264`).
- Modify: `effects.ts:945-958` (`executeAction`) and
  `robot-motion-controller.ts:50-56`.
- Modify: `shell.ts`, replacing:
  - the status strip at `:1618-1624`
  - `#sheetStatus` at `:1350`
  - the full-map HUD at `:1633-1650`
  - the Stop pull-out at `:1420`
- Modify: `shell-styles.ts`
- Test: `tests/node/now_bar.test.mjs` (create)
- Test: `tests/browser/map_studio_v4_now_bar.spec.mjs` (create)

**Interfaces:**
- `now-bar.ts` exports:
  - `type NowActionId = "pause" | "resume" | "stop" | "stop-now" | "fix"`
  - `selectNowActions(state: WorkspaceState): readonly NowActionId[]`,
    which returns at most two:
    - cleaning → `["pause", "stop"]`, or `["stop-now"]` while Smart Stop is
      pending (reuse `stopAction`, `state.ts:1148`)
    - paused → `["resume", "stop"]`
    - returning → `["stop"]`
    - a problem with a Repair → `["fix"]`
    - idle, offline or no access → `[]`
  - `nowBar(p: { status: StatusPresentation; actions: readonly NowActionId[]; onAction: (id: NowActionId) => void; onOpen: (() => void) | null; localize: Localize }): TemplateResult`
- Layout follows the spec's Now bar table:
  - The title uses `--ms-t-head`. Only the title is inside a
    `role="status"` live region, so progress ticks are not announced.
  - The detail uses `.ms-meta.ms-num`.
  - Stop is `.ms-btn--danger`, and the other action is secondary.
  - `onOpen` opens the run detail after a clean (`open-space activity`),
    and is otherwise null.
- `executeAction("pause")` calls the `vacuum.pause` service on the robot's
  vacuum entity through `RobotMotionController.dispatch`. It is classified
  like resume, as a motion change that settles.
- The same `nowBar` renders in the wide inspector head, at the top of the
  phone sheet (visible at every detent, peek included) and as the full-map
  pill.
- The screen primaries never become Stop again. While the robot is busy, the
  Clean, Run and Clean-this-area actions stay disabled with the reason
  "Stop the current clean first."

- [ ] **Step 1: Write the failing node test** `selectNowActions follows the
  Now bar table`. It has six rows, one per robot state in
  `docs/redesign/structure.md`, plus Smart Stop pending and a no-access
  case.
- [ ] **Step 2: Write the failing browser tests** in the new spec.
  - `Stop is in the Now bar at peek, half, full and in full map`. Run on
    mobile and chromium.
  - `Pause calls vacuum.pause and then offers Resume`. Assert the service
    call through the fixture's call log.
  - `Choose rooms keeps its own action while cleaning`. The primary is
    "Clean 2 rooms", disabled, with the reason above.
  - `the Now bar stays live on a saved map` (Review Focus 2). Open a saved
    map, change the robot to cleaning, and assert that the Now bar title
    and Stop work.
  - `someone without access sees no actions and one reason` (Review Focus
    5). Use a non-administrator fixture and an offline robot.
  - `pausing a plan run keeps the plan`.
    - A paused leg holds; see `managed_leg.py:423-430,480` and
      `docs/cleaning.md:87`.
    - With a plan run active, Pause shows "Paused in {room}", and Resume
      continues the same run id.
    - If the backend reports that the run ended (the hold outlasted
      `completion_timeout`), the Now bar shows that ending. It never keeps
      offering Resume for a run that is over.
- [ ] **Step 3: Run them.** Expect failures.
- [ ] **Step 4: Implement it.** Delete the strip, the grip status line, the
  HUD status markup and their CSS.
- [ ] **Step 5: Run** the new tests, `npm run test:build`, and the specs that
  mention Stop (`rg -l '"Stop"|stop-now' tests/browser`). Expect a pass.
- [ ] **Step 6: Commit** "Give status, Pause and Stop one place". Include
  the startup line.

### Task B3: Tabs and the sheet

**Files:**
- Modify: `shell.ts`, in `render()` at `:1388-1723` and `#back` at
  `:1283-1308`.
- Modify: `sheet-controller.ts:14-42,179,203`
- Modify: `shell-styles.ts`
- Modify: `draft-navigation.ts:5-28` (`needsDraftConfirmation`) and the
  shell's pending-navigation replay (`shell.ts:229-261,729-791`). Every
  new route goes through the one guard: `open-space`,
  `open-robot-settings`, `open-run` and links from Task B6.
- Test: `tests/browser/map_studio_v4_spaces.spec.mjs` (create)

**Interfaces:**
- Consumes: B1's `Space`, `open-space` and `parentOf`; B2's `nowBar`; A5's
  `.ms-segmented`.
- Phones get a `nav.ms-tabbar` with three `button`s carrying
  `aria-current="page"` on the current one.
  - Each button has an icon and a label: Home, Plans, Activity.
  - It sits at the sheet's bottom at the half and full detents and is
    hidden at peek.
- Wide screens get `div.ms-segmented[role=tablist]` under the Now bar, with
  `button[role=tab][aria-selected]`.
- The Back chevron's label is the parent's title, from the `parentOf` and
  `#workflowCopy` titles. It is hidden at a space root.
- Peek shows only the Now bar. Toggling a room on the map at the full detent
  sets the detent to half.

- [ ] **Step 1: Write the failing browser tests:**
  - `tabs keep each space's place`
  - `a dirty draft asks once when switching tab, pressing Back, pressing
    Esc or using browser Back` (Review Focus 1). Each path shows one
    `dialog.ms-modal`, and Keep editing returns to the draft.
  - `peek shows the Now bar and hides the tabs`, on mobile.
  - `a 400 px tall landscape phone and 400% zoom keep Stop and the tabs
    reachable` (Review Focus 4).
  - `tabs pass axe in light, dark, forced colors and RTL`.
- [ ] **Step 2: Run them.** Expect failures.
- [ ] **Step 3: Implement it.** Delete the "All tasks" and "Back to all
  tasks" keys from the translation catalog.
- [ ] **Step 4: Run** the new spec, `map_studio_v4_layer_history.spec.mjs`
  and `map_studio_v4_dialog_navigation.spec.mjs`. Expect a pass.
- [ ] **Step 5: Commit** "Switch between Home, Plans and Activity with
  tabs". Include the startup line.

### Task B4: Space roots, titles and robot settings

**Files:**
- Modify: `shell.ts`:
  - `#entry` at `:1134-1216`: remove the Maps shelf at `:1139-1152` and the
    plans and areas cards
  - `#workflowCopy` at `:1366-1383`
- Modify: `shell-presentation.ts:216-228,252` (`homeWorkflowCopy`)
- Modify: `workflow-panel.ts:641-655`
- Modify: `run-history.ts`, for the Activity root rows
- Modify: `diagnostics-panel.ts`, which becomes the body of robot settings
- Modify: `app bar` in `shell.ts:1478-1533`
- Test: `tests/browser/map_studio_v4_spaces.spec.mjs`
- Test: the label-based specs that name "Choose what to clean", "Your plans",
  "Cleaning history", "Map history" or "Map diagnostics"

**Interfaces:**
- Titles:
  - Home has no title; the Now bar leads.
  - Plans is "Plans".
  - Activity is "Activity".
  - Robot settings is the robot's name.
- The Plans root has a "Custom areas" row that opens `areas`.
- The Activity root has "Photos" and "Saved maps" rows that open `photos`
  and `history`.
  - It lists runs below them.
  - Slice 6 replaces this root with the timeline. Do not build the timeline
    here.
- The app bar's robot button, labelled with the robot's name, dispatches
  `open-robot-settings`.
  - The robot switcher moves into robot settings as a select row whenever
    there is more than one robot.
  - Map diagnostics has one entry: a row in robot settings. Delete the
    Home shelf entry, the Layers-menu entry (`map-options.ts:175`) and the
    problem-state button's separate route. A problem opens the Repair
    through the Now bar's Fix.
- `run-history.ts` opens `selection.runId` when it is set (`_open`) and
  focuses that row.
- The existing controls for changing a running clean stay on Home while the
  robot cleans: Skip, Clean next and Clean again, through
  `queue-action-controller.ts`. They keep their current behaviour and gain
  only the A2 row and group styles. Slice 7 replaces them with the robot's
  own queue.

- [ ] **Step 1: Write the failing browser tests:**
  - `each space opens to its root`
  - `robot settings open from the robot name and Back returns to the space`
  - `map diagnostics has one entry`
  - `the Activity root reaches photos and saved maps`
- [ ] **Step 2: Run them.** Expect failures.
- [ ] **Step 3: Implement it.** Update every label-based spec to the new
  titles in the same commit, and delete the obsolete translation keys.
- [ ] **Step 4: Run** the new tests, `npm run test:browser` on chromium, and
  `.venv/bin/pytest tests/test_frontend_translations.py`. Expect a pass.
- [ ] **Step 5: Commit** "Give each space a root and put robot settings
  behind the robot's name". Include the startup line.

### Task B5: Per-space lazy chunks and the byte ledger

**Files:**
- Create: `plans-space.ts`, `activity-space.ts` and `robot-settings.ts`,
  split from `workflow-panel.ts` along `spaceOf`.
- The rooms view stays in a Home chunk, `home-space.ts`.
- Create: `plans-effects.ts` and `activity-effects.ts`, holding the
  `effects.ts` branches for:
  - `loadPlans` and `loadAreas`
  - `loadHistory`, `refreshHistory` and `setComparisonActive`
  - runs
  Each is loaded through `LazyChunk` (`lazy-chunk.ts:26`) from
  `openWorkflow`.
- Modify: `shell.ts`. `#views` at `:190` and `:257-261` becomes one
  `LazyChunk` per space.
- Modify: `tests/test_frontend.py:35-40,162-174`. Change the chunk globs and
  class names to the new chunks, keeping the 30 KiB cap per chunk.
- Modify: `tests/browser/map_studio_v4_deferred_assets.spec.mjs`

**Interfaces:**
- Consumes: `spaceOf` and `LazyChunk`.
- Produces: `MaticPlansSpaceV4`, `MaticActivitySpaceV4`,
  `MaticRobotSettingsV4` and `MaticHomeSpaceV4` (rooms). Each is a Lit
  element taking `state`, `localize` and `emit`, the same props
  `MaticMapWorkflowV4` takes today.
- `workflow-panel.ts` is deleted.
- Before the first edit, measure the startup graph module by module.
  - Run esbuild over `frontend/map-studio-v4/index.ts` with the same options
    as `scripts/build_map_studio_bundle.mjs`, plus `metafile: true`.
  - Walk the static imports from the entry chunk.
  - Sum `bytesInOutput` per input file.
  - Put the ranking in the PR body. Don't commit the script unless the owner
    asks for it.
- The reducer is not split across chunks. It has to be synchronous, and
  every space's intents can arrive before that space's chunk has loaded. The
  per-space split happens in the effects and the views, which is where the
  startup bytes are. `build-plan.md` says `state.ts` is split too; say in
  the PR that this is a deliberate change from it.

- [ ] **Step 1: Write the failing tests.**
  - In pytest `test_v4_foundation_is_local_licensed_and_within_initial_budget`:
    expect exactly one chunk per space, each at most 30 KiB gzip, and no
    `workflow-panel-*.js`.
  - Point these chunk tests at the new chunks:
    `test_plan_focus_after_leaving_a_view_ships…` (`:275`),
    `test_the_stepper_ships_with_the_plan_views` (`:283`),
    `test_plan_row_lines_ship_without_schedule_lines` (`:415`),
    `test_rooms_view_ships_in_the_lazy_workflow_chunk` (`:429`, renamed to
    the Home chunk) and `test_map_help…` (`:441`).
  - Browser test `opening Plans loads only the Plans chunk`, which lists
    the network requests.
- [ ] **Step 2: Run them.** Expect failures.
- [ ] **Step 3: Split the modules,** then move the per-space effect branches
  behind their chunks.
- [ ] **Step 4: Build and run** `node scripts/startup_graph.mjs`, pytest and
  the deferred-assets spec. Expect the startup total to be at most 98,304,
  every chunk at most 30 KiB, and a pass.
- [ ] **Step 5: Commit** "Load each space on demand". Include the startup
  line and the ledger.

### Task B6: Deep links

**Files:**
- Create: `frontend/map-studio-v4/space-link.ts`
- Modify: `panel.ts`, reading the link on connect and on `hashchange`.
- Modify: `map-canvas.ts`, adding the public `inspectRoom(roomId: string): void`.
  It sets `#inspected` to the room entry, the same shape `inspectAt`
  (`map-inspect.ts:41`) produces.
- Test: `tests/node/space_link.test.mjs` (create)
- Test: `tests/browser/map_studio_v4_spaces.spec.mjs`

**Interfaces:**
- `type SpaceLink = { kind: "home" } | { kind: "plans"; planId: string | null } | { kind: "activity"; runId: string | null } | { kind: "room"; roomId: string }`
- `parseSpaceLink(hash: string): SpaceLink | null` accepts exactly these
  forms and returns null for everything else, including `#w=…`:
  - `#home`
  - `#plans` and `#plans/{id}`
  - `#activity` and `#activity/{id}`
  - `#room/{id}`
  Ids are URI-decoded.
- `linkIntents(link: SpaceLink): readonly WorkspaceIntent[]`:
  - home → `open-space home`
  - plans with an id → `open-space plans`, then `select-plan`
  - activity with an id → `open-space activity`, then `open-run`
  - room → `open-space home`, then the shell calls `inspectRoom`
- An unknown id falls back to the space root through the existing missing
  plan and run handling, with no error notice.
- A link is consumed once. After dispatching, `panel.ts` clears the hash
  with `history.replaceState`, as `forgetPhotoLink()` does
  (`photo-link.ts:22`), so a reload doesn't reopen it.
- A link wins over `takeResume()` (`lazy-chunk.ts:110`). When both are
  present, the resume entry is discarded.
- A link that would leave a dirty draft goes through the B3 guard.
- `photo-link.ts` (`?entry=&photo=`) stays as it is.

- [ ] **Step 1: Write the failing node test** `parseSpaceLink accepts the
  four forms and ignores the stage hash`. Include `#w=390&h=844&step=3`,
  `#plans/`, `#room/`, encoded ids and unknown words.
- [ ] **Step 2: Write the failing browser test** `deep links open the right
  place and fall back to the root` (Review Focus 3). Cover a known plan, an
  unknown plan, a known run, a removed room and the stage hash.
- [ ] **Step 3: Run them.** Expect failures.
- [ ] **Step 4: Implement it.**
- [ ] **Step 5: Run** the tests and
  `tests/browser/map_studio_v4_walkthrough_stage.spec.mjs`. Expect a pass.
- [ ] **Step 6: Commit** "Open Home, a plan, a run or a room from a link".
  Include the startup line.

### Task B7: Stage, review harness and household docs

**Files:**
- Modify: `scripts/walkthrough_cells.json`, keeping steps whose scenarios
  were renamed (support → robot) valid.
- Modify: `frontend/map-studio-v4-review/gallery-state.ts`, which has 20
  `workflow:` entries, and add scenarios for the three spaces and robot
  settings.
- Modify: the household docs that describe the old navigation. Find them
  with `rg -l 'Choose what to clean|Your plans|Cleaning history|Map history|Map diagnostics|All tasks' docs README.md`.
- Test: `tests/test_owner_walkthrough.py` and `tests/test_docs.py`

- [ ] **Step 1: Run** `.venv/bin/pytest tests/test_owner_walkthrough.py tests/test_docs.py tests/test_release_metadata.py`
  and `npm run stage:walkthrough`. Expect failures where names changed.
- [ ] **Step 2: Update the stage, the scenarios and the docs,** keeping each
  doc under 150 lines and within the copy style.
- [ ] **Step 3: Rerun.** Expect a pass.
- [ ] **Step 4: Commit** "Describe Home, Plans and Activity in the guides and
  the stage".

### Task B8: Slice 2 qualification and PR

- [ ] **Step 1: Run the full verification list.** Expect every suite to
  pass and the startup graph to be at most 98,304.
- [ ] **Step 2: Run `npm run audit:ux`.** Walk the core jobs in the
  [build plan](../../docs/redesign/build-plan.md#core-jobs-before-and-after-390-px-phone-from-launch)
  that this slice affects (Stop, run a plan, see the last clean), and fix
  regressions.
- [ ] **Step 3: Push and open the PR** against the slice 1 branch, or the
  target once slice 1 has merged, and request `@codex review`.
  - List the startup bytes before and after.
  - List the moved chunks.
  - Name the follow-ups this slice leaves to slices 3 to 6: the Clean bar,
    map controls, the Plans forms and the Activity timeline.
