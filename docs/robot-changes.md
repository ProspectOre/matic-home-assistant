# Changes on the robot

[Working alongside the Matic app](coexistence.md)

Check what each change does before applying it. Deleted rooms, deleted photos
and regenerated room labels can’t be recovered here.

- **Updates and restarts.** The app offers both at any time. Home Assistant
  refuses them while the robot cleans, is paused, drives, maps or charges to go
  on with a clean, and while a plan or photo trip runs, because an automation can press them
  with nobody there. A restart also waits for a running update.
- **Brush roll.** A question answered in the app is withdrawn here, and an
  answer to a question the robot no longer asks is not sent.
- **Maps.** Mapping a floor needs a robot that doesn't know that floor, or never
  finished its map; mapping on from a spot needs one that does. The robot must be
  idle and no plan running, and Home Assistant never sends one twice. The app also
  offers to clear a map and start over, which stays there. Regenerating room
  labels can't be undone. See [Map a floor](map-a-floor.md).
- **Names.** To undo a new name, rename it back. A floor that used one of the
  Matic app's preset names gets the same words as a custom name instead; pick
  the preset again in the app. Rooms keep their ID, so saved plans, cleaning
  routines, history and Home Assistant areas follow. Automations and scripts
  that name the room in text need the new name. A room can't be renamed while
  the robot is cleaning or a plan or photo trip runs, or for up to 12 minutes
  after a clean whose result has not arrived, because the robot reports by room
  name. The app can still rename it then.
- **[Rooms](rooms.md).** Edits need a quiet robot, as names do. A deletion can't be undone.
- **Photos.** Deleting one can't be undone, so Matic Map asks first. It counts
  as deleted only when the robot no longer lists that photo and still lists
  every other one, which takes up to a minute with many photos. Until then Home
  Assistant keeps its copy. The robot's only photo counts as deleted when the robot,
  still connected, lists none twice in a row. Closing the page doesn't stop a deletion.
- **Clearing trip photos.** Off until an administrator turns it on. It deletes
  [old trip photos](clear-trip-photos.md) from the docked robot, confirmed as above.
- **Schedules.** One that changed after the person saw it is left alone, and
  removing one asks first, because it can't be undone. A change keeps everything
  else the app stored in the schedule. Using a suggested schedule turns on the
  one the robot holds instead of adding a copy. Its rooms and cleaning mode can
  change only when encoding them again gives the stored bytes; otherwise they
  stay as they are, and Matic Map says so. A schedule whose state or key this
  version doesn't know is listed but not changed.
- **Zones.** An edit checks the map, the robot's state and that no command is
  under way, sends once, and waits until two reads in a row show it with every
  other zone as it was. A zone that changed in the app since Matic Map showed it
  is not removed. Adding a no-go or pass-through zone needs the robot on its dock
  and keeps half a metre around it free. Stair zones are left to the robot and
  the app.
