# Matic Map

[Cleaning and plans](cleaning.md) · [Entities](entities.md#maps) · [Privacy](privacy.md#map-access)

Matic Map is the sidebar page for the robot's map. It needs a Home Assistant
administrator; for a dashboard anyone can see, add `camera.matic_map` to a
Picture Entity card.

## Home, Plans and Activity

Find the tabs below the [Now bar](#now-bar) on desktop or at the bottom of the phone panel.

- **Home** lets you clean everything, choose rooms or draw a one-time area. **Repeat** shows which clean you can run again. **Last clean** shows how the most recent clean ended.
- **Plans** holds reusable cleaning settings and **Custom areas**. Open a plan to preview it or choose **Run plan** to start it.
- **Activity** groups [cleans, photos, and saved maps](#activity) by day.

Select the gear at the top of the map to open **Robot settings**. Use **Map display** to
adjust detail and zoom, **Maps and storage** to manage saved maps and **Map details**
to copy information for support. If you have several robots, the selected name
appears beside the gear. Switch robots in settings. The area, device or entity ID
distinguishes robots with the same name.

When the **Matic Map** title has a chevron, tap it to open the Home Assistant sidebar.

## Move around

Select the layers icon on the map to open **Map options**. Under **View**, choose
**3D** to look around, **2D photo** for a view from above or **2D rooms** to see
room boundaries in color. If a task needs 2D, the map switches back
to your preferred view when you finish.

| Input | Move | Zoom | Turn or tilt |
| --- | --- | --- | --- |
| Mouse | Drag | Scroll | Right-drag or Shift-drag turns the 3D view |
| Touch | Drag with one finger | Pinch | Twist two fingers to turn; drag two fingers up or down to tilt |

A two-finger gesture keeps doing what it started until you lift your fingers.
In **Map options**, use **−** and **+** to zoom or **Fit map** to see the whole floor.
For a preset or an exact percentage from 100% to 1000%, open the gear and choose
**Map display**, then **Map zoom**. The question mark beside **View** opens gesture
and keyboard help. While drawing, use the question mark on the map.

Tap a room to see its details. While choosing rooms, tap to add or remove a room.

In a home with more than one mapped floor, the floor menu on the map lists them
and the live map follows the robot to the floor it is on. If the map doesn't
load, **Try again** reads it again.

## Now bar

The Now bar stays visible above the panel, even when you collapse the phone
sheet. It shows the robot's status and, when idle, the battery level if available.
During a clean, use **Pause**, **Resume** or **Stop** here. If Smart Stop is on,
the button tells you which room or custom area the robot will finish first.
The controls disappear when the robot is offline or you don't have access.
If Home Assistant ends a paused plan run, you can no longer resume it.

**Full map** hides the panel and keeps the Now bar and **Exit full map** in a
small bar over the map.

## Map options

In **Robot settings**, open **Map display** and choose **Maximum** to draw every point in the loaded photographic map.
Without WebGL, it shows a preview while the higher-resolution map fills in.

In **Map options**, **Layers** shows how many of the available layers are on.
Changes appear immediately. Each browser remembers your choices for each robot.

- **Room names** and **Zones** start on. Zones appear on the current live floor.
  Hiding them leaves the robot’s restrictions in place.
- **Robot trail**, **Carpet and vents** and **Wi-Fi signal** start off. The available
  switches depend on the map and floor.
- **Reset** restores the defaults for the layers in this list.

To close **Map options**, select **×**, tap outside or press **Escape**. On a phone,
the cleaning panel returns to its previous height.

The **Map key** identifies the visible carpet, vent, zone and trail outlines.

## Details

On the live map, tap or click the robot, a trail point, a zone or a room for a
details card; with the map focused, **Enter** shows what is in its middle.
The card's actions match what the robot is doing:

- **Robot**: its status and **Follow the robot**. Pause, Resume and Stop are
  in the Now bar.
- **Room**: its size, whether the robot is in it, carpet or vent under your tap
  while **Carpet and vents** is on. Choose **Clean** to clean the room or
  **Go to room** to send the robot there.
- **Zone**: its kind, what the robot does there, size and rooms.
- **Trail point**: when the robot was there, by the robot's own clock, how far
  into the clean that was, and **Earlier point** and **Later point** to step
  along the path, which a ring marks. The trail's colour follows time: it starts
  violet and dim where the clean began and brightens through pink and orange
  to yellow where the robot was last, so the brighter end of any stretch is
  the way the robot went. A stripe down the middle marks backing up when the robot's reported heading
  and position agree. The trail keeps closer samples around turns, and keeps a
  step back or aside of 2 cm or more. It leaves gaps where positions were
  missing. Trails recorded by an earlier version have no
  times. The robot doesn't report its cleaning mode with its position, so the trail can't
  show vacuuming and mopping apart.

- **Follow the robot** keeps the live robot centered; moving the map yourself
  turns it off. **Ride along in 3D** also turns the view with the robot. Both
  need a live position, and Ride along needs the robot's heading. If the
  position drops out, the camera waits and carries on when it returns;
  switching robots turns both off. Neither shows video from the robot's camera.
- **Wi-Fi signal** colors the cells the robot surveyed in four bands: strong
  (-55 dBm and up), good (-67 to -56), weak (-80 to -68) and very weak (below
  -80). Cells with few or old readings are fainter. Tap or click a spot to see
  its measured signal or a labeled estimate based on nearby readings in the
  same room, when available. The readout shows the number and age of the
  readings; the legend also lists summaries for surveyed rooms. Turn on the
  robot's **Wi-Fi survey** switch first. While it's away from the dock, the
  robot scans again 5 seconds after each scan ends, as the Matic app does. The colors are the signal the robot's own
  radio reports near the floor, not a phone or laptop reading.
  **Clear Wi-Fi survey** starts over, for example after you move your router.
- **Carpet and vents** outlines the rugs and floor vents the robot has found,
  carpet in brown and vents in blue.

No-go, stair and pass-through zones from the Matic app show read only, in its
colours. A room or area that overlaps one says what the robot skips there.

## Activity

**Activity** groups cleans, photo tours and map updates by day, newest first. Choose
**Cleans**, **Photos** or **Maps** to narrow the list. Filter by room or day, or use
**Clear filters** to see everything again.

Open a clean to see how it ended, the result for each room and custom area,
and any map picture or trail the robot recorded. When the robot reports what started a clean,
you can see whether it came from the Matic app, a schedule, the robot's button,
voice, a gesture or Matter. If another clean took over, the plan shows what started it.
Open each path separately if a clean crossed maps. **Show on saved map** draws the
path on a matching map when available. Home Assistant keeps up to 200 recent paths
per robot and 1,200 points per path. Gaps in the robot's location stay visible.

## Saved maps

**Saved maps**, in Activity, opens **Map history**: saved maps by date, each
showing one floor, read only and never where the robot is now. With three or
more, a slider runs from **Oldest** to **Live**. **Mapped floors** appears when
another floor is mapped. Going back to **Activity** returns to the live floor.

**Maps and storage** manages those saved maps:

- Home Assistant saves maps on its own and replaces the oldest when it needs
  room. **Keep** protects one from replacement; **Pause automatic history**
  stops new ones.
- A robot holds up to 12 saved maps and 48 MiB of compressed map data across
  all its floors, counting kept and recently deleted maps.
- Deleting moves a map to **Recently deleted**, where **Restore** works for 24
  hours. It still counts against storage until you delete it permanently.
- **Export** downloads an archive of the maps you select. It contains your
  home's layout and imagery, so store it as carefully as a backup. **Import an
  archive** accepts a file of up to 68 MiB; imported maps are for viewing only.
- **Compare with now** saves the current floor first. An identical map keeps its original date.
  Compare two saved dates to see which rooms changed. **Unknown** means the maps could not be
  lined up, a room has an incomplete outline, or the robot did not see it on both dates.

None of this changes the robot's own map, your plans, custom areas, cleaning
history or photos. Deleting a floor or resetting the robot's map stays in the
Matic app.
