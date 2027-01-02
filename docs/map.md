# Matic Map

[Cleaning](cleaning.md) · [Dashboard card](dashboard-card.md) · [Map privacy](privacy.md#map-access)

Open **Matic Map** in the sidebar or choose **Visit** on a robot’s device
page. With several robots, use the gear to switch. Check the area, device
or entity ID if names match. Tap the chevron beside the map title to
open the sidebar.

Administrators see all four tabs. Other users can check status, pause,
resume, stop, dock, clean the whole floor and run enabled plans. Home
Assistant permissions apply. The live map follows access to the robot’s
[Map camera](privacy.md#map-access).

The panel follows each user’s Home Assistant language in English, French
and Spanish. Entity names follow the system language. Guides and blueprints
are in English.

## Home, Plans, Photos and Activity

On a phone the tabs are at the bottom. On a larger screen they sit below
the [Now bar](#now-bar).

| Tab | Start here |
| --- | --- |
| **Home** | [Choose rooms](cleaning.md#one-time-cleaning), clean a spill, repeat a recent clean or [change the queue](queue-changes.md). Tap the last result to open it. |
| **Plans** | Preview a [saved plan](cleaning.md#saved-plans), draw a custom area or set a [schedule](schedules.md). **Run** starts immediately. |
| **Photos** | Browse photos or [send the robot to take one](photo-tours.md). |
| **Activity** | Check a room’s result, replay a clean or open [Map history](#saved-maps). |

## Now bar

The bar stays visible in **Full map** and above the collapsed phone panel.
It shows the robot’s current task or battery level when idle.

- **Overall** estimates progress for the whole clean. **Of this room**
  covers just the current room. Completed rooms appear only after confirmation,
  sometimes several at once. Driving through a room doesn’t count.
- **Pause**, **Resume** and **Stop** control the current clean.
  [Smart Stop](cleaning.md#stopping-a-plan) names the room or area to finish.
  Once a plan ends, it can’t resume.
- When the robot is parked elsewhere, choose **Send to dock**.
  Controls disappear if the robot is offline or you lose access.
  Choose **Exit full map** to bring back the panel.

## Move around

Use the layers icon for **3D**, **2D photo** or **2D rooms**. The compass
straightens the map. **Fit map** shows the whole floor. Switching tabs
keeps your view. Drawing temporarily switches to 2D.

| Input | Move | Zoom | Turn or tilt |
| --- | --- | --- | --- |
| Touch | Drag one finger | Pinch | Twist two fingers, or slide both vertically to tilt in 3D |
| Mouse | Drag | Scroll | Right-drag or Shift-drag turns in 3D |
| Trackpad | Scroll | Pinch | Twist in Safari |
| Keyboard | Arrows | + and − | `[` and `]` turn. Page Up and Page Down tilt in 3D. |

A gesture keeps its first action until you lift your fingers. You can also
use **Turn** and **Tilt**. The question mark opens control help.
The live floor follows the robot. The floor menu lists other mapped floors.

## Map options

- **Layers** remembers switches in this browser for each robot. **Room names**
  and **Zones and floor hazards** start on. Hiding a [zone](zones.md) leaves
  its restrictions in place. **Map key** explains the markings. If a layer
  fails, choose **Try again**. **Reset** restores the listed defaults.
- Under the gear, open **Map display** to set zoom (100–1000%) or detail.
  **Auto detail** adapts to the device. Try **Efficient** for smoother movement,
  **Balanced** for more detail or **Maximum** for every point. Without WebGL,
  a preview appears while detail loads.
- In **Robot settings**, change cleaning defaults, double-pass mopping,
  water flow (0.5×–1.5×), pet-waste avoidance, Tiptoe quiet hours on the
  robot’s clock and child lock. Check [bag and firmware](robot-care.md),
  edit **Names**, set **Photo privacy**, choose whether to
  [count app-started cleans](room-schedules.md#which-cleans-count) or copy
  **Map details** for support.

## Details

Tap an item, or focus the map and press **Enter** for the center point.
While choosing rooms, tapping selects or deselects a room instead.

- **Robot** opens status and **Ride along**. Drag to turn, drag vertically
  in 3D to tilt and pinch to zoom. If location is lost, the view waits.
  Tap **Ride along** again to restore the previous view.
- **Room** shows size and whether the robot is there. Choose **Clean**,
  **Go to room**, **Go to this spot**, [Clean a stain](robot-command-actions.md#clean-a-stain)
  or [Edit room](rooms.md) when available.
- **Zone** shows its kind, restrictions, size and rooms. A [floor hazard](floor-hazards.md)
  shows the room and when it was first seen. **Carpet** marks rugs in brown
  and vents, when available, in blue.
- **Robot trail** runs from blue to yellow. Arrows show direction and a stripe
  marks confirmed backing up. Tap a point for time, then **Earlier point**
  or **Later point**. Missing positions leave gaps. Older trails can lack times.
- **Live cleaning coverage** shows passes seen since tracking started.
  Solid outlines mean vacuumed, dashed mean mopped and double mean both.
  During a clean, choose **Coverage**, **Wi-Fi** or **Off** under **Live map
  layer**. Switching views leaves tracking running.

### Wi-Fi signal

Turn on the robot’s **Wi-Fi survey** switch. In **Layers**, choose **Wi-Fi**
during a clean or turn on **Wi-Fi signal** between cleans.
Away from the dock, the robot starts another scan five seconds after each
one ends. Readings reflect signal near the floor.

Tap a cell for a measurement or an estimate from nearby readings in that
room. Fainter cells have fewer or older readings. Strong starts at −55 dBm,
good at −67, weak at −80 and very weak falls below −80. The legend summarizes
each surveyed room. **Clear Wi-Fi survey** starts over after a router move.

## Activity

Filter the last seven days’ totals and the list of cleans and trips by room.
Teal shows vacuuming, purple mopping and navy both. Open a clean to check
[what started it](coexistence.md), how it ended, room results and photos.

Press play or drag the slider to replay the trail. The remaining path stays
faint. If a clean crossed maps, pick a trail by time and choose **Show trail
on saved map**. Home Assistant keeps 200 paths per robot, up to 1,200 points each.

## Saved maps

**Activity > Map history** shows read-only snapshots of one floor. These
can’t show the robot’s current position. With three or more snapshots, use
the slider from **Oldest** to **Live**. Return to **Activity** for the live floor.

Open **Robot settings > Maps and storage** to check usage, rename a map
or select several maps. Home Assistant keeps up to 12 snapshots and 48 MiB
compressed per robot across all floors, including kept and recently deleted maps.

- **Keep** protects a snapshot when older ones are replaced. Turning off
  **Automatically save maps** preserves existing snapshots.
- **Delete** hides the snapshot immediately. It uses space for another
  24 hours unless you delete it permanently under **Recently deleted**.

These changes leave the robot’s own map, plans, custom areas, history and
photos alone. Use the Matic app to delete a floor or reset the robot’s map.
