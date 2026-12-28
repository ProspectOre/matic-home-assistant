# Matic 0.6 beta 4

These are the changes since [beta 3](release-notes-0.6.0-beta3.md). If you are coming from
0.5, read [Before you update](release-notes-0.6.0-beta1.md#before-you-update) and
[everything new in 0.6](release-notes-0.6.0-beta1.md) first, then the
[beta 2 notes](release-notes-0.6.0-beta2.md).

## Floor hazards

- **Hear about cords, cloth and pet waste.** The robot marks them on its own map. After
  each clean, Home Assistant now tells you which are new and in which room, shows them in
  Matic Map as 🔌, 👕 and 💩, and lists what to pick up first on a plan's page. The **Floor hazard alert**
  blueprint sends them to your phone, with a photo of pet waste if you want one.
  [How it works](floor-hazards.md).

## Matic Map

- **Merge, split and delete rooms.** An administrator can now tap a room, then **Edit
  room**. The robot's own map changes, so the Matic app shows the same rooms. The card names
  the saved plans to check afterwards. [How to do it and undo it](rooms.md).
- **Map a floor.** When the robot stands on a floor it doesn't know, Matic Map offers to map
  it, or to let the robot find its place on a floor it mapped before. To add a new room, tap
  a spot near it and choose **Map from here**. [Map a floor](map-a-floor.md)
- **Regenerate room labels.** Under **Robot settings**, the robot can divide its floor into
  rooms again. This resets the edges and names of the rooms, and the schedules in the Matic
  app, and can't be undone.

## Photos

- **Clear trip photos off the robot.** Every photo a trip takes also stays on the robot,
  so regular trips slowly fill its storage. With this switch on, under **Photo privacy**,
  the robot keeps its 40 newest trip photos, for up to 14 days, and Home Assistant deletes
  older ones from it once they are saved here. If you already use photo trips, it is off
  until you turn it on. [What is kept and what goes](clear-trip-photos.md).
- **Before and after photos.** Turn this on in a plan, and the robot photographs each room
  before the clean and again after it, from the same spot. The clean's page in Activity
  shows the two side by side. It needs photo trips to be on.
  [How it works](before-after-photos.md).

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

## Before you merge or split a room

The robot can give the room a new ID, even when its name stays the same.

- **Plans, room history and room sensors** follow a room that keeps its name. A plan with a
  room whose name is gone gets a Repair. A room's schedule in a plan starts over.
- **Saved photo spots and photo trips** don't follow. Save the ones in that room again.
- **No-photo rooms** don't follow either. If one is gone from the map, Home Assistant takes
  no photos until you choose the rooms again under **Photo privacy**. After a split, check
  that both parts are chosen.

[More about editing rooms](rooms.md#plans-photos-and-history)

## Before you update from an earlier beta

- **Make a backup first.** To go back to an earlier beta, restore that backup.
- **From beta 1**, also read
  [what to check first](release-notes-0.6.0-beta2.md#before-you-update-from-beta-1): an
  automation and a new schedule for the same plan and time can run it twice.

## Tried on a real robot

Each of these ran on one robot, with firmware v189.8:

- **Map from here**, including **Stop** on the way and at the spot.
- **Splitting a room and merging it again.** The room was in no saved plan.
- **Before and after photos** in a plan with one room.
- **The floor hazard alert**, with a cable left on the floor.
- **Clearing trip photos**, three at once.
- **Restart.**

## Not yet tried on a real robot

If something goes wrong for you, please
[open an issue](https://github.com/ProspectOre/matic-home-assistant/issues/new/choose).

- **Deleting a room** has run on the simulated robot only, and Home Assistant can't undo it.
  Don't try it on a room you want to keep.
- **A saved plan following a merged room** has run on the simulated robot only. Check your
  plans afterwards.
- **Mapping and room labels.** **Map this floor**, **Find its place**, regenerating room
  labels and mapping a whole new room with **Map from here**. Regenerating can't be undone,
  so don't try it on a map you want to keep.
- **Before and after photos** in several rooms, on a floor that was just mopped, and when you
  press **Stop** during the photos.
- **Floor hazards.** Whether the robot clears its mark once you pick the item up and it cleans
  there again, and the pet waste alert with its photo.
- **Robot care.** Installing an update, the brush roll answers and the holiday songs.
- **Suggested schedules.** The robot we tested on suggested none.
- What the [beta 3](release-notes-0.6.0-beta3.md#not-yet-tried-on-a-real-robot) and
  [beta 2 notes](release-notes-0.6.0-beta2.md#not-yet-tried-on-a-real-robot) list as untried.
