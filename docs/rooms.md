# Edit rooms

An administrator can merge, split or delete the rooms on the robot's map from
Matic Map. The Matic app shows the same change. To rename a room, open **Robot
settings**, then **Names**.

Tap a room, then **Edit room**. Nothing is sent until the last button.

## Merge rooms

1. Choose **Merge with another room**.
2. Select the rooms. Matic Map offers the rooms that touch the ones you have
   selected.
3. Keep the name, or type another, then choose **Merge rooms**.

To undo it, split the room again and check the names.

## Split a room

1. Tap the room where you want to cut it, then choose **Edit room** and **Split
   room**.
2. The map shows the cut as a line from wall to wall. **Turn the line** and
   **Move the line** change it.
3. Choose **Split room**.

Then check both names in **Robot settings**. To undo it, merge the two parts.

## Delete a room

Choose **Delete room**, then **Delete room** again. Home Assistant can't undo
this, and a map keeps at least one room. Deleting has run on the simulated robot
only.

## Plans, photos and history

The robot can give a merged or split room a new ID, even when its name stays the
same. Plans, history and room sensors follow a room that keeps its ID or its
name. A room's schedule in a plan starts over when its ID changes.
Before you merge, split or delete, the card names the saved plans that clean
those rooms, so you can check them afterwards. Home Assistant raises a Repair
for a plan whose room is gone. Automations and scripts that name the room in
text need the new name.

Photo settings follow the ID only:

- Save the [spots](photo-tours.md#saved-spots) and photo trips in that room again.
- If a no-photo room is gone from the map, Home Assistant takes no photos until
  you choose the rooms again under **Photo privacy**. After a split, check that
  both parts are chosen.

## When it can't be done

Rooms can't be edited while the robot is cleaning or a plan or photo trip runs,
or for up to 12 minutes after a clean whose result has not arrived, because the
robot reports by room name.

Matic Map says a change was made only once the robot's map shows it, which can
take a few seconds. It sends each change once. If the map doesn't show it in
time, check the rooms on the map, or in the Matic app, before you try again.
