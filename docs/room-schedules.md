# Cleaning routines and daily limits

[Plans](cleaning.md) · [Plan actions](plan-actions.md#cleaning-routine-and-smart-stop) · [Results](native-cleaning-results.md)

A **schedule** sets [when to start](schedules.md). A **cleaning routine**
decides what a room needs on each clean. A **daily clean limit** caps how
many times Home Assistant cleans that room in a day.

## Choose a cleaning routine

In **Plans**, open a plan, then a room under **Rooms**. Set its usual mode
and coverage. Open **Cleaning routine** and choose which work to add.

| To do this | Choose |
| --- | --- |
| Mop every third clean | **Vacuum**, then **Mop every few cleans** and 3. Choose any number from 2 to 100. |
| Mop every time | **Vacuum and mop**, or **Mop** for mopping alone. |
| Vacuum more thoroughly every other clean | Use **Optimal** normally. Under **Vary vacuum coverage**, choose **Heavy duty** every 2 cleans. Any coverage can repeat every 1–100 cleans. |
| Keep the same settings every time | **This plan only**, with both options off. |

**Mop** turns off vacuum rotation. Both mopping modes replace occasional
mopping. If the mode conflicts with a shared rule, the room switches to
plan settings and leaves other plans alone. Switch back before editing
the frequency or saving to restore the previous rules.

### Example — Kitchen

With the first and third choices above, starting from zero, six confirmed
cleans look like this.

| Clean | Vacuum | Mop |
| --- | --- | --- |
| 1 | Optimal | No |
| 2 | Heavy duty | No |
| 3 | Optimal | Yes |
| 4 | Heavy duty | No |
| 5 | Optimal | No |
| 6 | Heavy duty | Yes |

An early confirmed mop on clean 2 moves the next mop to clean 5. The vacuum
count continues separately. **Due next clean** means the next eligible run
will request that work.

## Choose where progress is shared

Choose **Shared across plans** for Kitchen in both a morning and an evening
plan. Two morning cleans and one evening clean then count as three. Joining
requires a live map and keeps the existing shared count. The editor lists
the other plans affected. Renaming the room keeps its progress.

- Switching to **This plan only** starts a separate count at zero.
- **More > Delete shared routine** removes the shared rules and counts
  for all listed plans and one-time cleans. Separate counts and cleaning
  history stay intact.

## Which cleans count?

| Start | Work requested | Counts toward shared progress? |
| --- | --- | --- |
| Plan using shared rules, including automations | What’s due | Yes |
| Plan with its own rules | Plan settings | No |
| **Clean everything** or **Choose rooms** | What’s due by default | Yes |
| **Choose rooms** with shared rules off | Your selection | Yes, for compatible confirmed work |
| Matic app, robot schedule or button | Its own settings | Only with **Count app-started cleans** on |
| Home Assistant room sequence | Due work only if requested | Only with tracking on |
| Custom area | Area settings | No |

**Count app-started cleans** starts on. Change it in **Robot settings** or
the integration’s settings. It counts new confirmed results from then on.
Imported cleans can advance the count but can’t confirm a particular vacuum
level, so a due Heavy duty pass stays due.

## One-time room cleans

In **Choose rooms > Cleaning settings**, review **Use shared routines**.
Turn it off to use only your selection this time. Completed work still counts.
Vacuuming alone leaves a due mop pending, and mopping alone leaves a due
vacuum pass pending.

## Smart Stop and shared routines

[Smart Stop](cleaning.md#stopping-a-plan) belongs to the plan or one-time
clean. Each room keeps its own threshold even when plans share counts.
If the robot finishes Kitchen and skips Office, only Kitchen gets credit.
A running clean keeps its original settings. The Matic app and robot
controls use their own stop behavior.

## Daily clean limit

Open **Plans > Daily clean limits** and pick a room to see today’s results.
Choose **1**, **2**, **3** or **No limit** to save immediately. For **Custom**,
enter 1–100 and choose **Save**. If a clean starts or the connection drops,
keep the editor open and save when the robot is available.

Limits reset at **midnight in Home Assistant’s time zone**. A result counts
on the day the room finished, even if it arrives late. With a limit of one,
Kitchen finishing at 11:59 p.m. can run again the next morning. Office
finishing at midnight has already used that day’s clean.

- Plans and one-time cleans share the limit. Stopped, partial and skipped
  cleans don’t count. Reaching midnight never starts a clean.
- Use Matic Map or a saved plan for limited rooms. Home Assistant refuses
  other starts for those rooms.
- The Matic app, robot schedules and the robot’s button can still start
  cleans. Confirmed rooms count once each at the end of that run, even
  with **Count app-started cleans** off.
- If the finish date is unclear, Home Assistant skips the room until it
  can confirm the count. Choose **Check again** on Home or Plans to refresh.

## Understand progress and results

Completed work counts once, including after a restart. Failed, stopped,
skipped or unconfirmed rooms earn no credit. A normally ended plan can
count a partly cleaned room toward a cleaning routine. Starting a due mop
can satisfy it. Partial work can’t confirm coverage or reset a mop early.

Changing frequency keeps progress. Turning a rule off pauses it. To start
over, open the room menu and choose **Reset mop count** or **Reset vacuum
count**. Save edits first and wait for a live map, an idle robot and final
results. A shared reset applies to every plan using that rule.

If Home Assistant can’t confirm shared counts, choose **Reset progress**
under the reason shown for the room. This resets both counts so the plan
can run again. Cleaning history stays intact.
