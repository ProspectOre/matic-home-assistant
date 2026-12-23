# Action reference

[Automations and examples](automation.md) · [Cleaning guide](cleaning.md)

Run saved plans, preview room order, clean custom areas and manage room
settings from Home Assistant automations or Developer tools > Actions.

All actions use the `matic_robot` domain and target the robot's vacuum entity:
name the vacuum, its device, or an area, floor or label that holds it. If a
robot in the target is unavailable, the action fails and sends nothing to
any robot. A user who isn't an administrator needs control of every entity the
target names. Room and plan fields accept a name or an ID. Names match regardless of case, an
ID wins over a name, and a name that matches more than one room is refused.
ID fields (`preview_token`, `expected_run_id`, `plan_id`, `revision`), timeouts
and `stop_now` are hidden until you turn on **Advanced mode** in your Home
Assistant user settings. The full schema is in
[services.yaml](../custom_components/matic_robot/services.yaml).

## Cleaning

| Action | Fields and behavior |
| --- | --- |
| Start cleaning (`clean`) | Optional `rooms` (up to 100), `cleaning_mode`, `coverage_setting` and `ordered` (default `false`). Omit rooms for the whole floor; omit mode or coverage to use the Default cleaning mode and Default vacuum coverage settings. |
| Clean room sequence (`clean_room_sequence`) | `rooms` (up to 100, in order), each a `room` with optional `cleaning_mode` and `coverage_setting`; omitted values use the robot defaults. Or `all_rooms: true` for every room on the current floor, with the robot defaults. Optional `return_to_base` (default `true`). Matic Map's **Clean everything** and **Choose rooms** use this action. |
| Preview room sequence (`preview_room_sequence`) | Takes the same fields and returns each room's effective settings and due work, and a `preview_token`, without starting cleaning. Administrators only. |
| Clean custom area (`clean_area`) | Required `area` (name or ID); optional `cleaning_mode` and `coverage_setting`; omitted values use the robot defaults. |
| Clean a stain (`clean_stain`) | One circle on the current map, as a dry or wet stain. Matic Map uses it; see [Clean a stain](robot-command-actions.md#clean-a-stain). |
| Run plan (`run_selected_plan`) | Runs `plan` the way it is saved. Optional `run_behavior` picks the order for this run instead: `intelligent` (Smart Order) starts with the rooms and custom areas that have waited longest, and `ordered` (Saved order) goes top to bottom. Optional `preview_token` from Preview next plan run refuses the run if the plan changed since, or if `run_behavior` asks for a different order than the preview showed. |
| Stop cleaning (`stop_intelligent_cleaning`) | Stops the running plan and docks, following its Smart Stop setting. See [stopping a plan](#stopping-a-plan). |

0.6 replaced Run Smart Order and Run saved order with Run plan's `run_behavior`.
[Removed actions](release-notes-0.6.0-beta1.md#removed-in-06) lists the rest and their replacements.

Clean room sequence and Run plan return once the robot has the run's first
command, with the run's `run_id` in the response. A refusal, such as a plan
already running or a robot that can't take the command, fails the action. The
run then goes on without the action, even if its automation stops, until Stop
cleaning; [Plan finished](automation-events.md) reports how it ended. Add
`wait: true` to return only when the run ends and fail the action when the run
fails, as both actions did before 0.6.

```yaml
actions:
  - action: matic_robot.run_selected_plan
    target:
      entity_id: vacuum.matic
    data:
      plan: Downstairs
    response_variable: run
  - wait_for_trigger:
      - trigger: event
        event_type: matic_robot_plan_finished
        event_data:
          run_id: "{{ run.run_id }}"
```

Sequence actions support `use_room_schedule` (add due shared work) and
`override_room_schedule` (keep settings); matching cleans count. Clean room sequence accepts `preview_token` and refuses stale runs.

Leave `plan` empty only while the robot has one plan. With several, the action fails, and a Repair
names the automation or script that called it. List cleaning plans returns every plan's name and ID.
Cleaning modes: `vacuum`, `mop`, `vacuum_and_mop`. Vacuum coverage: `quick`, `standard` (Optimal),
`heavy_duty`; it does not change mopping, so use Double-pass mopping for an extra mop pass. Use Home
Assistant's vacuum actions to pause, resume and dock; `vacuum.clean_area` cleans the rooms linked to
the Home Assistant Areas you pick, with the default mode and coverage.

Omitted fields use **Default cleaning mode** and **Default vacuum coverage**.
This changes automations relying on vacuum+mop and standard. Set both fields
explicitly to preserve an automation's previous behavior.

### Stopping a plan

Stop never starts another room. Smart Stop is per-entry, off by default, with
no plan-wide control. With Smart Stop off, Stop docks immediately without
checking progress. A room finishes first if estimated progress reaches its
threshold (50% by default). If progress is unknown, only 0% finishes the room.
Enabled areas always finish. While a room finishes, `stop_now: true` with `expected_run_id`
(`run.run_id` for Rooms cleaned by plans) acts as **Stop now and dock**.
`include_unmanaged: true` also stops one-time or Matic app cleans when no plan
runs.

## Sink refill

See [sink refill](robot-command-actions.md#sink-refill).

## Go to room

See [go to room](robot-command-actions.md#go-to-room).

## Stay put and emotes

See [stay put and emotes](robot-command-actions.md#stay-put-and-emotes).

## Photo checks

**Run photo check** (`matic_robot.run_photo_tour`) photographs up to 12 rooms
or saved viewpoints and returns each photo. Actions also save and delete
viewpoints and [routes](photo-routes.md). Checks are off until you
enable them in the integration's privacy and safety settings. See
[Photo checks](photo-tours.md) for the fields, an example and the safety checks.

## Repeat the last clean

See [repeat the last clean](robot-command-actions.md#repeat-the-last-clean).

## Skip, clean next or clean again

**Skip room**, **Clean room next** and **Clean room again** change the clean
that is running. See [Changing a running clean](queue-changes.md).

## Plans

See [plan actions](plan-actions.md) for plan management, custom areas and settings.

<a id="custom-areas-in-plans"></a>
See [custom areas in plans](plan-actions.md#custom-areas-in-plans).

## Advanced actions

Developer actions start with "Advanced:" so they list together.

| Action | Fields and behavior |
| --- | --- |
| Advanced: Inspect robot data (`inspect_hermes_endpoint`) | Reads the size and a checksum of one `endpoint` item, never its contents. Optional `limit` is 1 to 256 (default 32). Items that hold keys or passwords are blocked. |
| Advanced: Record firmware snapshot (`firmware_snapshot`) | See [Firmware snapshot](#firmware-snapshot). |
| Advanced: Choose firmware investigator (`firmware_investigator`) | Sets which connected agent researches firmware reports; `manual` stops automatic research. Administrators only. |
| Advanced: Update firmware notification (`firmware_notification`) | Acknowledges, marks as delivered or checks again for one `report_id` and `revision`. Used by the Matic: Send firmware alerts blueprint. |

```yaml
actions:
  - action: matic_robot.inspect_hermes_endpoint
    target:
      entity_id: vacuum.matic
    data:
      endpoint: wifi_status
      limit: 1
    response_variable: inspection
```

## Firmware snapshot

`firmware_snapshot` reads all 40 robot data items that hold no keys or passwords and returns
firmware and protocol versions, item status and counts, checksums and shape
changes since the last snapshot. Up to 52 snapshots are kept locally. See
[firmware compatibility](firmware-compatibility.md).

## Errors

Every refusal names what to fix, for example "This plan is turned off. Turn it
on in Matic Map, then try again." Messages never include internal error text.
