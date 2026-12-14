# Cleaning frequency

[Cleaning guide](cleaning.md) · [Plan actions](plan-actions.md#cleaning-frequency-and-smart-stop) · [How Matic confirms results](native-cleaning-results.md)

Cleaning frequency changes what Matic does **when a room is cleaned**.
To start a run at a particular time, schedule a plan in Home Assistant.

## Choose the work and how often

1. In **Matic Map > Plans**, open a plan and expand **Rooms**.
2. Open the room’s settings. Choose its normal cleaning mode and vacuum coverage.
3. Under **Cleaning frequency**, choose how this plan should clean the room.
4. Choose how often to clean, review what’s due, and save the plan.

| Choice | What runs | Who shares the count |
| --- | --- | --- |
| **Use room defaults** | The room’s shared mopping and vacuum rules | Other plans using these defaults and eligible one-time cleans |
| **Customize for this plan** | The rules you set in this plan | Only this plan |
| **Always use plan settings** | The selected mode and coverage every time | Nobody. This plan leaves shared progress unchanged. |

Rooms without frequency rules keep their usual settings. Selecting room defaults
for a room that already has them shows the existing values. Save to join, then
reopen to edit them. A change to room defaults affects every plan using them.
To change just one plan, choose **Customize for this plan** first.

- **Occasional mopping** adds mopping every 2 to 100 cleans. Choose **Vacuum**
  as the usual mode. To mop every time, use **Vacuum and mop** instead.
- **Vacuum rotation** sets **Quick**, **Optimal** or **Heavy duty** coverage
  every 1 to 100 cleans. It needs a mode that includes vacuuming.

Choosing **Mop** or **Vacuum and mop** replaces occasional mopping for this plan.
**Mop** also removes vacuum rotation. If a shared rule conflicts, the room
switches to plan settings without changing other plans. Switch back before
editing frequency or saving to restore the previous rules.
**Due next clean** means the work will be included on the next eligible run.

### Example — Kitchen

Kitchen normally uses **Vacuum · Optimal**. Set mopping to every third clean
and Heavy duty to every second clean. Starting at zero, six successful runs
using the requested settings look like this.

| Clean | Vacuum coverage | Mop |
| --- | --- | --- |
| 1 | Optimal | No |
| 2 | Heavy duty | No |
| 3 | Optimal | Yes |
| 4 | Heavy duty | No |
| 5 | Optimal | No |
| 6 | Heavy duty | Yes |

A confirmed mop restarts the count, even on a mop-only run.
For example, if the second clean includes a confirmed mop, the next mop is due
on clean five. The vacuum count continues separately. A vacuum-only clean
cannot clear a due mop.

## Which cleans count?

| Start | Applies due work? | Advances the shared count? |
| --- | --- | --- |
| Saved or automated plan using room defaults | Yes | Yes |
| Customized or fixed plan | Uses its own settings | No |
| Matic Map > Clean everything or Choose rooms | Yes, by default | Yes |
| Choose rooms with **Use room defaults** off | Uses your selection | Yes, for compatible confirmed work |
| Matic app, app schedule or robot controls | Uses its own settings | Only confirmed room cleans with **App-started cleanings** on |
| Home Assistant room sequence | Only when requested | Only when tracking is enabled |
| Custom area | No | No |

**App-started cleanings** is on by default. It counts eligible results from
activation onward, without backfilling earlier cleans. It does not change what
the Matic app or robot requests. An imported clean can advance the count,
but the import does not confirm a vacuum coverage level. A due Heavy duty
pass therefore stays due until a tracked run confirms it.

## Choose where progress is shared

Joining room defaults requires a live map and keeps the room’s progress.
**Customize for this plan** starts a separate count at zero. Other plans keep their progress.
**More > Delete shared rules** removes the room’s rules and counts for all listed plans
and one-time cleans. Private rules and cleaning history stay intact.
After a map change, check the room before saving. Renaming it keeps progress.

## One-time room cleans

In **Choose rooms > Cleaning settings**, **Use room defaults** shows changes
to mopping and vacuum coverage. Turn it off for this clean or back on before
starting. Saved rules stay unchanged. Completed work still counts. Mopping
alone leaves a due vacuum rotation pending. Review any changes before starting.

## Smart Stop and room defaults

**Smart Stop** controls what happens when you stop a clean. Sharing cleaning
frequency never shares Smart Stop thresholds. If Smart Stop finishes the
Kitchen and skips the Office, the confirmed Kitchen clean counts under its
frequency rules. The Office keeps its progress and any work already due.

- **Saved plan** — Starting the plan yourself or through a Home Assistant
  automation uses each room’s setting at the start of the run. Edits apply
  next time. Another plan can use a different threshold for the same room.
- **Choose rooms** — Set Smart Stop for this clean only. Saving the selection
  as a new plan copies those settings into the new plan.
- **Matic app, robot controls and schedules set in the Matic app** — These starts do not
  use a Home Assistant plan’s thresholds.

See [Stopping a plan](cleaning.md#stopping-a-plan) for thresholds and immediate docking.

## Daily clean limit

A room can also cap how often it's cleaned in a day. In **Choose rooms**, open
**Settings for {room}**. Under **Daily clean limit**, tap **1**, **2**, **3** or **No limit** to save immediately.
For another count, choose **Custom**, enter 1–100 and tap **Save**. The limit applies to future cleans.

- Each confirmed, completed clean of the room counts once, on the Home
  Assistant local day it ended. Stopped, partial and skipped cleans don't.
- A plan or one-time clean leaves out a room at its limit and shows **Daily
  limit reached**. If all rooms are at their limit, choose **Edit limit** in **Choose rooms**.
- When Home Assistant can't confirm a room's count for the day, it holds the
  room and says why. If no rooms can run, **Try again** checks the counts without starting a clean.
- Start a room that has a limit from Matic Map or a saved plan, so the clean
  can be counted; other Home Assistant starts are refused. Completed cleans
  from the Matic app or a robot schedule count too, but the limit never stops
  them.

## Understand progress and results

- Completed work counts once, even if the result arrives late or Home Assistant restarts.
- Stopped, failed, skipped and unconfirmed rooms earn no credit.
- A plan that ends normally can count a partly cleaned room. If mopping was
  due and Matic started mopping, that satisfies the due mop. Partial work
  cannot confirm a vacuum level or restart the mop count early.
- A due vacuum rotation stays due until Matic confirms the requested coverage.

Changing how often keeps progress. Turning a rule off pauses it. To start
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
