# Matic 0.6

**Back up Home Assistant and [check your automations](release-notes-0.6.0.md#before-you-update).**
The default plan, 14 entities, 6 actions and 4 vacuum attributes go away in 0.6.

## Highlights

- [Matic Map](map.md) puts Home, Plans, Photos and Activity around a live
  3D map. Replay a clean or add the map and plan buttons to a [dashboard](dashboard-card.md).
- [Schedule plans](schedules.md) alongside rooms and refills. [Skip occupied
  rooms](cleaning.md#occupied-rooms) and [change the queue](queue-changes.md)
  during a clean. [Try a plan for short trips out](features.md).
- Send the robot to a room, spot or sink, or [clean a stain](robot-command-actions.md#clean-a-stain).
  [Save photo trips](photo-routes.md), compare [before and after](before-after-photos.md)
  and get [floor hazard alerts](floor-hazards.md).
- [Edit rooms](rooms.md), [draw zones](zones.md), [map a floor](map-a-floor.md)
  and check [robot care](robot-care.md) reminders.
- French and Spanish translations are automatic and still need review
  by fluent speakers. [Report a wording issue](https://github.com/ProspectOre/matic-home-assistant/issues/new/choose).

## Before you update

1. Use **Home Assistant 2026.10 or later**. If your integration is older
   than **0.5.4**, install 0.5.4 and restart first.
2. **Make a backup and check that it completed.** To go back, restore it.
   Installing 0.5.1 or 0.5.2 over 0.6 can [erase map history](upgrade-drill.md#below-the-floor)
   even if setup fails.
3. Let the robot finish and dock. [An interrupted plan](restart-recovery.md)
   can lose credit for rooms whose results can’t be confirmed.
4. Update **Matic (Unofficial)** in HACS or unpack `matic_robot.zip` into
   `custom_components/matic_robot`. Restart Home Assistant.
5. Open Matic Map. Check the live floor, plans, custom areas, saved maps and
   history. Review **Settings > System > Repairs**. Redraw pre-0.5 areas
   that were never updated in 0.5 before running affected plans.

### Automations and dashboards

| Check | What to change |
| --- | --- |
| Multiple plans | [Name the plan](release-notes-0.6.0-beta1.md#the-default-plan-and-default-custom-area) or use its Run button. An ambiguous start fails and creates a Repair. |
| Removed actions or entities | Update scripts, dashboards and templates using the [replacement list](release-notes-0.6.0-beta1.md#removed-in-06). [Some commands retire in 0.7](release-notes-0.6.0-beta1.md#deprecated-removed-in-07). |
| Wait for completion | Add `wait: true` to `run_selected_plan` or `clean_room_sequence`. Otherwise they return after the first command reaches the robot. |
| Mode or coverage omitted | Check the robot’s cleaning defaults. These now supply missing values. |
| Scheduled starts | Turn off any automation that starts the same plan at the same time as a schedule. |
| Shared controls | Saving or deleting plans, resetting history or room schedules and firmware research require an administrator, even through scripts. Other actions check every target entity. Automations with no user still work. |
| Maps and photos | Review [Map camera and Latest photo access](privacy.md#map-access). The live map can show the inside of your home. |
| Assist | Expose the vacuum under **Settings > Voice assistants > Expose**. |

## New in beta 7

During a clean, choose **Coverage**, **Wi-Fi** or **Off** in [Layers](map.md#wi-fi-signal).
You can check the signal between cleans without changing whether coverage
appears on the next clean in the same panel. [Beta 7 notes](release-notes-0.6.0-beta7.md)

## New in beta 6

**Visit** opens the right robot. Room selection works as soon as the map
loads, even on a quiet dock. Larger text leaves Pause and Stop within reach.
Panning and drawing reuse work, and reconnecting keeps the current tab.
If a photo trip ends with the robot’s location unclear, wait until it docks
before cleaning. [All beta 6 changes](release-notes-0.6.0-beta6.md)

## Fixed since beta 4

Adding a skipped room back restores its chance to count. Adding another
room preserves credit for the original ones. Finished rooms stay visible
during brief queue failures. Home Assistant 2027.1 and later omit names,
entity IDs and automation links from [Repairs in diagnostics](privacy.md#diagnostics).

## Not yet tried on a real robot

- **Deleting rooms and regenerating room labels can’t be undone.**
  These, mapping a floor, finding the robot’s place and adding a whole
  room still need hardware checks.
- Long plans, mid-run charging and refills, following a merged room,
  recent queue fixes, schedule conflicts, skipped starts and restarts
  near a scheduled start.
- Multi-room or wet-floor photos, missed stops, app takeover during a
  clean and a pet waste alert with its photo.
- Firmware installation, brush roll answers, holiday songs and drawn
  pass-through, carpet and hard-floor zones. Round zones worked on a robot.
- Restoring a pre-upgrade backup has been tested on isolated copies only.

The beta notes list the changes and remaining checks for
[beta 1](release-notes-0.6.0-beta1.md), [beta 2](release-notes-0.6.0-beta2.md),
[beta 3](release-notes-0.6.0-beta3.md), [beta 4](release-notes-0.6.0-beta4.md),
[beta 5](release-notes-0.6.0-beta5.md), [beta 6](release-notes-0.6.0-beta6.md)
and [beta 7](release-notes-0.6.0-beta7.md).

## Thanks

Thanks to everyone who tested the betas and helped fix these issues.

- @thurstonsand for testing on two robots and asking to tell a drive home after a clean from
  one after a refill ([#864](https://github.com/ProspectOre/matic-home-assistant/issues/864)).
- @parkerbxyz for reporting what happens to a plan when a room is removed, and for the Smart
  Stop request ([#517](https://github.com/ProspectOre/matic-home-assistant/issues/517),
  [#519](https://github.com/ProspectOre/matic-home-assistant/issues/519),
  [#615](https://github.com/ProspectOre/matic-home-assistant/issues/615)).
- @simplytoast1 for the newer pairing IDs
  ([#607](https://github.com/ProspectOre/matic-home-assistant/issues/607),
  [#608](https://github.com/ProspectOre/matic-home-assistant/pull/608)).
- @d01 for finding why a dropped connection could interrupt the reconnect
  ([#731](https://github.com/ProspectOre/matic-home-assistant/pull/731)).
