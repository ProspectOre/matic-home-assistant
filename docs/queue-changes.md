# Change a running clean

[Plans](cleaning.md) · [Actions](actions.md) · [Results](native-cleaning-results.md)

## Matic Map

Open **Home > This clean**. The list shows finished stops, where the robot
is cleaning and what comes next. Tap the arrow on a room or area to see
available changes. Opening the menu leaves the queue alone.

| Choose | What changes for this clean |
| --- | --- |
| **Skip** | Drop a waiting stop or leave the current one. To end the whole run, use **Stop** instead. |
| **Clean next** | Move a waiting room directly behind the current room. A later part of a plan has [different timing](#custom-areas-and-later-parts). |
| **Clean again** | Repeat a waiting or current room in place, or add a finished room at the end. |
| **Apply settings** | Change mode or coverage for a waiting room. **Restart room** starts the current room over with the new settings. |
| **Add a room** | Add a room outside the list, starting with your cleaning defaults. |

Edits to mode and coverage stay in draft until you apply them. The saved
plan stays the same. Wait for confirmation before making another change.
If a change times out, check the queue. Home Assistant won’t retry it.

The current part follows the robot’s queue. Driving through a room doesn’t
make it the target. If the queue is stale or unavailable, edits wait for
fresh data. Areas started outside a plan can’t be changed here.

## Plan runs

A check mark means the plan confirmed that stop. **Waiting for its result**
means the robot dropped the room from its queue before the result arrived.
Finished rooms from a clean started in the Matic app leave the list.

- **Skip** keeps a room or area due and records **Skipped** in run history.
  **Clean again** in the same part can undo a skip once confirmed. The room
  counts if cleaned in the plan’s mode. A skip from a later part stands.
- A room added outside the plan gets no result in that plan.
- The robot’s updated record can omit earlier rooms. Home Assistant credits
  [work it observed](native-cleaning-results.md#rooms-finished-before-a-queue-change)
  before the change, but can’t confirm a coverage level such as Heavy duty.

### Custom areas and later parts

A [part](cleaning.md#how-a-plan-runs) is a group of consecutive rooms or a
single custom area. Later parts wait in Home Assistant. A change to one
saves immediately, survives a restart and sends nothing to the robot yet.

- **Skip** drops the waiting area or room.
- **Clean next** puts it first after the *whole current part*.
- **Clean again** adds a current or completed area at the end with its own
  settings unless you change them. It can’t repeat a stop in a waiting part.

### The area being cleaned

**Skip** saves the change, then tells the robot to stop that area. The action
returns before the robot stops. The plan continues to the next part without
docking. In a real-robot test the next room started about 12 seconds later.

After a restart, the plan keeps the skip and stops the area again if needed.
It can continue only if robot history confirms that just this area ran since
it started. If the area was first, that history is missing and the plan ends.

## Limits

- Wait until the robot is cleaning on the current map. Changes can be
  unavailable between rooms and for about 30 seconds after a room change
  or restart. Smart Stop can wait up to two minutes.
- An active area can’t move. Wait until cleaning starts to skip it. Rooms
  in the robot’s queue can’t change while it cleans an area.
- Only queued stops can move or be skipped. The next part can’t change
  during the transition. Smart Stop clears all waiting work.
- For the last remaining room or active area, use **Stop**.

## Automations

Call `matic_robot.skip_room`, `matic_robot.clean_room_next` or
`matic_robot.clean_room_again`. Target the vacuum and pass a room or plan
area by unique name or ID. With `vacuum.send_command`, use the same command
without the `matic_robot.` prefix.

```yaml
actions:
  - action: matic_robot.skip_room
    target:
      entity_id: vacuum.matic
    data:
      room: Kitchen
```

**Clean again** keeps the room’s mode and coverage while they’re known.
Override them with `cleaning_mode` and `coverage_setting` (`coverage` in
`params` for `vacuum.send_command`). Supply both for a room no longer in
the robot’s plan, such as one from an earlier part.

Robot queue changes usually take under 20 seconds and time out after 45.
Stop ends the wait. Pause leaves it pending. Each change sends
`matic_robot_queue_changed` with the action, room or area ID and name,
plus `run_id` during a plan. A skipped room in the active part sends
`matic_robot_room_skipped` when the run settles. Later rooms and custom
areas send their [skip events](automation-events.md) when the skip saves.
