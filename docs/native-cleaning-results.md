# Cleaning results

[All guides](README.md) · [Automation events](automation.md#events-and-observability) ·
[Interrupted cleaning](activity-diagnostics.md)

The robot records a vacuum result and a mop result for every room it is sent
to: **completed**, **partial**, **unattempted** or unknown, each with a
duration. The integration counts a room as cleaned only from that record, with
[one exception](#rooms-finished-before-a-queue-change).

## What counts as cleaned

- A vacuum-and-mop clean needs both modes completed with a duration above zero.
  A vacuum-only or mop-only clean needs that one mode.
- Visiting a room, docking or the whole clean ending does not mark a room
  cleaned. A missing result does not say why a room was skipped.
- A stop followed by docking can succeed while unfinished rooms stay due. The
  robot can report a stopped room as completed, so a plan also checks that it
  still owned the clean and how the clean ended
  ([interrupted cleaning](activity-diagnostics.md)).
- Partial or completed work changes a room's place in the rotation;
  unattempted work does not.

For completion automations, use `matic_robot_room_completed` or the room's
**Last cleaned** sensor. The `latest_mode_results` attribute is live only and
is not recorded.

## Plans

A plan runs in one or more parts ([how a plan runs](cleaning.md#how-a-plan-runs)):
consecutive rooms share one and each custom area gets its own. Each room is checked against the robot's record of
the part that plan started, so a partly finished part counts only its completed
rooms. Each part carries an ID the plan chose, and only the robot's record
with that ID counts. A new record the integration can't decode withholds
credit. A record with no such ID keeps plans from starting, with
`reason_code: native_history_incomplete`, until the robot drops it.

The robot's summary of a custom area names no room or area. An area counts as
finished when the part the plan started for it ends normally while the plan
still owns the robot. One whose record says the robot never cleaned it, or that
the clean was cancelled, gets no credit: `matic_robot_area_failed` fires with
`reason_code: area_not_cleaned` and the plan goes on. A finished area updates
that area's history, never a room's schedule. **Plan finished** reports
`completed` when every room has a result and every area's part has ended. Its
`reason_code` is then `all_rooms_verified`, or `all_rooms_settled` when a room
was skipped or the robot couldn't clean a room or an area.

## Cleans started outside Home Assistant

Room **Last cleaned** and **Last clean duration** also count cleans started in
the Matic app or by a robot schedule, when the robot reports a completed mode
with a duration above zero. These cleans never create a plan run.

**Count app-started cleans**, on by default in the integration's options, also
lets them advance [shared cleaning counts](room-schedules.md).

- Counting starts when the option is turned on, with no backfill. Turning it
  off keeps earlier counts. Creating or rebinding a shared routine starts a
  new count.
- A clean counts only with a known starter, matching floor and room, a finished
  ending and completed modes with durations. Cancelled, partial and unclear
  records never count.
- Cleans Home Assistant started are never counted a second time this way.
- Confirmed mopping restarts the shared mop count, even when early.
  Imported results do not confirm vacuum coverage, so a due vacuum rotation
  stays due. An imported result never clears an explicit one-time request.
- Each room keeps up to 1,024 completion and reset records. Past that, progress
  can't be confirmed and its shared routines wait until you reset both
  room-schedule counters. Saved plans and run history are kept.

History matches the robot's own IDs for the clean, the floor and the room, so a
record from another floor never updates the active floor's rooms and a renamed
room keeps its history. An unknown room ID never falls back to a name. Older
records without IDs match only a unique room name on a single known floor, so
on a home with more than one floor only records that name the active floor
count. `statistics_source` on each sensor says which kind of match was used
(`robot_native_mode_result_identity_match` or
`robot_native_mode_result_room_name_match`), and
`native_statistics_blocked_reason` says why a statistic is withheld. Reading
history twice never counts work twice, and a newer partial clean does not erase
an older completed one.

## Rooms the robot could not reach or finish

When a plan sends the robot to a room it cannot enter, such as one behind a
closed door, the robot leaves it out. When it gets in but cannot cover the
whole floor, it cleans what it can and moves on. The integration reads the
record of the clean it started. In a record that finished, a room with every
requested mode **unattempted** was unreachable; a room with some mode attempted
but not every requested mode **completed** was partly cleaned. The Matic app
shows a single-room record like either one as **Area inaccessible**. A room the
plan took out of the queue for Smart Stop, or the owner skipped, is neither.

The room closes as **Couldn't reach** or **Partly done** without credit and
stays due, and the plan moves on to the next room. A partly cleaned room keeps
its turn in the rotation, as partial work always does, and counts toward its
[room schedule](room-schedules.md#understand-progress-and-results) as the modes
the robot started; an unreachable one gets its turn back and counts nothing. `matic_robot_room_skipped`
fires with `reason_code: room_unreachable` or `room_partly_cleaned` and
`cause: robot`. A run whose other rooms all completed ends `completed` with
`reason_code: all_rooms_settled`, the same as a run with an owner-skipped room.

Any other ending still ends the plan with `reason_code: native_task_ended`: a
clean the user or the robot cancelled, or one with no stop reason. Only a
different active task is reported as
`native_task_taken_over`; a robot that stops answering ends the plan with
`connection_lost`. [Protocol notes](protocol-notes.md#cleaning-history-coverage_session_history)
has the fields behind this. A clean that finished unseen after a pause counts too.

## Rooms finished before a queue change

When a clean's queue changes, the robot's record of it lists only the rooms on
the last list it was sent. A room finished before a **Skip**, **Clean next**,
**Clean again** or Smart Stop is in no record. A plan counts it as cleaned when
Home Assistant saw the robot clean there, with a cleaning phase during at least
30 unbroken seconds in the room, and then move on to the next room by itself.
A room it only drove through doesn't count, and neither does a skipped one. If
the record names the room, the record decides.

- `matic_robot_room_completed` then carries `reason_code: cleaning_observed`, and
  so does `matic_robot_room_reconciled` for a late record. **Last cleaned** is
  when the robot was last seen cleaning there, and **Last clean duration** is
  unknown until the room's next clean. Estimates don't change.
- Home Assistant can't tell if the robot left part of such a room uncleaned.
- A restart before the change keeps the credit, unless the robot left the room
  during it or up to 30 seconds before. A change in the Matic app gives none.

## Durations and estimates

- A room's **Last clean duration** uses the robot's work time for that room
  when the result has it, otherwise the active time Home Assistant tracked.
  The newest result wins, and a plan's result wins a tie.
- The robot's own **Last clean duration** is the latest clean from start to
  end, so it can differ from the room figures.
- Durations are stored in seconds. Rooms show minutes and whole cleans hours by
  default; changing the unit changes nothing else.
- **Current room expected duration** is the median of up to the last seven
  confirmed durations for that room with the same cleaning mode and coverage.
  It and **Current room estimated progress** stay unknown until three exist.
  Progress stops at 100% and never marks a room finished.

## History for assistants

The administrator-only assistant history has the same per-mode detail. Supply
`cleaning_mode` so the completion flags and durations match the work that was
asked for; without it the flags can be empty. A finished event keeps the
robot's own room summary, labelled as such, beside separate vacuum, mop and
combined completion counts. That summary does not say which mode a plan asked
for.
