# Matic 0.6 beta 4

These are the changes since [beta 3](release-notes-0.6.0-beta3.md).

## Matic Map

- **Merge, split and delete rooms.** An administrator can now tap a room, then **Edit
  room**. The robot's own map changes, so the Matic app shows the same rooms. The card names
  the saved plans to check afterwards. [How to do it and undo it](rooms.md).

## Photos

- **Clear trip photos off the robot.** Every photo a trip takes also stays on the robot,
  so regular trips slowly fill its storage. With this switch on, under **Photo privacy**,
  the robot keeps its 40 newest trip photos, for up to 14 days, and Home Assistant deletes
  older ones from it once they are saved here. If you already use photo trips, it is off
  until you turn it on. [What is kept and what goes](clear-trip-photos.md).

## Schedules

- **Suggested schedules.** Matic Map shows the schedules the robot suggests. Press **Use**
  to turn one on, or change it first. [Schedules](schedules.md)

## Robot care

- **Install updates and restart.** **Install** on the firmware entity starts a waiting
  update and shows its progress. A new **Restart** button restarts the robot.
- **Brush roll.** When the robot asks for its brush roll to be cleaned, or how it looked, a
  Repair asks the same and sends your answer.
- **Holiday music.** A new control plays the robot's holiday songs in their season.
  [Robot care](robot-care.md)

## Not yet tried on a real robot

- **Merging, splitting and deleting rooms** has run on the simulated robot only. Try it on
  a room that is easy to put back, and check the map in the Matic app afterwards.
- **Clearing trip photos.** Deleting one photo at a time works on a real robot. Deleting
  several together, by themselves, has run on the simulated robot only.
- **Robot care.** Installing an update, restarting, the brush roll answers and the holiday
  songs have run on the simulated robot only.
