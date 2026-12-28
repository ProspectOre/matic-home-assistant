# Plan actions

[Action reference](actions.md) · [Cleaning guide](cleaning.md)

## Tiptoe for one room

In **Plans**, open a plan, expand a room, turn on **Tiptoe** and save.
The robot moves more quietly for that room even outside quiet hours. Leave it
off to follow the robot’s usual schedule. The same room can use different
settings in different plans. For `save_plan`, set `tiptoe: true` on the room
entry. Send `tiptoe: false` to remove an existing override.

The **Tiptoe** switch and **Tiptoe start** and **Tiptoe end** times on the
Home Assistant device control the daily schedule for the entire robot.
Times use the robot’s local clock and can span midnight.

If a selected room requests Tiptoe, Home Assistant runs rooms separately.
Home Assistant checks the robot’s time zone and quiet hours before each marked
room. If the schedule already covers setup and the full start and completion
timeouts, it stays in place. Otherwise, Home Assistant temporarily adjusts
quiet hours and waits for the robot to confirm Tiptoe is active. Without that
confirmation, the room does not start.
On exit Home Assistant restores the fields it changed, leaving different values
chosen in the Matic app alone. If communication fails, the Tiptoe switch's
`restoration_pending` attribute stays true, Matic Map's **Robot settings** says
so, and a Repair names the hours from before the room. Recovery resumes when Home
Assistant reconnects; if the Repair stays, set Tiptoe back in the Matic app.

## Plans

| Action | Fields and behavior |
| --- | --- |
| List cleaning plans (`list_plans`) | Returns saved plans with their rooms, custom areas, settings and IDs. |
| Preview next plan run (`preview_plan`) | Returns `plan`'s next order and settings, its `entries` (rooms and custom areas in run order) and a `preview_token` for Run plan, without running it. |
| Create or replace cleaning plan (`save_plan`) | Saves `name` and `rooms` (rooms and custom areas, in order). The ID comes from the name unless you pass `plan_id`. Saving an existing ID replaces that plan by default. |
| Delete cleaning plan (`delete_plan`) | Deletes `plan`; refused while it runs. |
| Reset Smart Order (`reset_plan_history`) | Clears which rooms `plan` has cleaned, so its next run starts over. `all_plans: true` does this for every plan and also clears each room's last-cleaned record. |
| Reset cleaning routine progress (`reset_room_cadence`) | Resets mopping, vacuum rotation or both (`modes`) for one `room_id`, or every room with a cleaning routine, in the required `plan`. |
| Delete shared routine (`delete_room_schedule`) | Removes one room's shared routine from every plan that uses it, given its `room_id` and current `expected_token` from Matic Map. Usual cleaning settings and cleaning history remain. |

Set `create_only: true` to reject a name or ID that already exists. Matic Map
uses this protection for new plans. Editing a saved plan keeps its ID.

`save_plan` also accepts `enabled` (default `true`), `run_behavior`
(`intelligent` for Smart Order, the default, or `ordered` for Saved order),
`return_to_base` (default `true`, preserved when you edit a plan in Matic Map),
`occupancy_aware`
(**Skip occupied rooms**, default `false`), `occupancy_sensors` (room ID to
`binary_sensor` overrides; see [occupied rooms](cleaning.md#occupied-rooms)) and
`before_after_photos` ([**Before and after photos**](before-after-photos.md),
default `false`). With photos on, `run_selected_plan` returns once the clean itself starts. Room items use the
robot's configured cleaning mode and coverage when omitted. Each saved room or
area entry may set
`smart_stop` (default `false`). Room entries may also set
`smart_stop_threshold` (integer 0 to 100, default 50); areas always finish when
their `smart_stop` is on. The legacy plan inputs `finish_current_room` and
`finish_current_room_threshold` remain accepted but are deprecated. They seed
entry settings only where those settings were not explicitly supplied.

### Cleaning routine and Smart Stop

These controls are independent. Frequency selects work before dispatch.
Smart Stop decides what to do if you stop the active room.

The following is a **room entry** in the `rooms` list for `matic_robot.save_plan`.
Saving replaces the whole list, so include every room and custom area to keep.

```yaml
- room: Kitchen
  cleaning_mode: vacuum
  coverage_setting: standard
  smart_stop: true
  smart_stop_threshold: 80
  cadence:
    scope: plan
    mop_every_n: 3
    coverage_every_n: 2
    periodic_coverage_setting: heavy_duty
```

- **This plan only** uses `scope: plan`, the action default. This example
  adds mopping every third clean and Heavy duty every second clean.
- **Shared across plans** uses `scope: shared`. Joining an existing shared room
  adopts its rules and progress. Preview the plan before running it.
- For the same clean every time, use `cadence: {scope: plan}` with no intervals.
  Omitting `cadence` on replacement can preserve the old policy.
- **Smart Stop** in this example finishes Kitchen if progress is at least 80%.
  Lower or unknown progress sends the robot to the dock immediately. Omitting Smart Stop fields on
  replacement preserves matching entries unless legacy inputs supply them.

For `matic_robot.clean_room_sequence`, `use_room_schedule: true` enables shared
tracking. Add `override_room_schedule: true` to keep your requested settings
while crediting compatible work. Only include each room once. See
[Which cleans count?](room-schedules.md#which-cleans-count).

Matic (Unofficial) 0.6 removed `select_plan`, `save_plan_room`, `move_plan_room` and
`delete_plan_room`. To change a plan's rooms, save the plan again with its whole
list or edit it in Matic Map. It also removed the default plan and `save_plan`'s
`select` field: name the plan to run instead. See
[Removed in 0.6](release-notes-0.6.0-beta1.md#removed-in-06).

### Custom areas in plans

Each item of `rooms` names either a `room` or a saved custom `area`, never
both. An area item takes optional `cleaning_mode` and `coverage_setting`
overrides, as Clean custom area does, and runs every time the plan runs. A plan can hold only areas. Saving checks that each area
exists and was drawn on the current map.

```yaml
data:
  name: Pet spots
  rooms:
    - room: Kitchen
    - area: Food bowls
      coverage_setting: heavy_duty
```

Smart Order ranks rooms and custom areas together by which have waited
longest; Saved order keeps their saved positions. A run or preview is refused
(`plan_area_missing`, `area_map_changed`) when one of its areas was deleted or
drawn on another map. Deleting an area removes it from every plan; it is
refused while it is a plan's only item, and Matic Map names those plans.

See [how a plan runs](cleaning.md#how-a-plan-runs) for room and area ordering.

Before an area starts, the run checks again that it is unchanged and on the
current map. An area counts as finished when Home Assistant sees the robot end
its part; the robot's own report for a drawn area carries no name and isn't
used. Areas never change room frequency counts. The `area_started`, `area_finished`,
`area_skipped` and `area_failed` [events](automation.md#events-and-observability)
report each. During a run, a waiting area can be skipped or moved and a cleaned
one added again; skipping the area being cleaned stops it and the run goes on
([changing a running clean](queue-changes.md)).
