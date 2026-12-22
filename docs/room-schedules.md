# Cleaning routine

[Cleaning guide](cleaning.md) · [Plan actions](plan-actions.md#cleaning-routine-and-smart-stop) · [How the robot confirms results](native-cleaning-results.md)

A cleaning routine controls **what the robot does each time it cleans**. To start a
clean at a particular time, schedule the plan in Home Assistant.

## Choose a cleaning routine

In **Plans > Rooms**, open a room, choose its cleaning mode and vacuum coverage,
then open **Cleaning routine**.

| Choice | If you set mopping to every third clean |
| --- | --- |
| **Shared across plans** | Two cleans in the morning plan and one in the evening plan trigger mopping on the third clean if both plans share this routine. |
| **This plan only** | The robot mops on this plan’s third clean. Cleans in other plans don’t advance its count. |

For the same clean every time, choose **This plan only** and leave both options off.
To share the cleaning routine for Kitchen, open Kitchen in another plan and choose
**Cleaning routine > Shared across plans**. Review what’s due and save.
The second plan keeps Kitchen’s current count. Reopen the plan to edit the
shared routine. The editor names other affected plans below the controls.
Open **Which cleans count?** for the full list.

- **Mop every few cleans** adds mopping every 2 to 100 cleans. Choose **Vacuum**
  as the usual mode. To mop every time, use **Vacuum and mop** instead.
- **Vary vacuum coverage** sets **Quick**, **Optimal** or **Heavy duty** coverage
  every 1 to 100 cleans. New rules start at Heavy duty every second clean.
  Choose a different level from the room’s usual coverage to alternate between them.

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
| Saved or automated plan using the shared routine | Yes | Yes |
| Customized or fixed plan | Uses its own settings | No |
| Matic Map > Clean everything or Choose rooms | Yes, by default | Yes |
| Choose rooms with **Use shared routines** off | Uses your selection | Yes, for compatible confirmed work |
| Matic app, app schedule or robot controls | Uses its own settings | Only confirmed room cleans with **App-started cleanings** on |
| Home Assistant room sequence | Only when requested | Only when tracking is enabled |
| Custom area | No | No |

**App-started cleanings** is on by default. Change it with **Count app-started cleans** in Matic Map's
**Robot settings**, or in the integration's settings. It counts eligible results from
activation onward, not earlier cleans, and does not change what the Matic app or robot
requests. An imported clean can advance the count, but does not confirm a vacuum coverage level. A due Heavy duty
pass therefore stays due until a tracked run confirms it.

## Choose where progress is shared

Joining a shared routine requires a live map and keeps the room’s progress.
Switching from shared to **This plan only** starts a separate count at zero. Other plans keep their progress.
**More > Delete shared routine** removes the room’s rules and counts for all listed plans
and one-time cleans. Private rules and cleaning history stay intact.
After a map change, check the room before saving. Renaming it keeps progress.

## One-time room cleans

In **Choose rooms > Cleaning settings**, **Use shared routines** shows changes
to mopping and vacuum coverage. Turn it off for this clean or back on before
starting. Saved rules stay unchanged. Completed work still counts. Mopping
alone leaves a due vacuum rotation pending. Review any changes before starting.

## Smart Stop and shared routines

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

In **Plans**, open **Daily clean limits** and tap a room to see when each clean finished and how it started.
For cleans started outside Home Assistant, the time is when the whole run ended.
Tap **1**, **2**, **3** or **No limit** to save immediately. For **Custom**, enter 1–100 and tap **Save**.
If a clean starts or the connection drops, keep the editor open. Tap **Save** when the clean ends or the connection returns.

**Limits reset at midnight in Home Assistant’s time zone.** Each room counts on the day it
finishes, even if the result arrives later. With one clean per room, Kitchen finishes at
11:59 p.m. and Office at midnight. Only Kitchen can run again that morning.

- Plans and one-time cleans share the limit. Stopped, partial and skipped cleans don’t count.
- Rooms at their limit sit out. **Run** returns when a room is eligible. A reset never starts a clean.
- If a room’s finish time is unclear overnight, its count can be unavailable. Home Assistant
  skips the room and checks again automatically. Tap **Check again** on Home or Plans to refresh sooner.
- For rooms with limits, use Matic Map or a saved plan. Other Home Assistant starts are refused.
- Confirmed same-day cleans started from the Matic app, a robot schedule or the robot’s button
  count once per room. **App-started cleanings** controls shared routines only.

## Understand progress and results

- Completed work counts once, even if the result arrives late or Home Assistant restarts.
- Stopped, failed, skipped and unconfirmed rooms earn no credit.
- A plan that ends normally can count a partly cleaned room. If mopping was
  due and the robot started mopping, that satisfies the due mop. Partial work
  cannot confirm a vacuum level or restart the mop count early.
- A due vacuum rotation stays due until the robot confirms the requested coverage.

Changing how often keeps progress. Turning a rule off pauses it. To start
one fresh, open the room’s menu and choose **Reset mop count** or
**Reset vacuum count**. Confirm the reset while the robot is idle, the map
is live and the plan has no unsaved changes. Resetting a shared count affects
every plan using this routine. The other count and cleaning history stay intact.
Edits and resets wait while the
affected room is queued, running, or its result is still being confirmed.

When Home Assistant can't confirm a shared schedule's counts, plans that use it
can't run until you choose **Reset schedule progress** under the room's reason.
That resets mopping and the vacuum rotation together, since resetting one of
them leaves the other's count unconfirmed.

The current run keeps the settings accepted when it started. Review the next
run separately; changing future preferences does not rewrite running work.
