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
| Clean | Plan name, or the rooms | Rooms done of total, duration; the ending only when it wasn't a normal finish | Run detail | panel (run history) |
| Photo tour or photo | Album name, count | Up to three thumbnails | The album | panel (photo gallery) |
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
- The trail uses the run's stored trail and the existing Earlier and Later
  stepping, as a scrubber. **panel**.
- "Photos from this clean" are photos taken between its start and end,
  labeled by time, not claimed as part of it. **panel**.
- The map is the robot's picture of that clean when it still has one
  (today's "map of each clean"), else the current map with a note.

## Saved maps

A saved map opens dated and read-only, with no robot. Its actions:

- **Compare with now** asks Home Assistant to save the current floor before opening the comparison. The selected saved map stays available
  during capture and catalog readback. If it is the only map that could make room,
  the capture stops and the original stays saved.
  Administrators can do this with automatic saving paused. An identical map keeps its original
  date. If the selected map already matches, Activity says so. If saving fails, the existing comparison stays open.
- **Compare with…** opens another saved date. Both dates appear above the maps, which share a camera and a reveal slider.
  Room changes use the robot’s stable room IDs and the cells observed in both maps.
  A room is added or removed only when the opposite map accounts for every planning room. Earlier maps and maps with missing room outlines leave that change unknown.
  An incomplete outline, an unverified floor match or missing survey coverage leaves the result **Unknown**.
- **Keep** (protects it from automatic removal) and **Delete** (to Recently
  deleted, restorable for 24 hours).

## Photos

In Activity, choose Photos and then **Open Photos**. The gallery groups
photos by tour, with separate single photos. Filter by room, viewpoint or star.
Open a photo to swipe through the set, star it, download it or compare it
with the most recent earlier photo of the same place.

Administrators can take a photo, set up a tour and edit privacy here.
See [Photo tours](../photo-tours.md) for room restrictions and optional AI analysis.

## Robot settings: Maps and storage

Moved from Map history:

- Storage use as one sentence and a bar ("9 of 12 saved maps · 31 of 48 MiB").
- Automatic saving: on or paused.
- Recently deleted (24 hours), Export maps, Import maps.

Engineering units ("compressed MiB") and per-record internals stay in the
diagnostics download. Map details (today's Map diagnostics) is a list of
plain checks with one verdict at the top ("The map is up to date") and Copy
summary.

## Empty and limited states

- When Activity is empty, it says “Cleans, photo tours, and saved maps will appear here.”
- Photos off: the Photos filter explains how to turn them on, in robot
  settings, instead of telling the household to press a button that isn't
  there.
- Not an administrator: Activity shows cleans and photos the household can
  see; storage and comparison are hidden rather than offered with "Retry
  access".
