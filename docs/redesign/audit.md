# Audit

[Redesign](README.md) · [Structure](structure.md) · [Build plan](build-plan.md)

What the current experience asks of a household, at `release/0.6` `abd42dee`.
Paths are relative to `frontend/map-studio-v4/` unless they start with
`custom_components/`. Tap counts are from cold launch on a 390 px phone.

## Core jobs today

| Job | Taps today | What gets in the way |
| --- | --- | --- |
| Clean one room | 3 | Home → Clean rooms → tick → Clean. Tapping a room on the Home map only inspects it. |
| Clean everything | rooms + 2 | No whole-home action and no select-all, although `matic_robot.clean` without rooms exists. |
| Repeat the last clean | not possible | `redo_last_clean` exists as a command; nothing in the panel sends it. |
| Run a saved plan | 1 if on Home, else 3 | Home → Your plans → plan → Run plan. |
| Stop | 1 | Already right. |
| See how the last clean ended | 2 | The "last run did not finish" status line isn't tappable. |
| Skip a room while cleaning | 3 | A dropdown of every mapped room, three buttons and a caveat sentence; the robot's actual queue isn't shown. |
| Find a photo of the kitchen | 3 + scrolling | No room, date or starred filter; tiles have no captions. |
| Change a plan's rooms | 5+ | Plans → plan → Edit → expand rows → Save. |
| Compare the home now with a month ago | 6+, administrators only | Hidden in Map history's storage toolbar; tick exactly two saved maps. |

## Structure

- Ten workflows (`contracts.ts:52-62` and the 0.6 additions) behind one panel
  body. Home is titled "Choose what to clean" and opens with three cards and
  a "Maps" shelf of four peers (`shell.ts:1139-1150`).
- Saved-map mode, comparison, Full map, Follow and draw precision are global
  states stacked over the workflows. Leaving Map history doesn't return to the
  live map; "Show live map" then replaces every screen's primary action.
- Back labels vary ("All tasks", "Your plans", "Back to {area}"). Edit and Draw
  swap Back for Cancel. Esc, Back and browser Back differ when a draft has
  unsaved changes.
- `selectGlobalPrimaryAction` has 16 ordered branches and about 45 "Can't X
  until Y" reasons. The model is sound; the household sees a disabled button
  with a sentence far more often than it should.

## Cleaning

- About 25 concepts surround a clean; about 9 are essential (room, cleaning
  mode, vacuum coverage, plan, custom area, order, Go to room, the three queue
  changes, Smart Stop). The rest leak structure: parts, due work, shared and
  joined schedules, held rooms, daily limits, room caps.
- One-time cleans and plans are two models. Hold occupied rooms, rotation,
  Smart Stop and Return to dock exist only in plans (`plan-views.ts:861-897`),
  so how a clean behaves depends on how it was started.
- Which setting wins is hidden: a due room schedule silently replaces the
  chosen mode (`rooms-view.ts:330`); "Different per room" is the only hint.
- Robot-wide settings sit inside cleaning screens: Double-pass mopping saves
  immediately (`mop-control.ts`); the daily limit is a 100-option select
  (`rooms-view.ts:437`).
- Plan Edit holds rooms, per-room settings, schedules, areas, order, holds and
  "When a run ends" in one long form.

## Map

- 3D | 2D plus a second Photo | Room colors switch; on phones the second moves
  to the overflow menu (`map-canvas.ts:702`, `map-options.ts:92`). Choosing
  forces 2D and disables 3D with a hover-only reason.
- Trail, Wi-Fi, carpet and vents, room names and appearance each have two
  controls (rail and the "Layers" menu, which also holds Follow, detail, zoom
  and diagnostics).
- Follow and Ride along live only in that menu or the robot's card.
- A tap means inspect on Home, select in Rooms, probe Wi-Fi with that layer on
  and place a viewpoint in Photos, with no visible cue.
- Map key, inspect card and Wi-Fi legend stack in one corner.

## The past

- Cleaning history, Photos, Map history and Map diagnostics are four peers.
  Runs, photos and saved maps never link to each other.
- Map history reads as a storage console: rows of "date, n of N", quota and
  "compressed MiB", two lists of the same saved maps.
- The run list has no day grouping or rooms-done summary; the outcome is a
  long sentence in small text.

## Home Assistant's own screens

- 54 fixed entities per robot, 42 enabled; 30 enabled ones have no category,
  so battery, alerts and charging are buried among timing sensors.
- Four ways to clean rooms (`clean`, `clean_room_sequence`,
  `run_selected_plan`, `vacuum.clean_area`) in one list with developer
  actions.
- 13 Repairs; 3 have a fix flow, and none link to Matic Map. The device page
  has no link to Matic Map.
- "Smart cleaning", "room schedule" and "cadence" name one idea; "Robot
  schedules" is a different idea with a similar name.

## Look and feel

- Text runs 12 to 14 px with bold everywhere; one title size is used once.
- 59 border declarations: everything is a bordered box; elevation is unused.
- No motion: sheets, dialogs and toasts snap into place.
- Five chip variants, three or four switch rows, two dialog systems, three
  select styles and about eight bespoke rows beside `.ms-row`.
- About ten normal-state strings run 170 to 220 characters.

## Keep

- One state machine behind the primary action, with outcome labels ("Clean 3
  rooms") and a disabled reason that links to the room to fix.
- Stop in every surface, one tap, never confirmed.
- The single status truth (`statusCopy`) shared by strip, sheet and screen
  readers.
- Preview before commit: next-run rooms, effective settings, "then back to
  the dock".
- Honest run outcomes ("Not reported" rather than a guess) and archive safety
  (confirm dialogs that name what's deleted, 24-hour restore).
- The inspect model, gesture engine, per-robot view memory and the Wi-Fi
  layer's color-blind-safe bands with measured-or-estimated readouts.
- Theme-first tokens, forced colors, reduced motion, RTL, live regions,
  focus return and draft protection on every exit.
- Entity hygiene (translation keys, config category, enum sensors), the copy
  style vocabulary and the single Cleaning run event behind triggers,
  Logbook and blueprints.
