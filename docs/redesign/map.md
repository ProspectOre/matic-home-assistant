# Map

[Redesign](README.md) · [Structure](structure.md) · [Cleaning](cleaning.md)

The map is the product's center. It should rarely need its own controls:
the task chooses the view, and the few remaining controls sit together.

## Views follow the task

| Moment | View | Shown on the map |
| --- | --- | --- |
| Home, idle | Photographic 3D, tightly framed (owner decision) | Room names, robot, dock |
| Choosing rooms, editing a plan | The household's view, unmoved | Chosen rooms filled with the accent color, selection checks, order numbers in Saved order, due marks |
| Cleaning | The view the household last chose, 3D by default | Current room highlighted, trail, robot heading |
| Drawing a custom area | Straight down, in the colors the household last chose | Area outline, scale, existing areas faintly |
| Custom areas, checking one | The household's view, undimmed; it moves closer only when the area is off screen or too small to see, and goes back afterward | Areas in the accent color with their names |
| A past clean (Activity) | 2D photo of that day's map, if kept | That clean's trail, rooms by outcome |
| A saved map | 2D or 3D, dated | No robot |

It is one map. Every view faces the same way, square to the map's own axes, so
a home never turns between screens. The photo keeps its own colors. **2D rooms**
gives each room one soft color; none of them is blue, because blue means chosen.

The panel remembers whether the household prefers 3D or 2D. When a task needs
2D, the view choices explain when the preferred view will return. It doesn't
remember the angle or zoom: every launch frames the whole home, so a map turned
by accident is straight again the next time. While it is open, a moved map
keeps its zoom when the window or panel changes size.

## Map options

Open the layers icon on the map. On phones, the cleaning panel
temporarily makes room for the controls. The robot’s status and Stop stay
reachable. Close the controls with the same button, Escape or a tap outside.

* **View** shows the same sample floor in 3D, 2D photo and 2D rooms. Choose a
  view to return to the map. The question mark opens gesture and keyboard help.
* **Fit map** frames the floor. The minus and plus buttons zoom around the
  center. For a precise percentage or detail level, open the gear and choose
  **Map display**.
* **Layers** counts only the switches offered for this map. Changes appear on
  the map immediately. **Reset** restores the defaults for the available layers.
  Room names and zones start on. Trail, floor types and Wi-Fi start off. Each
  robot keeps its own choices in this browser. Changing zone visibility leaves
  the robot’s restrictions in place.
* A room's card can **Add a zone**. It opens the drawing screen custom areas use,
  with the kind of zone above the tools. The card of a no-go or pass-through zone
  can remove it after a question. A carpet or hard-floor
  zone can fill a room, so the room's card comes first and leads to the zone.
* **Ride along** keeps Matic centered while you drag to rotate or pinch to zoom.
  In 3D, drag vertically to tilt. Tap **Ride along** again to exit.
* Two buttons sit under Map options. The **compass** points the way the map is turned;
  one press straightens a turn and, in 3D, a tilt, and keeps the view, place and zoom.
  **2D** or **3D** names the view it opens, and keeps the turn, place and zoom, so neither
  button undoes the other (owner decision, 2026-12-25).
* A drawing, and the small map above a phone's task, show only the compass, and only while
  the map is turned.
* **Turn** and **Tilt** are in Map options, for anyone who can't twist or right-drag. 2D only turns.
* During Ride along in 3D the map turns with Matic. The compass holds it straight until it is turned again.
* A room's name moves aside when the robot or a custom area's name reaches it.

## One meaning for a tap

- Outside choosing, a tap inspects: robot, trail point, room, zone, or a Wi-Fi
  reading at that spot when the layer is on, in one card with the current
  priority order (`map-inspect.ts`).
- A tap in the room picker toggles a room. The open phone sheet provides Back. The collapsed sheet and wide map keep **Done** on the map. On dense floors, zoom in to reveal names that do not fit. Selected rooms and the robot’s room get priority.
- While placing a viewpoint or drawing, the tool's own chip says so.

Inspect cards gain actions: a room offers Clean, Go to this spot
(ringed on the map; Go to room when a link opened the card), Photos and Activity; a trail point keeps Earlier and Later; the robot offers Ride along.

## Legends

One legend area at the bottom start, showing only the legends of layers that
are on. The inspect card never overlaps it: on phones it docks above the
sheet; on wide screens it floats beside the selection. "Robot zone, purpose
unknown" becomes "Zone set in the Matic app".

## Drawing custom areas

1. "Draw an area" from Plans or a room card.
2. The map turns to look straight down; a tool chip offers Brush, Erase, and Points
   for precise, non-drag input. Undo and Redo sit in the chip.
3. "Review" shows the area's shape as the robot will clean it (the circle
   approximation `outline-editor.ts` produces), its size and the rooms it
   covers.
4. Then **Clean once** or **Save** (name, cleaning mode, vacuum coverage).
   Clean once doesn't require a name or save the outline. It reviews the outline
   against the current map, then starts a one-entry clean using a short-lived,
   user- and robot-bound review reference. The backend checks the map, settings
   and reference again before dispatch; an expired, changed or restarted review
   must be reviewed again. The custom area switch applies, with no percent
   threshold because the robot does not report custom-area progress.

When the map changes under a saved area, the area's review shows before and
after outlines over the new map, with Keep and Redraw, instead of a warning
paragraph.

## Gestures and keys

Keep the gesture engine. Make keys consistent: arrows pan in every view, and
Shift + arrows orbit in 3D. Drawing keys use letters that don't collide with
view keys. The help list follows the input in use, as it does today.
