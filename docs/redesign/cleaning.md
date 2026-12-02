# Cleaning

[Redesign](README.md) · [Structure](structure.md) · [Map](map.md)

Tags: **panel** (frontend only), **backend** (new field or read from data the
integration has), **robot** (needs new robot evidence).

## The Clean bar (Home, idle)

Three ways to start, in one row under the Now bar:

| Button | Does | Tag |
| --- | --- | --- |
| **Clean everything** | Previews and cleans the rooms on the robot's floor with the robot's default cleaning mode and coverage. Room schedules and daily limits apply. | panel |
| **Choose rooms** | Switches the map to 2D room colors and starts a selection. | panel |
| **Repeat** + last clean's summary ("Kitchen + 2 · yesterday") | Sends `redo_last_clean`, like Clean again in the Matic app. Names the latest ended clean with a robot record. Hidden until one is available. | panel |

Shortcuts sit under it as tiles (a plan or custom area with one Run button
each; Run starts it at once). Then one line for the next scheduled run from
`calendar.matic_native_schedules` ("Matic app schedule · Tue 9:00 · Weekday clean") and
one for the last clean's result ("Last clean · 7 of 8 rooms · stopped: low
battery"), which opens its run in Activity. Both are **panel** reads.

## Choosing rooms

Tap rooms on the map or in the list. Select all keeps the chosen rooms in
order and appends the other rooms on this floor. The map shows "Choosing
rooms · Done". Done, Back to Home and browser Back discard the selected rooms
and their individual settings. Switching tabs keeps the draft. The next clean
starts with the whole-clean settings. The composer shows the selection below.

```
3 rooms                                    Clear
Vacuum · Optimal                              ›
Kitchen  · Mop due                            ×
Living room                                   ×
Office                                        ×
[            Clean 3 rooms             ]
Kitchen, Living room, Office, then back to the dock
```

- **Settings** is one row ("Vacuum · Optimal"), starting from the robot's
  default cleaning mode and coverage. It opens a small sheet with cleaning
  mode and vacuum coverage for the whole clean, and "Set per room" to give a
  room its own. A room with its own setting shows it on its row.
- **What wins** is shown, not implied: when a room schedule makes a room mop
  this time, its row says "Mop due" and the setting sheet says "Kitchen's
  room schedule adds mopping this time."
- **Save as plan** sits in the composer's overflow. One-time cleans and plans
  share the same model, so anything a plan can do (Smart Order, Return to
  the dock, Hold occupied rooms, and Smart Stop for each room) can be set for
  one clean under "Options". This removes the difference in how a clean ends
  depending on how it started. **backend**: `matic_robot.clean` takes only
  rooms, cleaning mode, vacuum coverage and `ordered`, so the options need a
  run of an unsaved plan through the plan executor. Until then "Options"
  offers only "Save as plan".

## Room card

Tapping a room on the 3D overview opens its card (and in 2D outside choosing):

```
Kitchen                                   ×
Cleaned yesterday · Mop due
[ Clean ]  [ Go to room ]  [ Photos ]  [ Activity ]
```

Clean uses the robot's default cleaning mode and coverage. Go to room drives there without cleaning.
Slice 6 adds Photos and Activity, each opening Activity filtered to that room. Last cleaned and due
come from run history and the plan preview (**panel**; the per-room "last
cleaned" field is already computed for the disabled per-room sensors, so a
panel read may need a **backend** field).

## While cleaning (the live queue)

The Home sheet becomes the queue:

```
Cleaning Kitchen · 24 min left          [Pause] [Stop]
✓ Hallway                     12 min
● Kitchen                     Interior · 40%     ⋯
  Living room                                    ⋯
  Office                                         ⋯
+ Add a room
```

- Each waiting or current room has a menu: Skip, Clean next, Clean again.
  Finished rooms offer Clean again. "Add a room" is Clean again for a room not
  in this clean (with its setting).
- The changes wait for the robot to confirm, then the list moves. A refused
  change shows its reason on the row, not as a page notice.
- This needs the robot's own queue in the panel. The integration already
  reads it to confirm queue changes (`queue-changes.md`); it's not in
  `backend-contracts.ts` today (**backend**). Until it is, the list shows the
  current room and the plan's remaining rooms for plan runs, and only the
  current room for cleans started elsewhere, with the menus unchanged.
- In a mixed plan, when the robot is cleaning a custom area, the queue names
  that area as the current item and hides room selectors and queue actions.
- When the current room or custom area has Smart Stop on, the Now bar button
  offers "Finish after this room" or "Finish after this area"; otherwise Stop
  docks at once. Custom areas have no progress percentage.
- Go to room, Stay put and Send to sink live in the Now bar's overflow while
  idle or cleaning.

The integration saves each room’s switch and percent, and each custom area’s
switch, with that plan. It keeps a copy for the run when the run starts.
On Stop, off entries dock without reading progress. A room with Smart Stop on
finishes if its estimate meets the threshold or is unavailable; below the
threshold it docks at once. An area with it on finishes before docking and
does not start the next entry. The run keeps the frozen switch and room
threshold, which labels Stop; status follows the reported phase and dock state,
not just service success. Editing the plan affects the next run.

## Plans

The Plans tab lists plans and custom areas:

```
Plans
Daily clean        4 rooms · next: today 9:00       [Run]
Weekend deep       6 rooms · Smart Order            [Run]
Custom areas
Under the table    Vacuum · Quick                   [Clean]
+ New plan   + Draw an area
```

A plan opens to its next run: the rooms in order (numbered only in Saved
order), each room's effective setting and due work, the map highlighting
them, and Run. "Edit" opens a form in four short groups, each closed to a
one-line summary:

1. **Rooms**, chosen on the map or list, with per-room and custom-area settings.
   Smart Stop is off by default; rooms show a percent when on and areas finish
   first. New rooms use robot defaults for mode and vacuum coverage. Room daily
   clean limits apply across plans and one-time cleans. A row shows differences.
2. **Cleaning order**: Smart Order or Saved order.
3. **Rules**, summarized from the saved plan: room schedules, Hold occupied
   rooms and When finished. When finished contains only Return to the dock;
   its summary can include the enabled Smart Stop room and area counts.
4. **On Home**: show this plan as a Home shortcut.

Room schedules keep "Across all plans" as the default; Joining, leaving and
Reset stay in the schedule sheet, while the plan form shows only the summary.

Drawing an area from Plans or a room card moves through Draw and Review. Review
shows the circles the robot can clean, approximate size and the map rooms they touch.

## Robot settings, not cleaning settings

Default cleaning mode and coverage, Double-pass mopping, Wi-Fi survey and
photo privacy live in robot settings. A clean shows them only as effects
("Double-pass mopping is on"). [Settings](settings.md) lists where each
setting lives.
