# Activity

[Redesign](README.md) · [Structure](structure.md) · [Map](map.md)

One answer to "what happened in my home?" A short list of cleans and photo
trips; each clean opens on a page of its own.

## The list

```
5 cleans in the last 7 days · 3 hr 10 min
[ All rooms         v]        [Map history]

Today
[map] Daily clean                 9:02 AM · 52 min
      Kitchen, Hallway + 6
      Low battery · 7 of 8 rooms
      Photo trip                 6 photos [▢][▢][▢]
Yesterday
[map] Kitchen                     4:10 PM · 14 min
```

- Days run newest first. One filter: a room, when there is more than one.
- A clean's row is its name, its time, its rooms and the robot's small map.
  How it ended shows only when it wasn't a normal finish.
- A photo trip's row shows up to three thumbnails and opens its photos.
- Saved maps are not events, so they stay out of the list. **Map history**
  opens them.
- Cleans started in the Matic app or by its schedules look the same.

## A clean's page

```
<  Daily clean
   Today, 9:02 AM · 52 min
   Low battery · 7 of 8 rooms

(play) ───────●────────
       9:31 AM · Kitchen

Hallway                    ✓ Done
Office                Not reached
Photos from the same time  [▢][▢]
```

- The page replaces the list. Its back arrow, Escape and the browser's Back
  return to the list with the same row focused; the **Activity** tab goes to
  the list too.
- The trail is read and drawn when the page opens. No button asks for it.
- **The trail ends at the robot.** While the slider moves or the replay plays,
  the map draws the live map's robot where it was, facing as it did (owner, 2026-12-25),
  and colours the path up to it. A stretch keeps its colour, and the
  slider's track is the same timeline ([colors](visual-system.md)). The path still to come is a faint grey underneath
  (owner, 2026-12-25). On opening, the robot is at the
  end and the whole trail shows.
- Play steps through recorded points at an even pace, for 6 to 30 seconds. It
  never invents a position between two points. A gap in the record stays a gap.
- A clean under way has no player: the live map already draws it.
- A trail recorded on another map is drawn alone, and on the saved map when
  one is kept. The map draws a past trail only while its clean is open; leaving
  the page brings the live trail back if it was on.
- A Smart Stop ending names the room or custom area that finished, as in
  "Smart Stop finished Kitchen, then docked." Older run records without a
  target keep the existing room-only wording. On 2026-12-01, the owner decided
  Smart Stop is set per room or custom area in each plan; the plan-level switch
  goes away. This supersedes both earlier drafts recorded in
  [PRO-229](https://linear.app/prospectore/issue/PRO-229/smart-stop-per-room-and-custom-area-in-each-plan).
- A clean that stopped short says how, with the rooms done. Home Assistant
  knows it was asked to stop, not by whom, so the line is "Stopped from Home
  Assistant" and never names a person.
- "Photos from the same time" are photos taken between its start and end, not
  claimed as part of it.
- The robot's own picture of the clean opens its coverage when the robot still
  has it.

## Saved maps

Select a date to see a read-only map without the robot’s live position.
Home Assistant rotates older versions automatically. Viewing a saved map leaves the live map unchanged.
Comparison is limited to diagnostics.

## Photos

Choose the **Photos** tab for the full gallery. In **Activity**, tap a photo
trip to open its photos.
The gallery groups
photos by trip, with separate single photos. Filter by room, spot or star.
Open a photo to swipe through the set, star it, download it or compare it
with the most recent earlier photo of the same place.

Administrators can take a photo, choose a spot and edit privacy here.
See [Photo trips](../photo-tours.md) for room restrictions and optional AI analysis.

## Robot settings: Map history

Administrators can turn **Save map history** on or off. Turning it off pauses capture and age-based expiry. **Keep history for** offers 7, 30 or 90 days from capture. New installations default to 30 days. Existing installations keep capacity-based rotation until a duration is chosen. Shortening the duration can expire older automatic versions immediately. Previously protected versions stay protected. History holds up to 12 maps or 48 MiB across all floors. Older automatic versions rotate out as space fills up.

## Map details

The first line reports the live map’s status. **Copy summary** copies the
readings grouped under **Technical details**, including zero failure counts and the absence of a blocker. The screen hides these routine results. If clipboard access fails,
the summary appears with its text selected for manual copying. The summary reports Home Assistant and robot connectivity separately. If Home Assistant disconnects, the robot’s connection is unknown.

## Empty and limited states

- When Activity is empty, it says “Cleans and photo trips will appear here.”
- Not an administrator: Activity shows cleans and photos the household can
  see; storage and comparison are hidden rather than offered with "Retry
  access".
