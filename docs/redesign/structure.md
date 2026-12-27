# Structure

[Redesign](README.md) · [Cleaning](cleaning.md) · [Map](map.md) ·
[Activity](activity.md)

## Four spaces

| Space | Answers | Holds |
| --- | --- | --- |
| **Home** | What is the robot doing, and what should it do now? | The live map, the Now bar, the Clean bar, shortcuts, the next scheduled run, an interrupted clean when relevant. While a clean is under way, the clean takes the Clean bar's place: the robot's progress, the run's confirmed rooms and the live queue. |
| **Plans** | What repeats? | Plans, custom areas, their rules. Each plan opens to its next run. |
| **Photos** | What can I see? | Gallery, camera, photo trips, saved spots and privacy. Tap the map to choose a spot, then turn the camera. |
| **Activity** | What happened in my home? | One list of cleans and photos by day, for the home or one room. Each clean opens a page with its trail on the map. |

Home Assistant owns sidebar navigation. When its sidebar is hidden, the
**Matic Map** title has a chevron and opens the Home Assistant drawer. The
title stays plain when the sidebar is visible, the host provides its own
sidebar, Full map is active or kiosk mode is on. The gear opens robot settings, including
cleaning defaults, map storage, photo privacy, Wi-Fi survey, map details and
setup links. Its accessible name identifies the selected robot. In homes with
more than one robot, the name also appears beside the gear. Robot settings belong to
no space, so no tab is highlighted while they are open; Back returns to where they were opened.

The ten current workflows map onto these: `none`, `rooms` and the live queue
→ Home; `plans`, `plan`, `areas`, `draw`, `areaReview` → Plans; `photos` → Photos;
`runs`, `history` and comparison → Activity; `support` and the archive's
storage tools → robot settings.

## Layout

**Phone, narrow and short screens.** The map fills the screen. One sheet
with three detents:

- **Peek** (always visible): the Now bar. It is never hidden, so Stop is
  always one tap away.
- **Half**: the current space's summary (Home: Clean bar, shortcuts, next
  run; while cleaning: the queue).
- **Full**: lists and forms.

A three-item tab bar (Home, Plans, Activity) sits at the bottom of the sheet
at half and full, where a thumb rests. Picking a room on the map collapses the
sheet to half so the map stays in view.

**Tablet, desktop and a phone on its side (≥ 1024 px, landscape ≥ 768 px, or
≥ 640 px when under 480 px tall).** Map on the left, a 380 px inspector (320 px
under 1024 px) on the right with the Now bar at its top and the spaces under it.
Detail views push within the inspector; the map stays.

**Full map** hides the header and the inspector or sheet, and keeps the Now bar
as a floating pill with Stop and the one way out.

## The Now bar

One line of status, one optional detail and at most two buttons, always in
the same place:

| Robot | Status | Detail | Buttons |
| --- | --- | --- | --- |
| Docked, idle | Docked | 92% · on Home, a line under it for the last clean | none |
| Cleaning | Cleaning Kitchen | 3 of 6 rooms · 24 min left | Pause, Stop |
| Paused | Paused in Kitchen | Resumes where it stopped | Resume, Stop |
| Returning | Returning to the dock | Low battery | Stop |
| Full bag | Bag is full | Paused: Replace the bag and close the lid. Then press Resume. Stopped off the dock: Replace the bag and close the lid. | Resume; Send to dock |
| Missing bag | Bag not detected | Insert the bag fully and close the lid. | as for a full bag |
| Unidentified robot error | Robot needs help | Check for alerts in the Matic app. | none |
| Robot offline with map | Robot offline | Showing the last map. Check power and Wi-Fi. | none |
| Robot offline without map | Robot offline | Check the robot’s power and Wi-Fi. | none |
| Home Assistant disconnected or starting | Reconnecting to Home Assistant | Last known map · read only (when available) | none |

Status comes from the existing `statusCopy` truth model; the bar only lays
it out. While the robot needs help, Home keeps its ways to clean in place,
held, and only the status says why. Tapping the bar opens what explains it: the queue while cleaning, the
run detail after a clean. What the robot is doing now stays on the first line, and how the last clean ended is only ever on the line named **Last clean**. Bag alerts show the fix directly and clear when the robot recovers. Pause and Resume are new
in the panel (the vacuum entity already supports them).

## The primary action

Keep one state machine (`selectGlobalPrimaryAction`); change what it governs:

- The Now bar owns Stop, Pause and Resume. No screen replaces its own action
  with Stop any more.
- Each space owns at most one primary button, labeled with its outcome:
  "Clean 3 rooms", "Run Daily clean", "Save plan".
- A blocked action shows one reason under the button and, when a room
  causes it, a link to that room. Blocked choices are removed from view
  rather than disabled when the household can't act on them (for example,
  editing controls for someone without access).

## Navigation

- Tabs switch spaces and keep each space's place.
- Every page inside a space has one way back: an arrow to the left of its title,
  named for where it goes ("Back to Plans"). No page adds a Cancel or Close
  beside it. Plans has one such page, Schedules, and each schedule opens a
  page inside that, or straight from its plan. The arrow, Esc and browser Back follow one rule: return to the
  parent; if a draft has unsaved changes, ask once. The space's own tab goes
  to the space's first page. **Unsaved changes** offers **Keep editing**, **Discard** and, when available, **Save**.
- A plan's **Edit** opens on its rooms at half height, so the map shows what is
  chosen. Its name and rules are one row under them.
- The plan editor's footer holds **Save**.
- A clean that starts from its own page opens Home, where the clean is shown.
- A saved map is a detail of Activity. Leaving it always returns the map to
  live; there's no separate global "saved map mode".
- Deep links: `#home`, `#plans/{id}`, `#activity/{run id}`, `#room/{id}`, `#robot/{entry id}`.
  Repairs, the device page and the dashboard card use them.

## Empty, offline and access states

Each space has one empty state with a single action: no robot → **Open Matic settings** to add a robot or check its connection; a failed map request → **Try again**;
no plans → Create a plan; no activity → "Cleans, photo trips, and saved maps will appear here."
When a ready floor has no named rooms, Home offers **Clean an area** and, when the last clean can run again, **Repeat last clean** with its rooms. **Choose rooms** and **Clean everything** return when named rooms arrive.

A page without a last map says **Your map will appear here** while Home Assistant is away or starts. Once the floor is verified, **Loading the current map** appears until the first live map arrives. An active clean keeps its Pause and Stop controls.

While locating, Home shows whether the robot is confirming the floor or checking the live map. If verification lasts eight seconds after the Home tools load, **Check map again** becomes available. Switching robots resets that wait.

When Home can display the map but cannot verify it, **Check map again** refreshes its status without starting a clean. The map controls remain available. Cleaning shortcuts return when the map is verified and the robot is ready.

If the live map fails to load while the robot is idle and no saved map is available, Home replaces cleaning shortcuts with **Try again**. A transient read failure can also recover automatically. An active clean retains its Stop control.

While reconnecting to Home Assistant, Home keeps the last known map read-only. If the robot is still offline after Home Assistant reconnects, Home switches to the robot’s connection status.

When the robot is offline, Home shows the last known map if available. It hides cleaning controls until the robot reconnects. The panel fits the connection message so the map and tabs stay visible.
