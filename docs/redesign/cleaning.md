# Cleaning

[Redesign](README.md) · [Structure](structure.md) · [Map](map.md)

Tags: **panel** (frontend only), **backend** (new field or read from data the
integration has), **robot** (needs new robot evidence).

## The Clean bar (Home, idle)

| Button | Does | Tag |
| --- | --- | --- |
| **Clean everything** | Previews and cleans the rooms on the robot's floor with the robot's default cleaning mode and coverage. Room schedules and daily limits apply. | panel |
| **Choose rooms** | Switches the map to 2D room colors and starts a selection. | panel |
| **Clean an area** | Opens the drawing tools on the current floor. Review the spot and choose **Clean once** to start. | panel |
| **Repeat** | Opens a list of up to five recent cleans. Check the rooms and date before choosing a clean. | panel |

Tap a plan shortcut to edit its settings. Only **Run** starts the plan.
If shortcuts fail to load, retry in settings without losing changes.

Home shows the next future clean from the Matic app calendar. An interrupted
clean can appear in the status bar when there is no more urgent alert.
Open Activity for routine results.

## Choosing rooms

Tap rooms on the map or in the list. On a phone, the open sheet replaces the map’s “Choosing rooms · Done” control with a single Back button. Collapsing the sheet brings Done back. The open picker hides routine battery status while keeping alerts and active controls visible.

Floors with eight or more rooms offer **Find a room**. Search leaves the selection intact and hides bulk actions so they cannot change hidden rooms. **Selected** shows the chosen rooms in selection order. Tap it again to return to the full floor, or type to search all rooms. **Select all** preserves the order of existing selections and appends the remaining rooms.

The sheet shows the composer:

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
  mode and vacuum coverage for the whole clean. **Customize a room** opens the chosen room’s settings. With one room selected, the button opens it directly. Each override appears on its room row.
- **What wins** is shown, not implied: when a room schedule makes a room mop
  this time, its row says "Mop due" and the setting sheet says "Also mopping Kitchen."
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
- The panel shows the robot's own queue when available. Otherwise it shows
  the current room and the planned rooms it can identify. See
  [queue changes](../queue-changes.md) for the confirmation and recovery behavior.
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

Open a room’s settings to schedule mopping or change vacuum coverage every
few completed cleans. Each row shows when the work is due. Turning off a switch clears
only that row, including its next-clean override. Save the plan to apply changes.
Schedules count cleans across plans by default. Choose **Which cleans count?** to count
only this plan, or use the room menu to reset progress.

Drawing an area from Plans or a room card moves through Draw and Review. Review
shows the circles the robot can clean, approximate size and the map rooms they touch.

## Robot settings, not cleaning settings

Default cleaning mode and coverage, Double-pass mopping, Wi-Fi survey and
photo privacy live in robot settings. Double-pass mopping applies to every mop run on the selected robot. [Settings](settings.md) lists where each
setting lives.
