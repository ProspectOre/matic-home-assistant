# Working alongside the Matic app

Keep the Matic app for setup and mapping. It shares the robot with Home
Assistant, Matter, voice, gestures, the robot’s button and its schedules.
If a plan ends unexpectedly, open **Matic Map > Activity** and select the run.

Code that reads robot state or sends a command must follow these rules.
Name the rules affected in the pull request.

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

A lost connection is recorded separately from a takeover. Never send a
command when the plan can’t read the current task. Credit only rooms the
plan verified. [Restart recovery](restart-recovery.md) explains how to
check a command that may already have reached the robot.

## No conflicting commands

Use the command lease for movement. Send a command only if the robot is free
or Home Assistant owns the task. The robot doesn’t acknowledge commands, so
read its state to confirm the result. **Return to the dock
when finished** avoids a second dock command if the robot is already there
or heading back. [Queue changes](queue-changes.md) affect the current clean.

## Changes on the robot

Always use the robot’s current rooms, zones, maps, schedules and settings.
Never overwrite them with a cached copy. After a map edit, a same-name
room can reconnect to a saved plan. Check [Repairs](troubleshooting.md#the-robot-and-the-map)
for missing rooms and areas.

- Require a direct administrator action in Matic Map to rename a robot,
  floor or room, [edit rooms](rooms.md), [change zones](zones.md), delete
  a photo or add, edit, enable, disable or remove a cleaning or refill
  schedule on the robot.
- Never let automations make these edits. The only exception is automatic
  [trip photo cleanup](clear-trip-photos.md), which an administrator must
  explicitly enable.
- Send each edit **once**. Read the data back to confirm it, allowing up
  to 45 seconds for photo deletion. If the change doesn’t appear, report
  it as unconfirmed. Never resend the write.

**Deleting a room or photo can’t be undone.** Review
[what each change affects](robot-changes.md). Use the Matic app to delete
a floor, reset the robot’s map, shut down or factory reset.

## Schedules

Never create, change, disable or delete a robot schedule as a side effect
of another action. Home Assistant keeps its plan schedules separately.

Robot schedules run on the robot’s clock. A scheduled Home Assistant plan
waits for a clean already running or paused, and gives a robot schedule
within two minutes priority. After an hour it skips the start.
[Schedules](schedules.md) explains overlaps and missed starts.

If the two clocks differ at any point in the coming year, Home Assistant
raises a Repair. Set the robot’s time zone in the Matic app. Different
names for the same local time, including daylight saving changes, are fine.

## Firmware changes

Use the app’s names for rooms, floors, cleaning modes and coverage. Read
both Vacuum and Sweep as vacuuming. Verify fields against the app and
robot captures. Record each new collection and its observed version in the
[protocol map](firmware-endpoint-map.md). If a firmware change repeatedly
breaks a read, [firmware checks](firmware-compatibility.md) raise a Repair.
