# Cleaning

[Redesign](README.md) · [Structure](structure.md) · [Map](map.md)

Tags: **panel** (frontend only), **backend** (new field or read from data the
integration has), **robot** (needs new robot evidence).

## The Clean bar (Home, idle)

Three ways to start, in one row under the Now bar:

| Button | Does | Tag |
| --- | --- | --- |
| **Clean everything** | Cleans every room on the robot's floor with the robot's default cleaning mode and coverage, through the same preview and run as Choose rooms (ruling C-1). | panel |
| **Choose rooms** | Switches the map to 2D room colors and starts a selection. | panel |
| **Repeat** + last clean's summary ("Kitchen + 2 · yesterday") | Sends `redo_last_clean`, like Clean again in the Matic app. Hidden when the robot has no finished clean. | panel |

Shortcuts sit under it as tiles (a plan or custom area with one Run button
each; Run starts it at once). Then one line for the next scheduled run from
`calendar.matic_native_schedules` ("Matic app schedule · Tue 9:00 · 4 rooms") and
one for the last clean's result ("Last clean · 7 of 8 rooms · stopped: low
battery"), which opens its run in Activity. Both are **panel** reads.

## Choosing rooms

Tap rooms on the map or in the list; both toggle the same rooms. A chip at
the top of the map says "Choosing rooms · Done", so the changed meaning of a
tap is visible. The sheet shows the composer:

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
  share the same model, so anything a plan can do (Smart Order,
  Smart Stop, Return to the dock, Hold occupied rooms) can be switched on for one
  clean under "Options". This removes the difference in how a clean ends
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

Clean uses the robot's default cleaning mode and coverage; Go to room drives
there without cleaning.
Photos and Activity open Activity filtered to that room. Last cleaned and due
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
- When the current room or custom area has Smart Stop on, the overflow
  offers "Finish after this room"; otherwise Stop docks at once.
- Go to room, Stay put and Send to sink live in the Now bar's overflow while
  idle or cleaning.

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

1. **Rooms**, chosen on the map or list, with order and per-room settings:
   cleaning mode, vacuum coverage, Smart Stop (on or off, with a percent for
   a room) and the room's daily clean limit, which
   applies in every plan and one-time clean. A row shows what differs.
2. **Cleaning order**: Smart Order or Saved order.
3. **Rules**, each off by default and one line when on: Room schedules ("Mop
   Kitchen every 3 cleans"), Hold occupied rooms ("Uses 2 sensors"), When
   finished ("Back to the dock · Smart Stop in 3 rooms").
4. **On Home**: show this plan as a Home shortcut.

Room schedules keep "Across all plans" as the default. Joining, leaving and
Reset move into the room schedule's own sheet; the plan form shows only the
summary line.

## Robot settings, not cleaning settings

Default cleaning mode and coverage, Double-pass mopping, Wi-Fi survey and
photo privacy live in robot settings. A clean shows them only as effects
("Double-pass mopping is on").

## Where each setting lives

Each setting has one home, read by every surface (owner, 2026-12-01).

| Setting | Set in | Used by |
| --- | --- | --- |
| Cleaning mode, vacuum coverage | Robot default; a plan's room; a one-time clean's sheet | The robot default seeds every new plan room, one-time clean, Clean everything and room card Clean, and every action that omits them |
| Smart Stop | A plan's room (on or off and a percent) or custom area (on or off) | That plan's runs; one-time cleans once they run as unsaved plans |
| Daily clean limit | The room, edited from a plan's room or the composer | Every plan and one-time clean started from Home Assistant |
| Room schedule | The room's schedule sheet (shared) or a plan (this plan only) | Every run that counts toward it |
| Cleaning order, Return to the dock, Hold occupied rooms | The plan | That plan's runs; blueprints run a plan in its own order |
