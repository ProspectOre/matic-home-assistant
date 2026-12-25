# Cleaning

[Redesign](README.md) · [Structure](structure.md) · [Map](map.md)

Tags: **panel** (frontend only), **backend** (new field or read from data the
integration has), **robot** (needs new robot evidence).

## The Clean bar (Home, idle)

| Button | Does | Tag |
| --- | --- | --- |
| **Clean everything** | Previews and cleans the rooms on the robot's floor with the robot's default cleaning mode and coverage. Shared frequency rules and daily limits apply. It does the same without a current map on the page, while Home Assistant still confirms the robot's floor. | panel |
| **Choose rooms** | Starts a selection on the map as it is. Chosen rooms turn the accent color. | panel |
| **Clean an area** | Opens the saved custom areas, or the drawing tools when there are none. Review the area, then choose **Clean once**, or name it and choose **Save area**. | panel |
| **Repeat last clean** | Names the last clean's rooms, then opens a list of up to five recent cleans. Check the rooms and date before choosing a clean. | panel |

Tap a plan shortcut to edit its settings. Only **Run** starts the plan.
If shortcuts fail to load, retry in settings without losing changes.

Home shows the next future clean from the Matic app calendar. An interrupted
clean can appear in the status bar when there is no more urgent alert.
Open Activity for routine results.

## Choosing rooms

Tap rooms on the map or in the list. **Clean** stays at the bottom, also when a phone's sheet is collapsed; the arrow beside the title goes back. The open picker hides routine battery status while keeping alerts and active controls visible.

Floors with eight or more rooms offer **Find a room**. Search leaves the selection intact and hides bulk actions so they cannot change hidden rooms. **Selected** shows the chosen rooms in selection order. Tap it again to return to the full floor, or type to search all rooms. **Select all** preserves the order of existing selections and appends the remaining rooms.

The sheet shows the composer:

```
Cleaning settings      Vacuum · Optimal       ›
3 rooms                   Clear    Save as plan
Kitchen  · Mop due                            ×
Living room                                   ×
Office                                        ×
Kitchen, Living room, Office, then back to the dock
[               Clean 3 rooms                 ]
```

- **Cleaning settings** is one row ("Vacuum · Optimal"), starting from the robot's
  default cleaning mode and coverage. It opens a small sheet with cleaning
  mode and vacuum coverage for the whole clean. To change just one room, expand its row in the selected rooms list. Each override appears on its room row.
- **What wins** is shown, not implied: when a room schedule makes a room mop
  this time, its row says "Mop due" and the setting sheet says "Also mopping Kitchen."
- **Save as plan** opens a new draft with the selected rooms in order, including
  their cleaning modes, vacuum coverage and Smart Stop settings. It copies the
  chosen settings, not extra work due today. Name the plan and save it, or
  go back and discard the draft to return to the same room selection.
- Open **Rooms** to see shared cleaning settings once or compare different settings
  beside each room. Tap an unselected room to add it. On floors with eight or
  more rooms, **Find a room** filters the list without changing the cleaning order.

## Room card

Tapping a room on the 3D overview opens its card (in every view, outside choosing):

```
Kitchen                                   ×
Cleaned yesterday · Mop due
[ Clean ]  [ Go to this spot ]  [ Photos ]  [ Activity ]
```

Clean uses the robot's default cleaning mode and coverage. Go to this spot drives to the tapped point without cleaning; a card opened from a link offers Go to room.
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
- One menu is open at a time, under its row. The list and the title never say
  the same thing twice: a single-room clean is a list of one.
- The panel shows the robot's own queue when available. Otherwise it says the
  order is unknown and keeps the finished rooms. See
  [queue changes](../queue-changes.md) for the confirmation and recovery behavior.
- In a mixed plan, when the robot is cleaning a custom area, the list names
  that area as the current item. A clean of a custom area started outside a plan
  is named in the status and has no list.
- When the current room or custom area has Smart Stop on, the Now bar button
  offers "Finish after this room" or "Finish after this area"; otherwise Stop
  docks at once. Custom areas have no progress percentage.
- Go to room, Stay put and Send to sink live in the Now bar's overflow while
  idle or cleaning.

The integration saves each room’s switch and percent, and each custom area’s
switch, with that plan. It keeps a copy for the run when the run starts.
On Stop, off entries dock without reading progress. A room with Smart Stop on
finishes at or above its threshold. Lower or unknown progress sends Matic
to the dock immediately unless the threshold is 0% (always finish).
An enabled area finishes before docking. No further entries start. The run keeps the frozen switch and room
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
3. **Skip occupied rooms** appears for plans with rooms. Turn it on to see each room’s sensors.
4. **Show on Home** changes your personal shortcut immediately for a saved plan.

**Cleaning routine** offers **Shared across plans** and **This plan only**.
Turn both intervals off for the same clean every time. [Which cleans count?](../room-schedules.md#which-cleans-count)
explains shared progress, manual starts and the Matic app.

Drawing an area from Plans or a room card moves through Draw and Review. Review
shows the circles the robot can clean, approximate size and the map rooms they touch.

## Robot settings, not cleaning settings

Default cleaning mode and coverage, Double-pass mopping, Wi-Fi survey and
photo privacy live in robot settings. Double-pass mopping applies to every mop run on the selected robot. [Settings](settings.md) lists where each
setting lives.
