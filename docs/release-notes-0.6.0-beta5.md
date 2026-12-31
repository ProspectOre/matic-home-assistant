# Matic 0.6 beta 5

These are the changes since [beta 4](release-notes-0.6.0-beta4.md). If you are coming from
0.5, read [Before you update](release-notes-0.6.0-beta1.md#before-you-update) and
[everything new in 0.6](release-notes-0.6.0-beta1.md) first.

## Home Assistant 2027.1

- **Ready for the 2027.1 beta.** All tests pass on 2027.1.0b0, and Matic no longer logs a
  warning there about an old vacuum name. 2026.10 is still the oldest version that works.
- **Less private detail in diagnostics.** Home Assistant adds the texts of three saved Repairs
  to a file you get with **Download diagnostics**. On 2027.1 and later, the names, entity IDs
  and links to your automations are left out of them. Earlier versions still include them, so
  read the file before you share it. [What the file holds](privacy.md#diagnostics)

## Fixed

- A room you skip and then add back with **Clean room again** counts for the plan again.
- Adding another room during a plan no longer costs the plan's own rooms their credit.
- Finished rooms stay in **This clean** when the robot's queue can't be read for a moment.

## Before you update from an earlier beta

- **Make a backup first.** Beta 5 replaces beta 4, which HACS then no longer offers, so
  you go back by restoring that backup.
- **From beta 1**, also read
  [what to check first](release-notes-0.6.0-beta2.md#before-you-update-from-beta-1): an
  automation and a new schedule for the same plan and time can run it twice.

## Not yet tried on a real robot

If something goes wrong for you, please
[open an issue](https://github.com/ProspectOre/matic-home-assistant/issues/new/choose).

- **Everything new in this beta** has run on the simulated robot only.
- What the [beta 4 notes](release-notes-0.6.0-beta4.md#not-yet-tried-on-a-real-robot) list as
  untried. Deleting a room and regenerating room labels can't be undone, so don't try them on
  a room or map you want to keep.
