# Matic Map

[Cleaning and plans](cleaning.md) · [Entities](entities.md#maps) · [Privacy](privacy.md#map-access)

Every Home Assistant user can open **Matic Map** in the sidebar. Administrators get everything below. Other users get robot status, Stop, Pause, Resume and **Send to dock**, **Clean everything** (every room, robot defaults, shared routines and daily limits), **Shortcuts** to run each enabled plan, and the same live map: 3D and 2D, turning, zooming, room names and **Ride along**. Whoever may see the `Map` camera sees it; [Privacy](privacy.md#map-access) says how to close it.
Choosing rooms, areas, editing, Photos, Activity, saved maps and Robot settings are not shown to them. Their buttons call Home Assistant actions, so Home Assistant's permissions apply.
For a shared dashboard, add the [Matic Map card](dashboard-card.md).

## Home, Plans, Photos and Activity

Find the tabs below the [Now bar](#now-bar) on desktop or at the bottom of the phone panel.

- **Home** lets you clean everything, choose rooms, clean a saved custom area or draw a new one. **Repeat last clean** names its rooms and lists up to five recent cleans to choose from. The status at the top always says what the robot is doing now, with how the last clean ended on the line under it; tap it to open that clean.
- **Plans** holds reusable cleaning settings and **Custom areas**. **Run** starts a plan; tap the rest of its row to change it. [**Schedules**](schedules.md) starts plans, rooms or a water refill at set times.
- **Photos** lets you browse photos and send the robot to a spot to take one.
- **Activity** lists [cleans and photo trips](#activity) by day and opens **Map history**.

The gear opens **Robot settings**. Set **Cleaning defaults**, the cleaning mode and vacuum coverage new plan rooms and one-time cleans start with. Turn **Double-pass mopping**, **Pet-waste avoidance**, **Tiptoe** and **Child lock** on or off, set **Mopping water flow** from 0.5× to 1.5×, set Tiptoe's quiet hours in the robot's time, see a full or missing bag and firmware, rename the robot, its floors and the current floor's rooms under **Names**, set **Photo privacy** and **Count app-started cleans**, change **Map display**, manage **Maps and storage** or copy **Map details** for support. While quiet hours are on, Home says when they end.
With multiple robots, the name appears beside the gear. Switch robots in settings. The area, device or entity ID distinguishes matching names.
If the **Matic Map** title has a chevron, tap it to open the Home Assistant sidebar.

## Move around

Under the layers icon, **2D** and **3D** switch the view and keep your place. The compass points the way the map is turned; press it to straighten the map again. The layers icon opens **Map options**. Choose **3D**, **2D photo** or **2D rooms** for color-coded rooms, or press **Turn** and **Tilt** instead of using a gesture.
Every view faces the same way. Switching tabs, choosing rooms and checking an area keep your map view; what you choose turns blue. Drawing an area needs 2D, and your view returns afterward.

| Input | Move | Zoom | Turn or tilt |
| --- | --- | --- | --- |
| Mouse | Drag | Scroll | Right-drag or Shift-drag turns the 3D view |
| Trackpad | Scroll | Pinch | Twist in Safari |
| Touch | Drag with one finger | Pinch | Twist two fingers to turn; in 3D, drag two fingers up or down to tilt |
| Keyboard | Arrows | + and − | [ and ] turn; in 3D, Page Up and Page Down tilt |

A two-finger gesture keeps its starting action until you lift your fingers. Tap a room for details. While choosing rooms, tap to add or remove a room.

The floor menu lists mapped floors. The live map follows the robot between floors. If the map fails to load, select **Try again**.

## Now bar

The Now bar shows robot status and, when idle, battery level. It stays visible in **Full map** and above the collapsed phone panel.
The room count includes only confirmed results. It can update several rooms at once.
Crossing a room or reordering the queue doesn’t count as finishing it.
**Overall** refers to the full clean. **Of this room** estimates progress in the current room only.
During a clean, choose **Pause**, **Resume** or **Stop**. Smart Stop names the room or area the robot will finish first.
When the robot stands away from its dock, for example after **Go to room**, the bar names the room and offers **Send to dock**.
Controls disappear when the robot is offline or you lose access. You can’t resume a paused plan once Home Assistant ends it.
Select **Exit full map** to bring back the panel.

## Map options

- Matic Map opens on the whole floor, in 3D or 2D as you left it; turns, tilts and zooms last until you leave the page. Use **−** and **+** to zoom or **Fit map** to see the whole floor again. The question mark opens gesture and keyboard help.
- For a preset or a precise zoom from 100% to 1000%, open the gear, then **Map display** and **Map zoom**.
  **Auto detail** adapts to your device. Choose **Efficient** for smoother movement,
  **Balanced** for more detail, or **Maximum** to draw every point. Without WebGL,
  a preview appears while the detail fills in.
- **Layers** counts the switches that are on, even when a layer has no data yet.
  Each browser remembers your choices per robot.
  **Room names** and **Zones and floor hazards** start on. Hiding zones leaves the robot’s restrictions in place.
  **Robot trail**, **Carpet** and **Wi-Fi signal** start off. A trail
  appears as the robot moves. If a layer fails to load, choose **Try again**
  beneath it. **Reset** restores defaults for the layers listed.
- **Map key** identifies carpet, vent, zone and trail outlines, and floor hazards.

To close **Map options**, select **×**, tap outside or press **Escape**. On a phone, the panel returns to its previous height.

## Details

On the live map, tap or click the robot, a trail point, a zone or a room for a
details card; with the map focused, **Enter** shows what is in its middle.
The card's actions match what the robot is doing:

- **Robot**: its status and **Ride along**. Pause, Resume and Stop are
  in the Now bar.
- **Room**: its size, whether the robot is in it, carpet or vent under your tap
  while **Carpet** is on. Choose **Clean**, or, at the ringed point, **Go to this
  spot** or [**Clean a stain**](robot-command-actions.md#clean-a-stain). Links offer **Go to room**.
- **Zone**: its kind, what the robot does there, size and rooms.
- **Floor hazard**: a cord, cloth or pet waste, its room, when it was first seen and
  **Picked up**.
- **Trail point**: when the robot was there, by the robot's own clock, how far
  into the clean that was, and **Earlier point** and **Later point** to step
  along the path, which a ring marks. The trail's colour runs through the whole
  clean: blue where it began, then violet, pink and orange, to yellow where the
  robot was last. Arrowheads show the way it went. A stripe down the middle marks backing up when the robot's reported heading
  and position agree. The trail keeps closer samples around turns, and keeps a
  step back or aside of 2 cm or more. It leaves gaps where positions were
  missing. Trails recorded by an earlier version have no
  times. The robot doesn't report its cleaning mode with its position, so the trail can't
  show vacuuming and mopping apart.

- **Ride along** keeps the robot centered. Drag with one finger to rotate the view.
  In 3D, drag up or down to tilt. Pinch to zoom. The camera keeps your angle
  as the robot turns. If position is lost, the view waits for a new reading.
  Tap **Ride along** again to restore your previous view, or choose **Fit map**.
- **Live cleaning coverage** shows new passes observed on this floor since
  tracking began. Solid outlines mean vacuumed, dashed mean mopped and double
  mean both. Wi-Fi takes priority when enabled. Saved maps open separately.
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
- **Carpet** outlines rugs and carpet in brown. If the robot also finds floor vents,
  the layer becomes **Carpet and vents** and shows vents in blue.

No-go, stair and pass-through zones show in the Matic app's colours. To add or
remove one, see [Zones](zones.md).

## Floor hazards

While it cleans, the robot marks cords, cloth and pet waste on its own map. The
Matic app doesn't show them. Matic Map does, as yellow pins, and a plan's page
starts with **Pick up first** when some lie where it will clean, such as "2
cords in Living Room".

Home Assistant reads the marks after each clean, so a new pin appears a minute
or so after the clean ends. A pin goes once the robot marks that floor as clear. To hide one
sooner, tap it and choose **Picked up**; it stays hidden until the robot has seen
the floor clear there, and a cord found in the same place after that is a new pin.
The robot can be wrong or miss something, so a clear map doesn't promise a clear
floor.

To hear about new ones, use the [Floor hazard alert](automation.md) blueprint or
the [events and entities](automation-events.md#floor-hazards) behind it.

## Activity

**Activity** lists cleans and photo trips by day, newest first, with the last
seven days added up at the top; choose a room to narrow it. A clean's small map
shows vacuumed floor in teal, mopped in purple, both in navy. Tap a clean for how
it ended, each room's result, its trail, photos from the same time and, when that
is known, what started it: the Matic app, a schedule, the robot's button,
voice, a gesture, Matter or another clean that took over a plan.

Drag the trail's slider or press play to watch the clean again. The slider's
colours are the trail's, so a colour on the map shows when the robot was there. The coloured trail
ends at the robot, turned as it was then; the rest of the path stays faint. If a clean crossed maps, choose
each trail by its time; **Show trail on saved map** draws it on a matching map. Home
Assistant keeps 200 paths per robot, up to 1,200 points each. Location gaps stay visible.

## Saved maps

**Activity > Map history** lists saved maps by date, each
showing one floor, read only and never where the robot is now. With three or
more, a slider runs from **Oldest** to **Live**. **Mapped floors** appears when
another floor is mapped. Going back to **Activity** returns to the live floor.

Open **Settings > Maps and storage** to see how many maps you have and how
much space they use. Tap a map’s name to rename, keep or delete it.
Select checkboxes to work with multiple maps.

- Home Assistant saves maps on its own and replaces the oldest when it needs
  room. **Keep** protects a map from replacement. Turn off **Automatically save maps**
  to stop saving new snapshots. Existing maps and cleaning are unaffected.
- A robot holds up to 12 saved maps and 48 MiB of compressed map data across
  all its floors, counting kept and recently deleted maps.
- **Delete** removes a map from history immediately. It still counts toward
  storage for 24 hours. Choose **Recently deleted** from the **Saved maps**
  menu to see when it will disappear or delete it permanently sooner.

None of this changes the robot's own map, your plans, custom areas, cleaning
history or photos. Deleting a floor or resetting the robot's map stays in the
Matic app.
