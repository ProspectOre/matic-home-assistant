# Activity

[Redesign](README.md) · [Structure](structure.md) · [Map](map.md)

One answer to "what happened in my home?" Cleaning history, Photos, Map
history and comparison become one timeline. Storage tools move to robot
settings.

## The timeline

Grouped by day, newest first. Filters: All, Cleans, Photos, Maps, plus a room
and day filter. The room card opens the matching room directly.

```
Today
  Daily clean           7 of 8 rooms · 52 min        ●○
  Stopped: low battery · Office not reached
  Photo tour            6 photos          [▢][▢][▢]
Yesterday
  Kitchen               Clean again · 14 min         ●
  Map updated           Living room changed
```

| Item | Line 1 | Line 2 | Opens | Tag |
| --- | --- | --- | --- | --- |
| Clean | Plan name, or the rooms | Rooms done of total, duration; the ending only when it wasn't a normal finish. The robot's small map of the clean at the end of the row | Run detail | panel (run history) |
| Photo check or photo | Album name, count | Up to three thumbnails | The album | panel (photo gallery) |
| Map change | "Map updated" | Rooms whose cells changed, when both maps contain verified coverage and stable room identity; otherwise the difference stays unknown | Saved map | panel |

Clean items started in the Matic app or by a Matic app schedule are shown the
same way, with "Started in the Matic app" in the detail.

## Run detail

```
Daily clean · Today 9:02–9:54                  [Clean again]
Stopped: low battery
✓ Hallway  ✓ Kitchen  ✓ Living room  … ✕ Office (not reached)
[ map: that clean's trail, rooms colored by outcome ]
◀ 9:02 ───────●──────── 9:54 ▶   (step through the trail)
Photos from this clean  [▢][▢]
```

- **Clean again** repeats this clean (`redo_last_clean` when it is the last
  one; otherwise the same rooms and settings with `matic_robot.clean`).
  "Clean the missed rooms" appears when rooms weren't reached. **panel**.
- A Smart Stop ending names the room or custom area that finished, as in
  "Smart Stop finished Kitchen, then docked." Older run records without a
  target keep the existing room-only wording. On 2026-12-01, the owner decided
  Smart Stop is set per room or custom area in each plan; the plan-level switch
  goes away. This supersedes both earlier drafts recorded in
  [PRO-229](https://linear.app/prospectore/issue/PRO-229/smart-stop-per-room-and-custom-area-in-each-plan).
- The map draws a past trail only for the clean that is open. Closing it, or
  opening another, takes the trail away.
- A clean that stopped short says how, with the rooms done. Home Assistant
  knows it was asked to stop, not by whom, so the line is "Stopped from Home
  Assistant" and never names a person.
- The trail uses the run's stored trail and the existing Earlier and Later
  stepping, as a scrubber. **panel**.
- "Photos from this clean" are photos taken between its start and end,
  labeled by time, not claimed as part of it. **panel**.
- The map is the robot's picture of that clean when it still has one
  (today's "map of each clean"), else the current map with a note.

## Saved maps

Select a date to see a read-only map without the robot’s live position.
Home Assistant rotates older versions automatically. Viewing a saved map leaves the live map unchanged.
Comparison is limited to diagnostics.

## Photos

Choose the **Photos** tab for the full gallery. In **Activity**, the **Photos** filter
shows photo events in the timeline. Tap a thumbnail to open that photo.
The gallery groups
photos by check, with separate single photos. Filter by room, viewpoint or star.
Open a photo to swipe through the set, star it, download it or compare it
with the most recent earlier photo of the same place.

Administrators can take a photo, set up a check and edit privacy here.
See [Photo checks](../photo-tours.md) for room restrictions and optional AI analysis.

## Robot settings: Map history

Administrators can turn **Save map history** on or off. Turning it off pauses capture and age-based expiry. **Keep history for** offers 7, 30 or 90 days from capture. New installations default to 30 days. Existing installations keep capacity-based rotation until a duration is chosen. Shortening the duration can expire older automatic versions immediately. Previously protected versions stay protected. History holds up to 12 maps or 48 MiB across all floors. Older automatic versions rotate out as space fills up.

## Map details

The first line reports the live map’s status. **Copy summary** copies the
readings grouped under **Technical details**, including zero failure counts and the absence of a blocker. The screen hides these routine results. If clipboard access fails,
the summary appears with its text selected for manual copying. The summary reports Home Assistant and robot connectivity separately. If Home Assistant disconnects, the robot’s connection is unknown.

## Empty and limited states

- When Activity is empty, it says “Cleans, photo checks, and saved maps will appear here.”
- Photos off: the Photos filter explains how to turn them on, in robot
  settings, instead of telling the household to press a button that isn't
  there.
- Not an administrator: Activity shows cleans and photos the household can
  see; storage and comparison are hidden rather than offered with "Retry
  access".
