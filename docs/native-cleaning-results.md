# Cleaning results

[Activity](map.md#activity) · [Events](automation-events.md) · [Interrupted cleaning](activity-diagnostics.md)

**Smart Order** considers which rooms had a turn. **Last cleaned** records
completed work. A room the robot partly cleaned can move back in the order
while its last completed date stays the same.

## What counts as cleaned

The robot records vacuuming and mopping separately. Each required mode
must be complete with a positive duration. A vacuum-and-mop room needs both.
Entering the room, docking or ending the run alone can’t prove completion.

For automations, use `matic_robot_room_completed` or **Last cleaned**. The
`latest_mode_results` attribute is available live only. An incomplete result
never erases an earlier completed clean.

## Plans

Home Assistant checks each [part](cleaning.md#how-a-plan-runs) against the
robot’s record with the matching ID. A plan must still own the clean and
check how it ended. This matters because the robot can mark a room complete
even after a stop. An unreadable record withholds credit. A missing task ID
can block starts with `native_history_incomplete` until that record expires.

A custom area has its own part. It counts when that part ends normally
under the plan’s control. An area cancelled or never cleaned gets
`matic_robot_area_failed` with `area_not_cleaned`. Its history is separate
from room counts.

**Plan finished** can say `completed` after every room and area has a result,
including skips. Look for `all_rooms_verified` if every room needs to be
confirmed. `all_rooms_settled` can include a skipped or unsuccessful stop.

## Cleans started outside Home Assistant

Confirmed work from the Matic app or robot schedules updates room times
without creating a plan run. **Count app-started cleans** also advances
[shared cleaning counts](room-schedules.md#which-cleans-count) by default.

- Counting starts when enabled. Turning it off preserves earlier counts.
  Creating or reconnecting a shared routine starts a new count.
- Counts require a known source, matching floor and room, normal finish
  and completed modes with positive durations. Reading a result again
  or recognizing a Home Assistant start never doubles it.
- A confirmed mop resets its count, even early. Imported work can’t confirm
  a vacuum level or clear an explicit one-time request.
- Each room keeps up to 1,024 completion and reset records. At the limit,
  reset both counts to resume shared routines. Plans and history stay saved.

History follows the robot’s clean, floor and room IDs through renames.
Unknown room IDs never fall back to names. Older records without IDs
need a unique name on a single known floor. With several floors the record
must identify the active one. Check `statistics_source` for the match and
`native_statistics_blocked_reason` for missing statistics.

## Rooms the robot could not reach or finish

| Result | Meaning | Next run |
| --- | --- | --- |
| **Couldn’t reach** | The robot attempted none of the requested modes. Check for a blocked doorway. | Keeps its turn. No work counts. |
| **Partly done** | It started work but didn’t finish all requested modes. | Uses its turn. Some work can advance the [cleaning routine](room-schedules.md#understand-progress-and-results). |

Neither updates **Last cleaned**. The plan moves on and sends
`matic_robot_room_skipped` with `cause: robot` and `room_unreachable` or
`room_partly_cleaned`. Skips by the user and Smart Stop are separate.

Cancellations and unknown endings can close the plan with
`native_task_ended`. A different active task gives `native_task_taken_over`.
Lost contact gives `connection_lost`. [How the robot reports a clean](protocol-notes.md#cleaning-history-coverage_session_history)

## Rooms finished before a queue change

The robot’s final record can omit earlier rooms after **Skip**, **Clean next**,
**Clean again** or Smart Stop. If it still names a room, its result decides.
Otherwise Home Assistant can count an earlier room only if it saw at least
30 continuous seconds in that room including cleaning, then saw the robot
move on by itself. Driving through, a skipped room or an edit in the Matic
app earns no credit.

- Completion and late confirmation events use `reason_code: cleaning_observed`.
  **Last cleaned** uses the last observed cleaning time. Duration stays
  unknown until next time. Estimates stay unchanged.
- Home Assistant can’t tell whether the robot missed part of the room or
  confirm the vacuum level. A restart can lose credit if the robot left
  during it or in the preceding 30 seconds.

## Durations and estimates

A room’s **Last clean duration** uses the robot’s work time when available,
otherwise the active time Home Assistant observed. The newest result wins.
A plan wins a tie. Whole-clean duration runs from start to finish. Both are
stored in seconds, displayed as minutes for rooms and hours for whole cleans
by default.

**Current room expected duration** uses the median of up to seven confirmed
durations with matching mode and coverage. It and estimated progress stay
unknown until three are available. Even 100% is an estimate.

## History for assistants

[Administrator tools](assistant-tools.md) report per-mode details. Supply
`cleaning_mode` to get matching completion flags and durations. Without it,
flags may be empty. The robot’s summary in a finished event is separate
from the vacuum, mop and combined counts. It can’t tell you what a plan requested.
