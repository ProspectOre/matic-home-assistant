# Changing a running clean

[Actions](actions.md) · [Automations and examples](automation.md)

While the robot is cleaning, three actions change what it does next, as the
queue sheet in the Matic app does. Each takes the target vacuum and one `room`:
a room, or during a plan run one of its custom areas, by name or ID. A name
shared by two rooms, or by a room and an area, is refused.

| Action | `vacuum.send_command` command | What it does |
| --- | --- | --- |
| Skip room (`matic_robot.skip_room`) | `skip_room` | Drops a waiting room, or the room being cleaned, from this clean. |
| Clean room next (`matic_robot.clean_room_next`) | `clean_room_next` | Moves a waiting room to right after the room being cleaned. |
| Clean room again (`matic_robot.clean_room_again`) | `clean_room_again` | Gives the room new passes. A waiting room or the current one is redone in place; a finished room is added at the end. |

Clean room again keeps the room's modes and vacuum coverage unless you pass
`cleaning_mode` or `coverage_setting` (`coverage` in `params` for
`vacuum.send_command`). When the robot's plan no longer holds the room, for
example a room from an earlier part of a plan run, pass both.

```yaml
actions:
  - action: matic_robot.skip_room
    target:
      entity_id: vacuum.matic
    data:
      room: Kitchen
```

For a room in the robot's queue, the action returns once the robot's own plan shows
the change, usually within 20 seconds, and fails if the robot doesn't confirm it
within 45 seconds. A Stop ends that wait, a Pause doesn't. Every change fires
`matic_robot_queue_changed` with `action`, `room_id` and `room` (`area_id` and
`area` for a custom area) and, during a plan run, its `run_id`.

## Matic Map

While a clean is active, Matic Map's Home shows it as one list, **This clean**:
what is done, the room or custom area the robot is on, then what follows. The
card above names the place, such as **Cleaning Kitchen**. The read is private to
the selected robot and is polled only during a live clean.

- The part the robot is on comes from the robot's own queue, in robot order,
  with each room's known mode and coverage. If that readback is unavailable or stale,
  the remaining stops are unknown, and the list says so. Queue edits wait for
  fresh data. While the robot drives through another room, the list stays on
  the room it is going to or has just cleaned.
- During a plan run, the parts after it follow in run order: their rooms and
  custom areas, each with its mode and coverage.
- During a plan run, a room or custom area stays in the list with a tick once
  the run confirms it. The robot can drop a room from its queue before the run
  has a result, and then the room says **Waiting for its result**. Skipped rooms
  and areas are left out. A clean started in the Matic app has no such record, so
  its finished rooms leave the list.

The list never changes order before Home Assistant confirms a change. While
a change is pending, another change cannot be sent. After a timeout, check
the robot’s queue before making another change. Nothing retries automatically. A custom area cleaned outside a plan run, for example one started in
the Matic app, is named but can't be changed here.

Select the arrow on a room or custom area to open its menu. It offers only the
changes that row can take: **Skip**, **Clean next** or **Clean again**. Opening a
menu doesn't change the queue. If the robot refuses a change, the row says why.

Changing a room’s mode or coverage creates a draft. You can open another room's
menu and come back to it while that visit is still waiting. Choose **Apply settings** for
a waiting room or **Restart room** to start the current room over. The list shows the robot’s
confirmed settings until the change comes through. These changes apply to this clean only. The saved plan stays the same.

For the custom area being cleaned, **Skip** moves on and **Clean again** adds it
to the end of the run. **Add a room** adds one that isn't in the list. It starts from
your default cleaning mode and coverage and sends them through `clean_room_again`. A custom area
keeps its own settings unless you change them. The controls wait for confirmation,
then a notice says what changed.

## Plan runs

A plan run keeps ownership of the clean. A room skipped during a plan run is
recorded as skipped: it gets no completion credit, fires `matic_robot_room_skipped`
with the run's `run_id` when the run settles, and stays due for the next run. Run
history shows it as **Skipped**. **Clean room again** in the same part undoes the skip
once the robot confirms it, and the room counts if cleaned in the plan's mode. Skipped
from a later part, it stays **Skipped**. A room not in the plan gets no result there.

After any change, the robot's record of the clean lists only the rooms on the
new list, so the run counts the rooms finished before it [from what Home Assistant saw](native-cleaning-results.md#rooms-finished-before-a-queue-change).
Rooms are then credited as cleaned but not with their coverage setting (for example, Heavy duty).

### Custom areas and later parts

A plan run sends each custom area, and each run of rooms between areas, to the
robot as a part of its own ([how a plan runs](cleaning.md#how-a-plan-runs)).
A custom area, or a room in a part that hasn't started, isn't in the robot's
queue yet, so these actions change the parts the run has left to send. The
robot is sent nothing, and the action returns at once.

- **Skip** drops the waiting area or room from this run. A skipped area gets
  no completion credit, keeps its turn in the plan's rotation and fires
  `matic_robot_area_skipped`; run history shows it as **Skipped**. A skipped
  room is recorded as above, and fires `matic_robot_room_skipped` right away.
- **Clean next** moves the area or room to the start of the parts still
  waiting, right after the part the robot is on.
- **Clean again** adds a custom area this run is cleaning or already cleaned
  to the end of the run, with the area's own settings unless you pass
  `cleaning_mode` or `coverage_setting`. An area or room that is still waiting
  is refused.

The change is saved with the run, so a run that resumes after a Home Assistant
restart keeps it.

### The area being cleaned

**Skip** of the custom area the robot is cleaning ends that area and moves on.
The skip is saved with the run first, and then the robot is sent STOP, which
ends the area's own task. Once that task has ended, the run starts its next
part as it does after an area ends on its own, without docking in between. The
area is recorded as skipped, as above, and fires `matic_robot_area_skipped`
when the skip is saved. The action returns once the skip is saved, before the
robot has stopped.

This STOP is not the vacuum's Stop: the run goes on, and Home Assistant does
not wait out the robot's stop countdown or send it to the dock. If Home
Assistant restarts before the next part starts, the run resumes with the area
skipped and stops it again if it is still running. The next part starts after
a restart only when the robot's history shows nothing but the area since it
started; an area that was the run's first part has no such history, so that
run ends.

Tried on a real robot, it set off for the next room about 12 seconds after the
skip, without a trip to the dock.

## Limits

- The robot must be cleaning a room on the current map. Between rooms, and
  for about 30 seconds after it names another room or after a restart,
  a change is refused. Smart Stop waits up to two minutes instead.
- The custom area the robot is cleaning can't be moved. It can't be skipped
  while its part is still starting; try again once the robot is cleaning it. Rooms in the robot's queue can't be changed while it is in a
  custom area.
- A room or area the run hasn't been asked to clean can't be skipped or moved.
  Between two parts of a plan run, while the robot finishes one part and
  before it starts the next, the next part can't be changed.
- After Smart Stop is asked to finish the current room or area, nothing is
  left waiting to change.
- Skipping the only room left is refused; stop the clean instead. So is
  skipping the area being cleaned when no part of the run follows it.
- Skip and Clean room again match recordings of the Matic app's own changes on
  a live robot. Clean room next matches the app's encoder and reordered the
  rooms in a real robot's queue.
