# Working alongside the Matic app

Keep the Matic app for setup and mapping. It shares the robot with Home
Assistant, Matter, voice, gestures, the robot’s button and its schedules.
If a plan ends unexpectedly, open **Matic Map > Activity** and select the run.

## Who started or stopped a clean

Activity, the **Cleaning finished** event (`started_by`) and the cleaning
history sensor (`latest_started_by`) show what started the clean when known.
The robot groups Home Assistant starts with app starts. Home Assistant
recognizes the IDs it sent and marks them `home_assistant`. The robot picks
the ID for **Clean again**, so that clean uses the robot’s own record.

`finished` and `stopped` describe how the clean ended. A robot that gave up
on a spot can also report `stopped`. A stop alone doesn’t identify who
pressed it. Other reasons appear as `unknown`.

## A plan gives way

If another controller replaces or stops the task, the plan ends. It won’t
try to take the robot back. Activity can identify a replacement once robot
history shows a different task that began during the plan and outlasted it.
[Investigate an interrupted clean](activity-diagnostics.md).

| What Home Assistant sees | What the plan does |
| --- | --- |
| No reply before sending a room | Check three times, a second apart. Skip sending the command if all fail. |
| A reply without the expected task just after sending | Allow up to ten seconds for it to appear, then end as taken over. |
| No confirmation that cleaning started | Apply the start timeout. |
| Lost contact after starting, even while paused, charging or returning | Allow up to two minutes to reconnect within the completion timeout. Continue only with the same task. |
| A gap between rooms | Allow up to 12 minutes to settle, with the same two-minute limit on lost contact. |

A lost connection is recorded separately from a takeover. Confirmed work
keeps its credit. [Restart recovery](restart-recovery.md) explains how
the plan checks a command that may already have reached the robot.

## No conflicting commands

Home Assistant checks the current task before sending movement commands.
It confirms the result by reading the robot’s state. **Return to the dock
when finished** avoids a second dock command if the robot is already there
or heading back. [Queue changes](queue-changes.md) affect the current clean.

## Changes on the robot

Room, zone, map, schedule and setting changes in the Matic app appear in
Home Assistant. A same-name room can reconnect to a saved plan after a map
edit. Check [Repairs](troubleshooting.md#the-robot-and-the-map) for missing
rooms and areas.

An administrator can [edit rooms](rooms.md), [draw zones](zones.md), rename
the robot or a floor, delete photos and edit robot schedules. Home Assistant
reads back the change, waiting up to 45 seconds for photos. If it can’t
confirm the change, check the robot before retrying.

**Deleting a room or photo can’t be undone.** Automatic [trip photo
cleanup](clear-trip-photos.md) is off by default. Review
[what each change affects](robot-changes.md). Use the Matic app to delete
a floor, reset the robot’s map, shut down or factory reset.

## Schedules

Robot schedules run on the robot’s clock. A scheduled Home Assistant plan
waits for a clean already running or paused, and gives a robot schedule
within two minutes priority. After an hour it skips the start.
[Schedules](schedules.md) explains overlaps and missed starts.

If the two clocks differ at any point in the coming year, Home Assistant
raises a Repair. Set the robot’s time zone in the Matic app. Different
names for the same local time, including daylight saving changes, are fine.

## Firmware changes

The integration reads both Vacuum and Sweep as vacuuming. If a firmware
change repeatedly breaks a read, [firmware checks](firmware-compatibility.md)
raise a Repair. See the [protocol map](firmware-endpoint-map.md) for the
versions observed.
