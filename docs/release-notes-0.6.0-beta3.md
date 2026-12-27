# Matic 0.6 beta 3

These are the changes since [beta 2](release-notes-0.6.0-beta2.md). If you are coming from
0.5, read [Before you update](release-notes-0.6.0-beta1.md#before-you-update) and
[everything new in 0.6](release-notes-0.6.0-beta1.md) first, then the beta 2 notes.

## Automations

- **Why the robot is returning.** The vacuum's new `returning_from` attribute says
  whether the robot drives home from a clean (`clean`), from a water refill (`sink`) or
  from a room or spot you sent it to (`visit`). It also works for cleans and refills
  started in the Matic app or by a schedule.
  [How to use it](returning-from.md).
- `going_to` also says `sink` when the Matic app or a schedule sends the robot there, if
  the robot reports that drive.

## Before you update from an earlier beta

- **Make a backup first.** Beta 3 replaces beta 2, which HACS then no longer offers, so
  you go back by restoring that backup.
- **From beta 1**, also read
  [what to check first](release-notes-0.6.0-beta2.md#before-you-update-from-beta-1): an
  automation and a new schedule for the same plan and time can run it twice.

## Not yet tried on a real robot

If something goes wrong for you, please
[open an issue](https://github.com/ProspectOre/matic-home-assistant/issues/new/choose).

- **`returning_from`** on trips started in the Matic app or by a schedule, after a clean
  with a refill in the middle, and when nobody refills the robot at the sink. Cleans,
  refills and **Go to room** started from Home Assistant were tried on an earlier build.
- What the [beta 2 notes](release-notes-0.6.0-beta2.md#not-yet-tried-on-a-real-robot)
  list as untried.

## Thanks

Thanks to @thurstonsand for testing beta 1 and beta 2 on two robots and for asking to tell
a drive home after a clean from one after a refill.
[Beta feedback #864](https://github.com/ProspectOre/matic-home-assistant/issues/864).
