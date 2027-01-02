# Automations

[Documentation](README.md) · [Actions](actions.md) · [Entities](entities.md)

Run a saved plan when everyone leaves, clean around a litter box after
it cycles, or react when a room finishes. Replace the example names, entities
and notification action with your own. To start a plan at set times, a
[schedule](schedules.md) in Matic Map is enough.

## Ready-to-import blueprints

These links always import the **0.6 beta 7** copies. For a stable installation,
use the [stable blueprints](https://github.com/ProspectOre/matic-home-assistant/blob/main/docs/automation.md#ready-to-import-blueprints).
For a newer beta, use that release’s guide. Review the inputs in Home
Assistant before creating an automation.

| Import blueprint | What it does |
| --- | --- |
| [Clean when everyone leaves](https://my.home-assistant.io/redirect/blueprint_import/?blueprint_url=https%3A%2F%2Fgithub.com%2FProspectOre%2Fmatic-home-assistant%2Fblob%2F4997f545c4358c572d8feefe519f031ad0ac1c55%2Fblueprints%2Fautomation%2Fmatic_robot%2Fclean_when_away.yaml) | Wait for everyone to leave. When anyone comes home, call **Stop cleaning**. |
| [Clean during quiet hours](https://my.home-assistant.io/redirect/blueprint_import/?blueprint_url=https%3A%2F%2Fgithub.com%2FProspectOre%2Fmatic-home-assistant%2Fblob%2F4997f545c4358c572d8feefe519f031ad0ac1c55%2Fblueprints%2Fautomation%2Fmatic_robot%2Fquiet_hours.yaml) | Set a start time and an optional battery check. |
| [Clean after pets leave](https://my.home-assistant.io/redirect/blueprint_import/?blueprint_url=https%3A%2F%2Fgithub.com%2FProspectOre%2Fmatic-home-assistant%2Fblob%2F4997f545c4358c572d8feefe519f031ad0ac1c55%2Fblueprints%2Fautomation%2Fmatic_robot%2Fpet_aware.yaml) | Start at most once a day. |
| [Clean on a schedule](https://my.home-assistant.io/redirect/blueprint_import/?blueprint_url=https%3A%2F%2Fgithub.com%2FProspectOre%2Fmatic-home-assistant%2Fblob%2F4997f545c4358c572d8feefe519f031ad0ac1c55%2Fblueprints%2Fautomation%2Fmatic_robot%2Froom_rotation.yaml) | Set a daily start time. For specific days or saved order, use [Schedules](schedules.md). |
| [Send firmware alerts](https://my.home-assistant.io/redirect/blueprint_import/?blueprint_url=https%3A%2F%2Fgithub.com%2FProspectOre%2Fmatic-home-assistant%2Fblob%2F4997f545c4358c572d8feefe519f031ad0ac1c55%2Fblueprints%2Fautomation%2Fmatic_robot%2Ffirmware_intelligence.yaml) | Choose the robot’s **Firmware check status** sensor. |
| [Photo trip on alert](https://my.home-assistant.io/redirect/blueprint_import/?blueprint_url=https%3A%2F%2Fgithub.com%2FProspectOre%2Fmatic-home-assistant%2Fblob%2F4997f545c4358c572d8feefe519f031ad0ac1c55%2Fblueprints%2Fautomation%2Fmatic_robot%2Fphoto_on_alert.yaml) | Send the robot to a room or spot after a sensor or alarm trips. |
| [Saved photo trip](https://my.home-assistant.io/redirect/blueprint_import/?blueprint_url=https%3A%2F%2Fgithub.com%2FProspectOre%2Fmatic-home-assistant%2Fblob%2F4997f545c4358c572d8feefe519f031ad0ac1c55%2Fblueprints%2Fautomation%2Fmatic_robot%2Fphoto_route.yaml) | Start a [saved trip](photo-routes.md) on a trigger. Optionally wait for everyone to leave. |
| [Floor hazard alert](https://my.home-assistant.io/redirect/blueprint_import/?blueprint_url=https%3A%2F%2Fgithub.com%2FProspectOre%2Fmatic-home-assistant%2Fblob%2F4997f545c4358c572d8feefe519f031ad0ac1c55%2Fblueprints%2Fautomation%2Fmatic_robot%2Ffloor_hazard_alert.yaml) | Report a new cord, cloth or possible pet waste after a clean. A follow-up photo sends the robot out again. |

The four cleaning blueprints wait for a trigger and start only if the robot
is idle or docked. They use **Smart Order** even on a plan set to Saved order.
Name the plan if you have several. Otherwise the clean won’t start and
**Settings > System > Repairs** names the automation. For copies imported
before 0.5.4, open **Robot blueprints need an update** there and choose
**Submit** to replace the removed action.

In **Clean when everyone leaves**, a named zone such as Work counts as away.
A person marked `home`, `unknown` or `unavailable` prevents the start.

Before using photos, [enable trips and exclude private rooms](photo-tours.md).
Photo alerts start with a text notification and add a pixelated preview
unless you select full resolution. Automatic alerts pause during a trip
and its cooldown. **Send robot again** and **Check again** can send the robot
out again during the cooldown. With an AI Task, the saved trip can limit
notifications to problems, uncertain or missing answers and incomplete trips.

## Clean action

Start cleaning (`matic_robot.clean`) takes room names or IDs, a cleaning mode,
vacuum coverage and ordering. Omit `rooms` for the whole floor ([all fields](actions.md#cleaning)).

```yaml
actions:
  - action: matic_robot.clean
    target:
      entity_id: vacuum.matic
    data:
      rooms: [Kitchen, Study]
      cleaning_mode: vacuum_and_mop
      ordered: true
```

When a script uses [`redo_last_clean`](robot-command-actions.md#repeat-the-last-clean),
set `params.expected_session_id` to the ID of the clean you reviewed. If the
command returns `redo_session_changed`, check the rooms again before retrying.

## Saved plans

[Create a plan](cleaning.md#saved-plans). Preview it with `matic_robot.preview_plan`,
then use its [Run button](entities.md#plan-and-area-buttons) or the action below.
Use a plan name or ID. Omit it only when there’s a single plan. Leave off
`run_behavior` to keep the plan’s order, or set `intelligent` for Smart Order
or `ordered` for saved order. [0.6 replaces two older actions](release-notes-0.6.0-beta1.md#removed-in-06).
`matic_robot.stop_intelligent_cleaning` follows [Smart Stop](cleaning.md#stopping-a-plan).

```yaml
actions:
  - action: matic_robot.run_selected_plan
    target:
      entity_id: vacuum.matic
    data:
      plan: Downstairs
      run_behavior: intelligent
```

<a id="painted-custom-areas"></a><a id="drawn-custom-areas"></a>

## Custom areas

[Save a custom area](cleaning.md#custom-areas), then call it by name.

```yaml
triggers:
  - trigger: state
    entity_id: binary_sensor.litter_box_cycle
    from: "on"
    to: "off"
actions:
  - action: matic_robot.clean_area
    target:
      entity_id: vacuum.matic
    data:
      area: Litter box
```

This sends no area events, and Cleaning finished doesn't name the area. To
react to a custom area by name, put it in a plan and use Plan area finished.

## Matic Cues

The `matic_robot_cues` event carries `device_id`, `entry_id` and `event_type`.
`intent_classified` also includes `intent`.

Event types include `disabled`, `ready`, `wake_word_detected`, `intent_processing`,
`intent_classified`, `intent_rejected`, `gesture_awaiting_pointed_target`,
`gesture_pointed_target_accepted`, `gesture_no_target_found`,
`gesture_facing_user`, `gesture_person_not_found`, `gesture_following`,
`following_started` and `following_stopped`.

Recognized commands include `clean`, `clean_all`, `dock`, `go_away`, `navigate`, `pause`,
`redo_last_clean`, `resume`, `sink_summon`, `stop`, `follow_person`,
`point_to_clean` and `unknown`. See [Cues data handling](privacy.md#matic-cues)
before automating the switch.

## Events and observability

For a [Room finished](automation-events.md) notification, listen for a
specific robot and room. Here the trigger waits for the hall to finish
during a plan, even if the robot has more rooms to clean.

```yaml
triggers:
  - trigger: event
    event_type: matic_robot_room_completed
    event_data:
      entity_id: vacuum.matic
      room: Hall
actions:
  - action: notify.mobile_app_my_phone
    data:
      message: "The hall is clean."
```

<a id="entity-contract"></a><a id="map-studio"></a><a id="plan-actions"></a><a id="payload-free-endpoint-inspection"></a><a id="firmware-snapshots"></a><a id="diagnosing-a-robot-error"></a><a id="room-statistics-and-the-recorder"></a><a id="fault-semantics"></a>

## More reference

[Entities, errors, and statistics](entities.md) · [Map controls](cleaning.md#matic-map) ·
[All action fields](actions.md) · [Firmware checks](firmware-compatibility.md)
