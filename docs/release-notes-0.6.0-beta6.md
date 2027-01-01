# Matic 0.6 beta 6

Open the robot’s device page and choose **Visit** to go straight to its
[Matic Map](map.md). You can now choose rooms as soon as the map is ready,
even if the robot is quiet on the dock.

## Before you update

**Make a Home Assistant backup first.** Beta 6 replaces [beta 5](release-notes-0.6.0-beta5.md)
in HACS. Keep the backup in case you need to go back.

- You need Home Assistant 2026.10 or later. We also tested with 2027.1.0b0.
- **From 0.5**, read [Before you update](release-notes-0.6.0-beta1.md#before-you-update)
  for changes to plans, actions and entities.
- **From beta 1**, check for a [duplicate schedule](release-notes-0.6.0-beta2.md#before-you-update-from-beta-1).
  An automation and a schedule for the same plan and time can start two cleans.

## On the map

![Matic Map showing a kitchen due for mopping, a Smart Order plan and a live cleaning queue](https://raw.githubusercontent.com/ProspectOre/matic-home-assistant/151acb417baea0c5bd1e56a2d0a94cafb3693ca7/docs/images/matic-map.png)

*Choose rooms, preview a plan and follow a clean in a simulated home.*
[Set up an away plan](https://github.com/ProspectOre/matic-home-assistant/blob/151acb417baea0c5bd1e56a2d0a94cafb3693ca7/docs/features.md) · [Browse the guides](https://github.com/ProspectOre/matic-home-assistant/blob/151acb417baea0c5bd1e56a2d0a94cafb3693ca7/docs/README.md)

- **Start on the right robot.** Visit uses your current Home Assistant session.
  You don’t need to set a Home Assistant URL. Back or Cancel stops a pending
  switch, and you can keep editing a plan before leaving it.
- **Use larger text on a small screen.** You can scroll the queue and reach
  Pause and Stop without shrinking the text.
- **Move around a large map.** Panning reuses room labels and control positions.
  The plan editor loads its drawing tools when you need them and reuses
  unchanged strokes as you draw.
- **Pick up where you left off.** Reconnecting to the same robot keeps the
  current tab open. When Home Assistant restarts, the panel shows that it’s
  reconnecting. Changing users clears the previous session’s map.

## Photos and cleaning

- The first photo check explains how to choose a spot. If a trip ends early,
  you can still open the pictures it took. If the gallery fails to load, retry
  without leaving the panel.
- A missed [before photo](before-after-photos.md) can still be followed by a
  clean if the robot is idle and hasn’t started another task.
  If the panel can’t confirm where the robot is parked, the clean won’t start.
  Check the robot’s current task and try again when it’s docked.

## Not yet tried on a real robot

We tested the map with synthetic rooms on a tablet and a phone. We used a
simulated robot for the cleaning and photo checks. Multi-room photo trips,
missed stops and switching to the Matic app during a clean still need checks
with a real robot. The [earlier hardware checks](release-notes-0.6.0-beta5.md#not-yet-tried-on-a-real-robot)
remain open. Deleting rooms and regenerating room labels can’t be undone.

If you run into trouble, [open an issue](https://github.com/ProspectOre/matic-home-assistant/issues/new/choose)
with your Home Assistant version and the steps that led to the problem.
