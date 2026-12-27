# Working alongside the Matic app

Matic in Home Assistant shares the robot with the Matic app, the robot's
button, voice, gestures, Matter and the robot's own schedules. These rules keep
the two sides from fighting. Every change that reads robot state or sends a
command follows them, and its pull request says which rules it touches.

## The robot holds the truth

Rooms, zones, schedules, settings and maps are read from the robot, as it pushes
them or on a heartbeat. Home Assistant keeps no copy that could override them.
When the floor plan or room set changes in the app, saved plans follow a room
that came back under a new ID with the same name. Rooms with no clear
replacement are reported, as custom areas already are.

## Who started or stopped a clean

The robot records what started each clean (the app, a schedule, the button,
voice, a gesture, Matter or Atrium) and why it ended. The Cleaning finished
event (`started_by`), the cleaning sessions sensor (`latest_started_by`) and
Matic Map's Activity show what started it. The robot records a clean Home
Assistant sent as the app's, so those are recognized by the ID Home Assistant
gave them and read `home_assistant`. The robot picks the ID of a **Clean
again**, so that one shows the robot's record. They show the stop reason as
`finished` or `stopped`, the two values matched to known runs; anything else
reads `unknown`. Giving up on a spot is also recorded as `stopped`. Who stopped
a clean, and the other reasons such as a schedule
replacing the task, wait for their own captures. Field numbers come from the
decompiled app and captures, never from guesses.

## A plan gives way

A managed plan owns the robot only while it runs. If the app, voice, the button
or a native schedule starts, stops or replaces its task, the plan ends as taken
over, including when a native schedule replaces the task. It never sends
another command to win the robot back. The plan saves which robot task was
its own. Once the robot's history holds a different task that began during
the plan and outlasted it, Activity and the assistant's run history name what
started that task. A Stop that starts no new task names nothing.

A robot that stops answering, or whose current task can't be read, ends the
plan as connection lost, not taken over. A different active task is still a
take-over, and so is an answer without the started task during the readback
right after a room is sent. The plan never sends a command to a robot it
can't read, and credits no room it couldn't verify. How long it waits depends
on where the plan is:

- Before a room is sent, it reads the robot's task three times, a second
  apart. If none of those reads is answered, the room isn't sent.
- Right after a room is sent, it waits up to 10 seconds for the robot to show
  the task it started. If the robot answers without showing that task, the
  plan ends as taken over.
- Until the robot reports that it started, the plan's start timeout applies.
  Once it has, even during a read of its task, a robot that stops answering
  gets the reconnect window below even if the start timeout runs out
  meanwhile; a robot that answers without confirming its task still ends at
  the start timeout.
- Once the task has started, including while the robot returns, pauses or
  charges, it waits as long as [restart recovery](restart-recovery.md) waits
  to reconnect, two minutes, within the room's completion timeout. It goes on
  if the robot comes back with the same task.
- Between rooms, while the plan waits up to 12 minutes for the robot to
  settle before the next one, a silent robot gets the same two minutes. The
  next room isn't sent, unless the robot refused it on the way home and may
  have taken it after all. The plan keeps the rooms it verified.

## No conflicting commands

Motion commands go out only when the robot is free or Home Assistant holds the
task, under the existing command leases. The robot sends no acknowledgement for
user commands (the app's acknowledged-command call is unused), so Home Assistant
confirms a command by the state it reads back. At the end of a plan, **Return
to the dock when finished** sends DOCK only when the robot is away from the
dock and not already heading there. When the last state it pushed shows it
away, Home Assistant reads its state again first; if that read fails, the
pushed state decides. [Queue changes](queue-changes.md)
act on the robot's own queue. The guide describes their confirmation and
physical-test limits.

## Writes are explicit, checked and reversible

An administrator can rename the robot, a floor or a room, edit rooms, delete a photo,
add and remove no-go, pass-through, carpet and hard-floor zones, and add, change, turn
on or off or remove a schedule, from Matic Map. Home Assistant writes these only from
that direct action, never from an automation, with one exception an administrator turns
on: clearing trip photos, below. None of the app's write commands carries a revision or
confirmation, so after each write Home Assistant reads the data back, for up to 45
seconds with photos, and reports a write that does not show up as not confirmed. It
never sends one twice. Deleting a map or floor, factory reset and shutting down stay
in the app.

- **Updates and restarts.** The app offers both at any time. Home Assistant
  refuses them while the robot cleans, is paused, drives, maps or charges to go
  on with a clean, and while a plan runs, because an automation can press them
  with nobody there. A restart also waits for a running update.
- **Brush roll.** A question answered in the app is withdrawn here, and an
  answer to a question the robot no longer asks is not sent.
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

## Native schedules and plans don't collide

The schedules calendar shows the robot's own runs and the plans Home Assistant
starts. Home Assistant never edits or turns off a native schedule as a side
effect of anything else.

A scheduled plan never replaces a clean that is under way or paused, whoever
started it, and lets a robot schedule set for the same couple of minutes go
first. It starts once the robot is free, or is skipped after an hour.

The robot starts its schedules on its own clock. When its time zone gives a
different local time than Home Assistant's at any point in the coming year,
Home Assistant raises a Repair, and clears it once the two match. Two names for
the same clock, such as `US/Pacific` and `America/Los_Angeles`, count as a
match. Changing the robot's time zone stays in the app.

## Shared words

Use the app's names for rooms, floors, modes and coverage: Vacuum, Mop, Vacuum
and mop; Quick, Optimal, Heavy duty. App 1.181 renamed the VACUUM mode to SWEEP;
values written by either side read the same.

## Protocol drift is visible

The app's protocol list stops at version 27 while current firmware reports 28.
The [firmware compatibility checks](firmware-compatibility.md) raise a Repair
when a field Matic uses changes, and each new collection goes into the
[endpoint map](firmware-endpoint-map.md) with the protocol version it was seen
on.
