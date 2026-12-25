# Zones

A zone is a part of the floor the robot treats differently. Matic Map shows the
zones on the robot's own map, with no-go, stair and pass-through zones in the
Matic app's colours. A room or custom area that overlaps one of those three says
what the robot skips there.

| Zone | What it does | Change it in |
| --- | --- | --- |
| No-go | The robot never goes in | Matic Map or the Matic app |
| Pass-through | The robot drives through without cleaning | Matic Map or the Matic app |
| Carpet | The robot treats the floor as carpet | Matic Map or the Matic app |
| Hard floor | The robot treats the floor as hard floor | Matic Map or the Matic app |
| Stairs | The robot stays off the stairs | The Matic app |

Only an administrator can change zones. Hiding **Zones** in Map options changes
what you see, not where the robot goes.

## Add a zone

1. Tap a room, then **Add a zone**. This opens the drawing screen that custom
   areas use.
2. Pick the kind: **No-go**, **Pass-through**, **Carpet** or **Hard floor**.
3. Draw the shape with **Points** or **Paint**. **Erase**, **Undo** and **Clear**
   change it, and the map shows it in the zone's colour.
4. Choose **Add zone**.

Draw it in one piece: the whole drawing becomes one zone. The map then shows the
shape the robot saved, and Matic Map tells you if that isn't the shape you drew.

For a no-go or pass-through zone, the robot has to be on its dock, and the zone
can't come within half a metre of it, so the robot can get out and back. Matic
Map checks nothing beyond that half metre: a no-go ring around the dock, or a
no-go line across a doorway, can still shut the robot in.

A carpet or hard-floor zone corrects what the robot takes the floor for. It can
go anywhere in a room while the robot isn't busy.

## Remove a zone

Tap the zone, choose **Remove**, then **Remove zone**. For a carpet or hard-floor
zone, tap the spot, then the zone's name on the room's card, then **Remove**.
This also works for zones of these kinds drawn in the Matic app. A zone that changed since you
opened it is left alone.

## Confirmation

Matic Map says a zone was added or removed only once the robot's map shows it,
which can take a few seconds. It sends each change once. If the map doesn't show
the change in time, Matic Map says so: check the zones on the map, or in the
Matic app, before you try again. It also tells you if another zone changed at
the same time.
