# Matic for Home Assistant

A person opening Matic Map for the first time should know which robot and
floor they are looking at, what the robot is doing and what a tap will do.
Someone who cleans the same rooms every day should be able to start a saved
plan from Home. Neither task should require learning the robot's protocol.

Use the [Home Assistant design guide](https://contributors.home-assistant.io/design/)
and [WCAG 2.2 AA](https://www.w3.org/TR/WCAG22/).
The [map guide](docs/map.md) describes the controls people use.

## One map, four tabs

- Keep the same map mounted while navigating. Keep its orientation when
  choosing rooms or changing tabs. Start on the whole floor and respect the
  saved view. Give every gesture a button, list or form alternative.
- Home is for now. Keep the robot's state and the controls for an active
  clean together. A one-time clean needs no plan. Let people check their
  selection in a list before starting. Keep advanced rules in the editor.
- Plans is for reusable cleans, schedules and custom areas. A row opens the
  editor. Run starts the plan. Keep the two targets distinct and name the
  plan in the accessible label. Show what the next run will skip and why.
  Keep the order of rooms separate from how often to mop or change vacuum
  coverage. Make it clear when changing one room also affects other plans.
- Photos separates capturing from the current spot from sending the robot
  somewhere. Make privacy controls available before the first trip.
- Activity shows recorded results. Keep dates, floor and gaps in the record
  visible. Never place a live robot on a historical map.
- A household member without administrator access sees only the controls
  and information they have permission to use. Check the
  [access rules](docs/privacy.md) before adding a shortcut.

## Layout and input

Use the available panel size, including the space Home Assistant leaves
beside its sidebar. Use a side panel when there is room, otherwise a sheet
over the map. Keep the map useful while choosing a room, with a reversible
full-map view. Preserve safe areas, logical reading order and focus on return.

Let labels grow and wrap. At large text sizes, let the panel scroll before
the room list or editor loses usable height. Keep Stop reachable throughout
a clean. Check the actual hit area after scrolling, including with a keyboard.
A control hidden behind a fixed header or outside a clipped sheet fails
even if it has a name in the accessibility tree.

Use Home Assistant forms for setup and options. On the map use the shared
[native controls](frontend/map-studio-v4/controls.ts) and visible focus rings.
Give icon buttons a name and toggles a state. Support right-to-left languages
and isolate user names from surrounding punctuation. Make focus follow the
task and return to its launcher. Keep the keyboard and touch paths equivalent.

## Appearance

[Design tokens](frontend/map-studio-v4/tokens.ts) own the type scale, spacing,
control sizes, shapes, motion and color roles. Inherit Home Assistant's font,
surfaces and colors. Use the title for the current task, body for actions and
meta text for supporting detail. Group related rows on one surface with
spacing between groups. Reserve the primary fill for the main action.

Use [theme contrast checks](frontend/map-studio-v4/theme-probe.ts) for
controls over each surface. Pair color with words, icons or selection marks.
Honor forced colors and reduced motion. Motion should show where a panel went
or what changed, and never be required to understand a result.

## Feedback

Follow [copy style](docs/copy-style.md). Use the same action name in setup,
the panel, the dashboard card, translations and guides. Distinguish waiting,
no results, no access and a failed read. Explain the next step where the
person can take it. Never show a successful result for a command that is
still waiting for the robot.

A start button names what will run and acts on the first press. Opening
a plan, checking a route or restoring an edit must never start the robot.
Keep Smart Stop specific to each room or custom area. Show the target the
robot will finish and offer immediate docking while that is still possible.

Protect unsaved changes. Name what will be lost before deleting or resetting
it. Stop needs no confirmation. A stale map cannot authorize motion, and a
map failure must not hide Stop for an identified, connected robot.

## Verification

Use the [interface stage](docs/testing.md#interface-stage) with a synthetic
home. Check light and dark themes, forced colors, reduced motion, large text,
portrait and landscape, keyboard navigation and screen-reader output.
[Small screens](tests/browser/map_studio_v4_small_screens.spec.mjs) and
[Home Assistant themes](tests/browser/map_studio_v4_home_assistant_page.spec.mjs)
cover layout and contrast. Exercise workflows in the
[Home Assistant harness](docs/e2e-harness.md) as well. Browser emulation and
accessibility snapshots leave real-device and screen-reader acceptance open.
