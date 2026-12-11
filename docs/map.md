# Matic Map

[Cleaning and plans](cleaning.md) · [Entities](entities.md#maps) · [Privacy](privacy.md#map-access)

Matic Map is the sidebar page for the robot's map. It needs a Home Assistant
administrator; for a dashboard anyone can see, add `camera.matic_map` to a
Picture Entity card.

## Home, Plans and Activity

Three tabs, under the [Now bar](#now-bar) or at the foot of a raised phone
sheet, hold the panel. **Home** has **Clean everything**, **Choose rooms**
and **Clean an area**. **Repeat** appears when the robot has a finished clean it can repeat. Below your shortcuts,
Home shows the next robot schedule and last finished clean. Tap the clean for details. **Plans** holds your plans and **Custom areas**; **Activity** holds **Photos**,
**Saved maps** and past [cleans](#activity). Each tab opens where you left it,
and **Back** names the screen it returns to.

The robot's name, at the top, opens its settings: **Robot** switches robots when
you have more than one, and **Map diagnostics** checks the map and copies
details for support. Robots sharing a name add their area, device or entity ID.

## Move around

Choose **3D** for the photographic map or **2D** for a top-down view, which
can show the photo or room colors. Neighbouring rooms use distinct colors. Names identify rooms that share a color.

| Input | Move | Zoom | Turn or tilt |
| --- | --- | --- | --- |
| Mouse | Drag | Scroll | Right-drag or Shift-drag turns the 3D view |
| Touch | Drag with one finger | Pinch | Twist two fingers to turn; drag two fingers up or down to tilt |

A two-finger gesture keeps doing what it started until you lift your fingers.
**Map zoom** takes 100 to 1000% or a preset, and **Fit map** recenters the
floor. The **?** on the map lists the mouse, touch or keyboard controls for the
input you're using, plus the drawing controls while you draw. Click a room on
either view for its card. While choosing rooms, a tap toggles the room in your clean.

In a home with more than one mapped floor, the floor menu on the map lists them
and the live map follows the robot to the floor it is on. If the map doesn't
load, **Try again** reads it again.

## Now bar

The Now bar shows what the robot is doing and holds **Pause**, **Resume** and
**Stop**. It sits at the top of the panel on a wide screen and at the top of
the sheet on a phone, where it stays visible when the sheet is collapsed. The
panel's own button keeps its place while the robot works and says
"Stop the current clean first." when it has to wait. Without access, or with
the robot offline, the Now bar offers no buttons and says why. A plan run that
Home Assistant ends during a pause can't be resumed, so **Resume** goes away.

**Full map** hides the panel and keeps the Now bar and **Exit full map** in a
small bar over the map.

## Map options

In **Robot settings**, open **Map display** and choose **Maximum** to draw every point in the loaded photographic map.
Without WebGL, it shows a preview while the higher-resolution map fills in.

**Layers** controls the visible overlays, and on phones also offers 2D appearance and room names.
On the live map, **Robot trail**, **Wi-Fi signal** and **Carpet and vents** are also available under **Fit map**.
Each browser remembers those three switches for each robot. All three start off for a new robot.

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

**Activity** lists recent cleans, newest first, with each room and
custom area marked done, partly done, stopped or not started, and how the
clean ended. Cleans started in the Matic app or by a robot schedule are listed
too, and say what started them: the app, a schedule, the robot's button, voice,
a gesture or Matter. A plan another clean took over names what started that
clean once the robot has recorded it. Open a clean to see its map picture and trail. If it crossed maps, open
each path in the same run. **Show on saved map** draws it on a matching map
when available. The path preview works on its own.
Home Assistant keeps up to 200 recent paths per robot, with up to 1,200 points
per saved path. Gaps in the robot's location stay visible as breaks in the trail.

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
