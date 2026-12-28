# Robot care

[Entities](entities.md)

## Brush roll

When the robot asks for its brush roll to be cleaned, or asks how it looked, Home
Assistant raises a Repair with the same question. Answer it there or in the
Matic app; it clears once the robot stops asking.

## Holiday music

**Holiday music** plays *Oh Hanukkah*, *Deck the Halls* or *Jingle Bells* on the
robot, and shows a song started in the Matic app. It appears once the robot
offers its songs, which it does only in that season, and is unavailable for the
rest of the year.

## Firmware and restart

While the robot reports an update, **Install** on the firmware entity starts it
and shows how much has arrived. The robot also installs updates by itself. An
update that failed shows as waiting again.

The latest version is the release the robot names. A robot that names none reads
"Newer than" the installed version (or "Newer firmware" if that is unknown), in
Home Assistant's language. **Skip** lasts until that text changes. Without a
named release that is after the robot installs firmware or when Home Assistant's
language changes, so a second update offered before the robot installs the first
stays skipped. With no installed version, Home Assistant shows the update's
state as unknown, so there is nothing to skip. The device page shows the
software and hardware versions.

**Restart** restarts the robot. Install and Restart refuse while the robot is
cleaning, paused or driving, or a plan or photo trip runs. Shutting it down stays in
the Matic app.
