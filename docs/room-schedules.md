# Room schedules

[Cleaning guide](cleaning.md) · [Actions](actions.md)

A room schedule changes what Matic does when it cleans a room. It never
starts a run. For example, **Mop every 3 cleans** adds mopping on the third
counted clean of that room.

## Choose the work and how often

Open the plan, expand **Rooms**, then open a room’s settings. Switch on the
work you want. Use **−** and **+** or type the number of cleans between runs.

- **Occasional mopping** adds mopping every 2 to 100 cleans. Start with
  **Vacuum** as the room’s cleaning mode. For every clean, choose **Vacuum
  and mop** instead.
- **Vacuum rotation** changes vacuum coverage every 1 to 100 cleans. Pick
  **Quick**, **Optimal** or **Heavy duty**. The cleaning mode must include
  vacuuming.

When both are due, Matic does both in one run. Turning off a row hides its
controls. Switch it back on before leaving the editor to restore its interval.
You can bring vacuum coverage forward once. If a saved plan already requests
extra mopping, **Cancel extra mopping** removes that request.

## Which cleans count?

| Start | How shared schedules work |
| --- | --- |
| A plan using this shared schedule | Applies due work and advances the shared count. |
| Matic Map room clean | Uses due work by default. Turning it off for one clean still credits compatible work. |
| Matic app, app schedule or robot controls | Uses its own settings. Verified room cleans can count with **App-started cleanings** on. |
| Home Assistant room sequence | Opt in with `use_room_schedule`. |
| Custom area | Does not count as a room clean. |

**In this plan only** keeps a separate count. Only runs of that plan advance it.

## Choose where progress is shared

New schedules default to **Plans that share this schedule**. To keep a schedule to one plan, open
**Which cleans count?** and choose **In this plan only**. The
`save_plan` action still counts progress in that plan only unless you pass
`scope: shared`.

When a room already has a shared schedule, turning on either row uses it: the
rows show the shared values, read-only until you save, and saving picks up any
progress already counted. Choose **In this plan only** first to set your own
values instead. Leaving a shared schedule starts new progress for this plan;
other plans keep theirs. The line under the rows says what saving will do. If
the shared schedule needs a cleaning mode this room doesn't use, turning a row
on counts in this plan only.

Creating or joining a shared schedule requires the live floor. If the map is
being checked, keep the draft and retry once the floor is ready. Room renames
keep progress; a room Home Assistant can't match to the current map can't carry
progress to it.

## One-time room cleans

Matic Map room cleans use an existing shared schedule by default and do not
create a saved plan. When scheduled work is due, **Cleaning settings** shows
**Use room schedules**, turned on; turn it off to use only your settings for
that clean. This works for vacuum, mop, and vacuum and mop cleans. Compatible
confirmed work still counts, skipped work stays due for the next clean, and a
mop-only clean never resets a vacuum rotation that's due.

Each selected room shows what will run under its name, and lines above the
rooms explain due work and any extra passes. Matic Map refreshes that check
when you start; if it changed, review the updated settings before starting
again. A failed check keeps your selection and offers **Try again**.

The integration setting **App-started cleanings** is on by default. Successful
room cleans from the Matic app, its schedules and robot controls can advance
shared schedules from activation onward. They do not advance plan-only schedules.
Custom-area cleans do not advance room schedules. See [cleaning results](native-cleaning-results.md)
for matching, correction and reset rules. Existing Home Assistant service calls keep their
behavior; tracked schedule use is explicit through `use_room_schedule` on
`matic_robot.clean_room_sequence`. Its `override_room_schedule` option keeps
your supplied settings while retaining compatible completion accounting.
Each room may appear only once in a room sequence. Repeated IDs or room-name
aliases are rejected because completion and recovery are recorded per room.

## Daily clean limit

A room can also cap how often it's cleaned in a day. In **Choose rooms**, open
**Settings for {room}** and set **Daily clean limit** to 1 to 100 per day, or
**No daily limit**.

- Each confirmed, completed clean of the room counts once, on the Home
  Assistant local day it ended. Stopped, partial and skipped cleans don't.
- A plan or one-time clean leaves out a room at its limit and shows **Daily
  limit reached**. If every selected room is held, the clean doesn't start.
- When Home Assistant can't confirm a room's count for the day, it holds the
  room and says why.
- Start a room that has a limit from Matic Map or a saved plan, so the clean
  can be counted; other Home Assistant starts are refused. Completed cleans
  from the Matic app or a robot schedule count too, but the limit never stops
  them.

## Understand progress and results

Confirmed completed room work advances progress, and so does a room in a plan
the robot could only partly clean before it finished on its own: it counts as a
clean, and a mop the robot started counts as the due mop. Failed, stopped,
skipped and unconfirmed work does not, nor does a room the robot never started.
Otherwise a due rule stays due until the requested mode and coverage are
confirmed; partial work never confirms a vacuum level. When a vacuum rotation is due, it remains due
until Home Assistant can confirm that a clean used the selected setting; it can therefore
be requested again on later cleans. Delayed results and restart recovery cannot
count the same clean twice.

Changing how often keeps progress. Turning a schedule off pauses it. To start
one fresh, open the room in a saved plan's **Edit** view and choose **Reset
mopping** or **Reset vacuum rotation** from the room's menu (for example **More
for Kitchen**). It asks
before resetting and works while the robot is idle, the map is live and the
plan has no unsaved changes; cleaning history is kept separately. A shared reset affects every
participant in that room's shared schedule. Edits and resets wait while the
affected room is queued, running, or its result is still being confirmed.

When Home Assistant can't confirm a shared schedule's counts, plans that use it
can't run until you choose **Reset schedule progress** under the room's reason.
That resets mopping and the vacuum rotation together, since resetting one of
them leaves the other's count unconfirmed.

The current run keeps the settings accepted when it started. Review the next
run separately; changing future preferences does not rewrite running work.
