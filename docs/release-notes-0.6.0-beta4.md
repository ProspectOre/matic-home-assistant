# Matic 0.6 beta 4

These are the changes since [beta 3](release-notes-0.6.0-beta3.md).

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

## Photos

- **Clear trip photos off the robot.** Every photo a trip takes also stays on the robot,
  so regular trips slowly fill its storage. With this switch on, under **Photo privacy**,
  the robot keeps its 40 newest trip photos, for up to 14 days, and Home Assistant deletes
  older ones from it once they are saved here. If you already use photo trips, it is off
  until you turn it on. [What is kept and what goes](clear-trip-photos.md).

## Not yet tried on a real robot

- **Merging, splitting and deleting rooms** has run on the simulated robot only. Try it on
  a room that is easy to put back, and check the map in the Matic app afterwards.
- **Clearing trip photos.** Deleting one photo at a time works on a real robot. Deleting
  several together, by themselves, has run on the simulated robot only.
- **Floor hazards.** The marks are read from real maps, but the alerts and the map have run
  on the simulated robot only. Still to check: whether each one sits exactly where the item
  lies, and whether the robot clears its mark once you pick the item up.
