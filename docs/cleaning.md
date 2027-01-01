# Cleaning with Matic Map

[Make an away plan](features.md) · [Schedules](schedules.md) · [Automations](automation.md)

<a id="map-studio"></a>

## Matic Map

Open [Matic Map](map.md) from the sidebar or choose **Visit** on the
robot’s device page. Administrators can choose rooms, draw areas and edit plans.
**Run** starts a clean. Tap a plan’s name to inspect it first.

## One-time cleaning

| On Home | What happens |
| --- | --- |
| **Choose rooms** | Tap rooms on the map or in the list. Check the order above the start button. |
| **Clean an area** | Pick a saved outline or draw around a spill. Review it and choose **Clean once**. |
| **Clean everything** | Start the whole floor with the robot’s defaults, shared routines and daily limits. |
| **Repeat last clean** | Choose from the last five cleans. Tap outside to cancel. |

In **Choose rooms**, use **Cleaning settings** for the selection or open one
room to adjust it. Coverage affects vacuuming. **Double-pass mopping** is a
robot-wide setting. Check [what’s due](room-schedules.md#one-time-room-cleans)
before starting. **Save as plan** copies your choices and Smart Stop settings
into a draft. It leaves out extra work due only on this clean.

For Home Assistant Areas, match a unique room name or alias. Set other matches
in the vacuum’s cleaning-area settings.

## Saved plans

1. Open **Plans > Create a plan**. Name the plan and choose rooms or
   [custom areas](#custom-areas). New rooms use **Robot settings > Cleaning defaults**.
2. Open a room to set its mode, coverage and [cleaning routine](room-schedules.md).
   For a room that should always stay quiet, turn on **Tiptoe**. Elsewhere
   the robot follows quiet hours. One-time cleans and custom areas use no
   room-specific Tiptoe setting.
3. Under **Rules**, choose **Smart Order** or **Saved order**. For saved order,
   drag a row or tap its number to move it. New plans return to the dock by default.
4. Choose **Save**. Open the plan by name, then **Next run** to preview it.

<a id="run-and-edit"></a>

In an existing plan, **Name and rules > Plan enabled** controls all starts,
including automations and [plan buttons](entities.md#plan-and-area-buttons).
Use **Pause** for a clean already in progress. Choose **Save** after editing
or **Done** if nothing changed. **More actions** lets you duplicate or delete
the plan. **Reconnect** keeps the room’s settings but resets its
cleaning routine count when you save.

<a id="how-a-plan-runs"></a>

### How a plan runs

Consecutive rooms run together with their own settings. Each custom area runs
separately and usually sends the robot back to the dock. Put areas last to
reduce trips. Kitchen, Hall, Rug takes two parts. Kitchen, Rug, Hall takes three.
The robot may still dock to recharge or refill.

Each room and area gets a [result](native-cleaning-results.md). **Plan finished**
fires once after the last part. See [restart recovery](restart-recovery.md)
if Home Assistant restarts mid-clean.

<a id="intelligent-rotation"></a>

### Smart Order

The longest-waiting rooms and areas go first. Saved order breaks ties.
Starting a room moves it behind those still waiting, even if you stop early.
Cleans from the Matic app count too. **Last cleaned** requires confirmed work.

To reset Smart Order, open **Settings > Devices & services > Matic (Unofficial) > Configure**.

<a id="occupied-rooms"></a>

### Occupied rooms

Turn on **Skip occupied rooms**. Open a room and choose **Automatic** to use
all enabled occupancy and presence sensors in its Home Assistant area, or
pick a single sensor for this room and plan. Choosing **Automatic** again
clears that choice when you save.

- The plan checks once at the start. Any selected sensor that’s on holds
  the room. An unknown or unavailable sensor won’t hold it. Someone entering
  later won’t stop the robot.
- **Skipped for now** explains each hold. The room keeps its place, gets no
  result and sends a [Room held event](automation-events.md). Custom areas
  still run. If nothing can run, the plan won’t start.

### Stopping a plan

**Smart Stop** is off by default for every room and area. Turn it on in **Plans >
your plan > Rooms** or set it for one clean in **Choose rooms**. **Stop** in
the [Now bar](map.md#now-bar) and [Stop cleaning](actions.md#stopping-a-plan)
in automations use the same rules. The Matic app and robot buttons work independently.

| Setting | When you stop |
| --- | --- |
| Off | Dock immediately. |
| Room, 50% (default when on) | Finish a typical ten-minute room if five active minutes have passed. Otherwise dock immediately. |
| Room, 0% | Always finish, even without an estimate. |
| Room, 1–100% | Finish once the chosen share of estimated cleaning time has elapsed. With no estimate, dock immediately. |
| Custom area, on | Finish this area, then dock. |

Home Assistant checks elapsed time once, when you stop. Pauses don’t count.
Floor coverage doesn’t affect it. [How estimates work](native-cleaning-results.md#durations-and-estimates) No further rooms
start. If paused, **Resume** finishes the selected room or area. Choose
**Stop now and dock** to leave immediately, before the robot starts checking
the result or returning.

## Custom areas

1. In **Plans > Custom areas > New area**, place corners with **Points**
   or brush with **Paint** and **Erase**. **Move map** pans without drawing.
   An outline can cross rooms.
2. Choose **Name and save**, set the mode and coverage, then **Save area**.
3. Open the area to clean it, redraw it or add a Home shortcut. To delete,
   choose **More actions > Delete area** and check which plans use it.

A plan can include up to 100 custom areas. The robot’s **Custom cleaning area**
entity and [automations](automation.md#custom-areas) can use a saved name.
Coordinates stay in Home Assistant.

If **Map changed** appears, check the outline and choose **Confirm area on
current map** or **Redraw**. Neither starts cleaning. If the map can no longer
place the area, you must redraw it.

## Home shortcuts

New plans and areas appear on Home. Toggle **Show on Home** to hide one.
Use the dotted handle beside **Shortcuts**, then drag or use the arrows.
Each move saves immediately for you and this robot. Choose **Done** to exit.
