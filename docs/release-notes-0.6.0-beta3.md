# Matic 0.6 beta 3

These are the changes since [beta 2](release-notes-0.6.0-beta2.md).

## Automations

- **Why the robot is returning.** The vacuum's new `returning_from` attribute says
  whether the robot drives home from a clean (`clean`), from a water refill (`sink`) or
  from a room or spot you sent it to (`visit`). It also works for cleans and refills
  started in the Matic app or by a schedule.
  [How to use it](returning-from.md).
- `going_to` also says `sink` when the Matic app or a schedule sends the robot there, if
  the robot reports that drive.

## Not yet tried on a real robot

- **`returning_from`** on trips started in the Matic app or by a schedule, after a clean
  with a refill in the middle, and when nobody refills the robot at the sink. Cleans,
  refills and **Go to room** started from Home Assistant were tried.
