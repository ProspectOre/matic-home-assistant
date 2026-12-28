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

An administrator can rename the robot, a floor or a room, edit rooms, delete a
photo, add and remove no-go, pass-through, carpet and hard-floor zones, and add, change,
turn on or off or remove a cleaning or refill schedule, from Matic Map. Home
Assistant writes these only from that direct action, never from an automation,
with one exception an administrator turns on: [clearing trip
photos](robot-changes.md). None of the app's write commands carries a revision
or confirmation, so after each write Home Assistant reads the data back, for up
to 45 seconds with photos, and reports a write that does not show up as not
confirmed. It never sends one twice. Deleting a map, deleting a floor, factory
reset and shutting down stay in the app.

[Changes on the robot](robot-changes.md) says what each one checks, and how to
undo it.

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
