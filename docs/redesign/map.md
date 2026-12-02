# Map

[Redesign](README.md) · [Structure](structure.md) · [Cleaning](cleaning.md)

The map is the product's center. It should rarely need its own controls:
the task chooses the view, and the few remaining controls sit together.

## Views follow the task

| Moment | View | Shown on the map |
| --- | --- | --- |
| Home, idle | Photographic 3D, tightly framed (owner decision) | Room names, robot, dock |
| Choosing rooms, editing a plan | 2D room colors | Selection checks, order numbers in Saved order, due marks |
| Cleaning | The view the household last chose, 3D by default | Current room highlighted, trail, robot heading |
| Drawing a custom area | 2D photo | Area outline, scale, existing areas faintly |
| A past clean (Activity) | 2D photo of that day's map, if kept | That clean's trail, rooms by outcome |
| A saved map | 2D or 3D, dated | No robot |

When the task ends, the view returns to the one the household chose. Today
choosing disables 3D; instead, the view switch stays enabled and says what it
does ("3D view · choose rooms in 2D").

## One control cluster

Four buttons at the top end of the map, never more:

1. **View**: one menu with 3D, 2D photo and 2D rooms. Replaces the 3D | 2D
   switch and the separate Photo | Room colors switch.
2. **Layers**: one sheet listing Trail, Wi-Fi signal, Carpet and vents,
   No-go zones and Room names, each with its legend inline. Replaces the rail
   toggles and the mixed "Layers" menu. Detail level and zoom percentage move
   to robot settings under map details; Fit becomes a double-tap on empty map
   and a "Fit" item in View.
3. **Follow** appears on the map only while the robot reports a position and
   is moving. Long-press or its menu offers Ride along. Panning turns it off
   and the button shows "Follow" again.
4. **Compass** appears only while the 3D view is rotated; tapping it resets
   north. It makes tilt and rotation discoverable.

Help (?) moves into View's menu as "Map controls". The floor picker stays in
the top bar and appears only with more than one floor.

## One meaning for a tap

- Outside choosing, a tap inspects: robot, trail point, room, zone, or a Wi-Fi
  reading at that spot when the layer is on, in one card with the current
  priority order (`map-inspect.ts`).
- While choosing, a tap toggles a room; the "Choosing rooms · Done" chip says
  so.
- While placing a viewpoint or drawing, the tool's own chip says so.

Inspect cards gain actions: a room offers Clean, Go to room, Photos and
Activity; a trail point keeps Earlier and Later; the robot offers Follow.

## Legends

One legend area at the bottom start, showing only the legends of layers that
are on. The inspect card never overlaps it: on phones it docks above the
sheet; on wide screens it floats beside the selection. "Robot zone, purpose
unknown" becomes "Zone set in the Matic app".

## Drawing custom areas

1. "Draw an area" from Plans or a room card.
2. The map switches to 2D photo; a tool chip offers Brush, Erase, and Points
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
