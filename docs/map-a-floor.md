# Map a floor

[Matic Map](map.md) · [Changes on the robot](robot-changes.md)

An administrator can have the robot map a floor, map on from a spot, find its
place and divide a floor into rooms again. These send what the Matic app
sends. **Map from here** has been tried on a robot, but not yet to map a whole new
room; the others have run on the simulated robot only.

## A new floor

Carry the robot to the new floor or area. When it doesn't recognize where it is,
Home and Robot settings in Matic Map offer two buttons:

- **Map this floor** drives around and maps it. Open the doors and pick up cords
  and small things first.
- **Find its place** is for a floor you mapped before. The robot drives around
  until it recognizes it.

A floor whose map was never finished offers **Start mapping** instead. **Stop**
ends the drive.

## A new room

Tap the floor beside the new room in Matic Map and press **Map from here**. The
robot drives there and maps on. The spot follows the rules of
[Go to this spot](robot-command-actions.md).

## Regenerate room labels

**Regenerate room labels**, in Robot settings under **Map**, has the robot divide
the current floor into rooms again. It resets the rooms' edges and names and the
schedules in the Matic app, and plans need their rooms chosen again. It can't be
undone, so Matic Map asks first.

## In automations

The vacuum's `mapping` attribute says what the robot does with its map, or which
of these it waits for:

| Value | Meaning |
| --- | --- |
| `mapping` | It drives around to map the floor or to find its place. The vacuum shows returning, as on every drive without a clean. |
| `labeling_rooms` | It divides the floor into rooms. |
| `clearing_map` | It clears a map, which only the Matic app asks for. |
| `new_area` | It is idle on a floor it doesn't recognize. |
| `unmapped` | It is idle on a floor whose map was never finished. |

It is empty otherwise. The actions `matic_robot.start_mapping`,
`matic_robot.find_on_map` and `matic_robot.regenerate_room_labels` need an
administrator.
