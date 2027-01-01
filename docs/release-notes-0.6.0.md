# Matic 0.6

Guides: [Matic Map](map.md), [schedules](schedules.md), [features](features.md), [actions](actions.md) and [entities](entities.md).

Make a backup and read [Before you update](release-notes-0.6.0.md#before-you-update) first.
0.6 has no default plan, and 14 entities, 6 actions and 4 vacuum attributes are gone.

## Highlights

**New look**

- **A redesigned Matic Map.** **Home**, **Plans**, **Photos** and **Activity** each have a
  tab, and the robot's status stays in view above them. The layout fits a phone, a tablet
  and a desktop.
- **Much higher quality maps.** The floor, walls and furniture are solid surfaces, where 0.5
  drew dots.
- **A live robot in 3D.** It turns as it drives, and the floor it has cleaned is drawn in
  behind it.
- **A dashboard card** with the live map, the robot's status and your saved plans.
  [Add the card](dashboard-card.md).

**Run it**

- **Start a plan at set times, without an automation.** Plans, rooms and water refills share
  one week view at the top of **Plans**. [Schedules](schedules.md)
- **Change a running clean.** Skip a room or custom area, clean one next, or clean one again.
  [Changing a running clean](queue-changes.md)
- **Skip occupied rooms.** A plan can leave out rooms whose occupancy or presence sensor is on
  when the run starts.
- **Send the robot** to a room, a spot or the sink without cleaning, or have it clean one
  stain.
- **Stop and Pause act at once**, also while a clean is still starting.

**See it**

- **Watch a clean again.** Open a clean in **Activity** and play back the robot's path on the
  map.
- **Photo trips.** Tap the map where the robot should go, point the camera and take a photo.
  Add more spots to make a trip, and save it to use again. [Photo trips](photo-tours.md)
- **Before and after photos.** A plan can photograph each room before the clean and again
  after it, from the same spot. [How it works](before-after-photos.md)
- **Hear about cords, cloth and pet waste** the robot found on the floor, and in which room.
  [Floor hazards](floor-hazards.md)

**Set it up**

- **Draw zones.** Draw a no-go or pass-through zone in any shape, or tell the robot a floor is
  carpet or hard floor.
- **Edit the map.** Merge, split, delete and rename rooms, and map a floor.
  [Editing rooms](rooms.md), [mapping a floor](map-a-floor.md)
- **Robot care.** Install firmware updates, restart the robot, and get alerts for a full bag,
  a dirty brush roll and maintenance. [Robot care](robot-care.md)
- **Spanish and French.** The translations are automatic and no Spanish or French speaker has
  checked them yet; [report anything that reads wrong](https://github.com/ProspectOre/matic-home-assistant/issues).

The beta notes describe each change in full:
[beta 1](release-notes-0.6.0-beta1.md), [beta 2](release-notes-0.6.0-beta2.md),
[beta 3](release-notes-0.6.0-beta3.md), [beta 4](release-notes-0.6.0-beta4.md),
[beta 5](release-notes-0.6.0-beta5.md) and [beta 6](release-notes-0.6.0-beta6.md).

## Before you update

0.6 requires **Home Assistant 2026.10 or later**.

1. **Be on 0.5.4 or later.** From anything older, install 0.5.4 and restart once first.
2. **Back up Home Assistant** and check that the backup completed. Restore that backup
   to go back to 0.5. Installing 0.5.1 or 0.5.2 over 0.6 can erase saved
   [map history](upgrade-drill.md#below-the-floor) even if setup fails.
3. **Let the robot finish and dock.** A plan that the update interrupts carries on where it
   can, or ends without credit for rooms Home Assistant can't confirm.
   [Restart recovery](restart-recovery.md)
4. **Update Matic (Unofficial) in HACS**, then restart Home Assistant. For a manual install,
   unpack `matic_robot.zip` from the release into `custom_components/matic_robot`.
5. **Open Matic Map** and check that the live map loads.

Your plans, cleaning routines, custom areas, history and saved maps carry over. Check these
afterwards:

- **Automations that run a plan without naming it.** There is no default plan any more. On a
  robot with several plans the action now fails and cleans nothing, and a Repair names the
  automation. Each plan has its own **Run** button.
  [What changes](release-notes-0.6.0-beta1.md#the-default-plan-and-default-custom-area)
- **Removed entities and actions.** Update the automations, scripts, dashboards and templates
  that use one. [What to use instead](release-notes-0.6.0-beta1.md#removed-in-06)
- **Automations that wait for a plan to finish.** `run_selected_plan` and
  `clean_room_sequence` now return once the robot has the first command. Add `wait: true` to
  wait for the end.
- **Actions without a cleaning mode or coverage** now use the robot's cleaning defaults, where
  0.5 used vacuum and mop with standard coverage.
- **Automations that start a plan at set times** keep working. If you add a schedule for the
  same plan and time, turn the automation off, or the plan can run twice.
- **Scripts and dashboards for people who aren't administrators.** Saving or deleting a plan,
  resetting its history or room schedules, and the firmware research actions now refuse them,
  also through a script they run. For other actions they need control of every entity the
  target names, not only the vacuum. Automations with no user behind them still work.
- **Who sees the map.** Everyone in the household can open Matic Map. To keep it to
  administrators, disable the robot's `Map` camera. [Privacy](privacy.md#map-access) Someone
  who isn't an administrator can open a saved photo only while they can see the
  **Latest photo** image.
- **Custom areas saved before 0.5** that 0.5 never updated must be redrawn. A
  Repair lists them, and plans that use them won't run until they are.
- **Assistant tools** see only a robot whose vacuum is exposed under **Settings > Voice
  assistants > Expose**.

The beta 1 notes have [the full list](release-notes-0.6.0-beta1.md#before-you-update).
Some `vacuum.send_command` commands still work but go away in 0.7.
[Deprecated commands](release-notes-0.6.0-beta1.md#deprecated-removed-in-07)

**From a beta**, make a backup first. Check the [beta 6 changes](release-notes-0.6.0-beta6.md)
and, if you use beta 4, the [beta 5 changes](release-notes-0.6.0-beta5.md).

## New in beta 6

- **Visit** on the device page opens that robot in Matic Map, even if you haven't set a Home Assistant URL.
- You can choose rooms as soon as both map layers are ready, even if a docked robot sends no more updates.
- Enlarged text on a small screen leaves room to select a room, scroll the panel and reach Pause and Stop.
- Moving the map reuses room labels and the positions of the controls. Ride along stops updating the compass when the robot stops.
- Reconnecting to a robot skips duplicate map updates. Switching users cancels the remaining work from the previous connection.
- The setup and photo screens explain how to connect a robot and take a first photo.
- Back cancels a pending map or photo link. The plan editor asks before discarding unsaved changes.
- If a parked robot’s location is unclear after a photo trip, the clean won’t start. Try again when the robot is docked.
- Home Assistant theme changes take effect while the map is idle. The selected tab stays open when the same robot reconnects.
- A docked robot waiting for the result of the last clean now explains why a new clean has to wait.
- The plan editor loads the brush controls when you start drawing. Editing a large area reuses unchanged strokes and room calculations.

## Fixed since beta 4

- A room you skip and then add back with **Clean room again** counts for the plan again.
- Adding another room during a plan no longer costs the plan's own rooms their credit.
- Finished rooms stay in **This clean** when the robot's queue can't be read for a moment.
- On Home Assistant 2027.1 and later, downloaded diagnostics leave names, entity IDs and links
  to your automations out of Repairs. [What the file holds](privacy.md#diagnostics)

## Not yet tried on a real robot

Much of 0.6 ran on real robots during the beta. These parts pass on the simulated robot only.
If one goes wrong for you, please
[open an issue](https://github.com/ProspectOre/matic-home-assistant/issues/new/choose).

- **Changes that can't be undone:** deleting a room and regenerating room labels. Don't try
  them on a room or map you want to keep.
- **Mapping:** **Map this floor**, **Find its place** and a whole new room.
- **Plans:** a long plan from start to finish, charging in the middle of one, a water refill
  in the middle of a mop, a saved plan following a merged room, and the fixes since beta 4.
- **Schedules:** a scheduled plan being skipped, a restart around its time, and one set for
  the same minute as the robot's own schedule.
- **Photos and hazards:** before and after photos in several rooms or on a wet floor, and the
  pet waste alert with its photo.
- **Robot care:** installing an update, the brush roll answers and the holiday songs.
- **Drawn pass-through, carpet and hard floor zones.** Round ones worked on a robot.
- **Going back to 0.5** from a backup ran on test copies, not on a home in use.

The [beta 1](release-notes-0.6.0-beta1.md#not-yet-tried-on-a-real-robot),
[beta 2](release-notes-0.6.0-beta2.md#not-yet-tried-on-a-real-robot),
[beta 3](release-notes-0.6.0-beta3.md#not-yet-tried-on-a-real-robot),
[beta 4](release-notes-0.6.0-beta4.md#not-yet-tried-on-a-real-robot),
[beta 5](release-notes-0.6.0-beta5.md#not-yet-tried-on-a-real-robot) and
[beta 6 notes](release-notes-0.6.0-beta6.md#not-yet-tried-on-a-real-robot) have the full lists.

## Thanks

Thanks to everyone who tried the betas, and to:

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
