# Cleaning and maps

[All guides](README.md) · [Matic Map](map.md) · [Automations](automation.md)

Open **Matic Map** in the Home Assistant sidebar to plan, clean and browse maps.

## Saved plans

Open **Plans** > **Create a plan**. Name the plan, then choose rooms on the map or in the list, and
custom areas under them. Tap a chosen room to change its cleaning mode, coverage or schedule.
New rooms use **Cleaning defaults** from **Robot settings**. **Smart Stop** is off by default for each room and custom area. Turn on **Tiptoe** in a room to keep the robot quiet there at any hour; other rooms follow the quiet hours in **Robot settings**, and one-time cleans and custom areas can't use a room's Tiptoe.
Under **Rules**, set the **Cleaning order** to **Smart Order** or **Saved order**. With **Saved order**,
drag a row by its handle or tap its number to choose a position. Select **Save**.
New plans ask the robot to return to the dock after cleaning.

<a id="run-and-edit"></a>
A plan has the same row on **Home** and in **Plans**. **Run** starts it. Tap the rest of the row to edit
the plan, which opens on its rooms. Choose **Next run** to preview the run. **Reconnect** keeps room settings and starts the cleaning routine's count over when you save.
Under **Name and rules**, **Plan enabled** controls whether the plan can start here,
in automations or through Home Assistant actions. Use **Pause** in the Now bar to pause a clean in progress.
**Show on Home** updates your [shortcuts](#home-shortcuts) immediately. Tap **Done** to leave an unchanged plan.
After edits, tap **Save**. The back arrow asks before discarding changes. **More actions** > **Duplicate** opens a copy to change and save as a new plan; **More actions** > **Delete** removes the plan.

**Matic (Unofficial) settings** (Settings > Devices & services > Matic (Unofficial) >
Configure) resets Smart Order. Each plan also has a
[button](entities.md#plan-and-area-buttons) in Home Assistant. Rooms can also have [cleaning routines](room-schedules.md).

<a id="how-a-plan-runs"></a>
### How a plan runs

A plan runs in one or more parts, and the Run view says when there are several:

- Rooms next to each other in the order run as one part. The robot goes from
  room to room without returning to the dock, and each room keeps its own
  settings. It may still stop at the dock on its own to recharge or refill.
- Each custom area is a part of its own. After an area, the robot heads back
  to the dock, and the next room or area usually starts from there.

So "Kitchen, Rug, Hall" runs in three parts, usually with two dock trips, while
"Kitchen, Hall, Rug" runs in two. To keep dock trips down, put custom areas at
the start or end of a plan. Each room and area gets its own result, and **Plan
finished** fires once, after the last part. After a Home Assistant restart the
plan continues with the next part ([restart recovery](restart-recovery.md)).

<a id="intelligent-rotation"></a>
### Smart Order

Smart Order starts with the rooms and custom areas that have waited longest;
saved order breaks ties. Anything that starts moves behind what's still waiting,
even if cleaning later stops, and cleans started in the Matic app count too.
**Last cleaned** and cleaning times update only for confirmed work ([how results
are counted](native-cleaning-results.md)). **Saved order** runs top to bottom,
as listed, every time.

<a id="occupied-rooms"></a>
### Occupied rooms

Turn on **Skip occupied rooms** and tap a room to see its sensors.
**Automatic** skips the room if any enabled occupancy or presence sensor in its Home Assistant area detects someone.
Choose one sensor to use it alone for this room in this plan (`occupancy_sensors`).
For example, choosing Kitchen’s sensor for Office skips Office when Kitchen is occupied.
Kitchen’s settings stay the same. Choose **Automatic** to clear the override and save the plan. Custom areas are unaffected.

A held room is not cleaned, gets no result and keeps its place, so under Smart
Order its priority carries over to the next run. **Skipped for now** shows why a room is skipped.
Tap a missing room to update it. Each occupied room held back fires **Room held**. A sensor
that is off, unknown or unavailable never holds a room. Occupancy is read once
when the run starts; a room that becomes occupied later is still cleaned. If
every room is held and the plan has no custom areas, the run does not start. A plan can also take [before and after photos](before-after-photos.md) of its rooms.

### Stopping a plan

Open **Plans > your plan > Rooms**, choose a room and turn on **Smart Stop**.
Drag the slider or use **−** and **+** to adjust by one percentage point.
For one run, use **Choose rooms**. Matic Map and [Stop cleaning](actions.md#stopping-a-plan)
in automations follow the same rules. The Matic app and robot controls work independently.

- **Off** sends the robot to the dock immediately, without checking progress.
- **On for a room** checks time once when you tap Stop. With the default
  **50%**, if a room usually takes 10 minutes, the robot finishes it after 5 or
  more minutes of active cleaning. Before that, it docks immediately.
  Pauses don’t count. The percentage measures time, not floor coverage.
  **0%** always finishes the room, even without an estimate. **100%** requires
  the full estimated time to have elapsed. Without an estimate, any setting
  above zero sends the robot straight to the dock.
- **On for a custom area** finishes that area before docking.

**Finish after this room** or **Finish after this area** ends the run there.
Smart Stop estimates progress from earlier cleans. No further rooms start after Stop.
Pause and resume keep the plan. A separate clean, Stop or Dock replaces it.
If paused, **Resume** finishes that space before docking. **Stop now and dock**
ends cleaning immediately. Both buttons disappear when the robot checks the result or heads back to the dock.

<a id="map-studio"></a>

## Matic Map

See [Matic Map](map.md) for navigation, layers, past cleans and saved maps.

## One-time cleaning

For a spill, choose **Home** > **Clean an area**. Pick a saved custom area, or draw one on the current floor, review it and tap **Clean once**. There is no need to name or save it.

On **Home**, **Clean everything** uses the robot's defaults, shared frequency rules and daily limits for every room on its floor.
Tap **Repeat last clean** to pick from the last five cleans. Tap outside to cancel.
In **Choose rooms**, select rooms on the map or list. **Cleaning settings** sets the mode and coverage.
Open a room to change its settings, on the same screen a plan uses, or its [daily clean limit](room-schedules.md#daily-clean-limit).
Coverage affects vacuuming. **Double-pass mopping** adds a mop pass across the robot’s cleans.
**Use shared routines** includes [work due today](room-schedules.md#one-time-room-cleans).
**Save as plan** copies your chosen settings and Smart Stop thresholds into a draft.
Extra work due today stays separate. Discard the draft to return to your selection.
The line above the button lists the rooms in order, then "back to the dock",
and says when the clean needs more than one part. Pause, Resume and Stop are in
the [Now bar](map.md#now-bar).

Home Assistant Areas map to rooms by exact name or unique alias; set other
matches in the vacuum entity's cleaning-area settings. Room names must be unique.

## Custom areas

In **Plans**, **Custom areas** opens the areas saved on this floor. Choose **New area** to draw one.

1. Pick a tool: **Points** places corners, **Paint** and **Erase** brush the
   map (**Brush** sets the width), and **Move map** pans without drawing.
   **Undo**, **Redo** and **Clear** sit in the same row. The back arrow
   asks before discarding what you drew.
2. Choose **Name and save**, give the area a name, cleaning mode and coverage,
   and choose **Save area**.
3. Open a saved area to clean it, change its settings or redraw it. **Show on Home** adds a shortcut.
   To remove an area, choose **More actions**, then **Delete area**. Review the affected plans before confirming.

Areas may cross room boundaries. Add one to a plan under **Custom areas** in
the plan's **Edit** view (a plan holds up to 100), pick it from the robot's
**Custom cleaning area** entity, or call it by name in an
[automation](automation.md#custom-areas). Each area cleans as its own part, and
the robot usually returns to the dock when the area is done
([how a plan runs](#how-a-plan-runs)).

Map updates away from an area don't need it saved again. If the map near an
area changes, its row says **Map changed · Check it before cleaning** and the
area opens as **Check {name}**. Choose **Confirm area on current map** to keep
the outline, or **Redraw**; neither starts a clean. An area the map can't place
any more says **Redraw it before cleaning**. Coordinates stay in Home
Assistant; automations need only the saved name.

## Home shortcuts

New plans and areas appear on **Home** by default. Turn off **Show on Home** to hide one. **Run** starts one. Tap the rest of its row to open it. If shortcuts don’t load, tap **Try again** in settings.
Tap the dotted handle beside **Shortcuts**. Drag a row by its handle or use the arrows. Each move saves automatically for you and this robot. Tap **Done** to exit.
