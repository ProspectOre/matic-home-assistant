# Schedules

Open **Matic Map > Plans > Schedules** as an administrator. Choose **Add**,
select a plan, rooms or a water refill, then pick the days and time. The
week view shows the next clean and a switch for each schedule.

| What runs | Whose clock? | If Home Assistant is off |
| --- | --- | --- |
| Saved plan | Home Assistant | Can start up to an hour late |
| Rooms or water refill | The robot | Runs independently. The Matic app shows the same schedule. |

To change *how* a room gets cleaned, edit its [cleaning routine](room-schedules.md).
For a start that depends on who’s home, use an [automation](automation.md).

## Avoid duplicate starts

- Turn off an existing automation before scheduling the same plan and time.
- Two plan schedules at the same time start that plan once. Adding an
  identical schedule enables it. Editing one to match another keeps one
  copy, off only if both were off.
- A **Suggested** schedule reserves no time until you choose **Use** or
  edit and save it. Removing one is permanent.
- If another person edits a schedule, review the refreshed list before
  trying again. Deleting a plan also deletes its schedules.

## If a plan didn’t start

Check the reason beside the schedule and look in **Activity**.

- **Waiting.** A clean is running or paused, the robot is offline, its lid
  is open, it needs attention, or every room is occupied. Home Assistant
  waits up to an hour. It won’t interrupt another clean.
- **Robot schedule first.** A room clean or refill within two minutes on
  either side takes priority. Only entries with a day and time count.
  If reading the schedules fails, the plan waits for a successful read.
  Firmware without schedule support can still run scheduled plans.
- **Skipped.** The plan is paused, needs attention, all rooms reached
  their [daily limit](room-schedules.md#daily-clean-limit), or the hour expired.

If a start might have reached the robot, Home Assistant won’t repeat it.
If the robot becomes busy or offline or the rooms become occupied before
any command goes out, the plan can still start within the original hour.
Waiting survives a restart.

When clocks change, a missing time moves forward to a valid time and a
repeated time runs once. Editing or enabling a schedule applies only to
future starts. [Check a robot schedule](native-schedule-diagnostics.md)
