# Matic 0.6 beta 2

Guides: [Matic Map](map.md), [schedules](schedules.md), [features](features.md) and [actions](actions.md).

These are the changes since beta 1. If you are coming from 0.5, read
[Before you update](release-notes-0.6.0-beta1.md#before-you-update) and
[everything new in 0.6](release-notes-0.6.0-beta1.md) first.

## Highlights

- **Start a plan at set times, without an automation.** Pick the plan, the days and
  the time. Home Assistant starts it.
- **One place for every schedule.** Plans, rooms and water refills are together at the
  top of **Plans**, with the next clean, the whole week and a switch for each.
- **Stop and Pause act at once**, also while a clean is still starting.
- **Saved photos are safer** when the disk is full or a file is damaged.

One scheduled plan has run on a real robot. See
[what is untested](release-notes-0.6.0-beta2.md#not-yet-tried-on-a-real-robot).

## Schedules

- **Moved.** **Schedules** is now at the top of **Plans**. It was in Robot settings.
- **One Add.** It takes a plan, rooms or a water refill, then the days and time. A
  plan's own page shows its times and can add one.
- **Who starts what.** The robot runs rooms and refills by itself, even when Home
  Assistant is off. Home Assistant starts plans, so it has to be running then.
- **A scheduled plan never interrupts a clean**, a paused one included. If the robot is
  busy or offline, its lid is open, or every room in the plan is occupied, the plan
  waits up to an hour and is then skipped. Its schedule says why.
- **The robot's own schedule goes first** when both are set for about the same minute.
- **Never twice for one time.** If Home Assistant was off, it starts the plan when it
  is back within the hour. A start that a restart cuts off isn't repeated.
- **A half-filled schedule isn't lost.** Going to another tab asks first.
- **Deleting a plan deletes its schedules.** Matic Map says so before you confirm.

[Schedules](schedules.md) has all the rules.

## Home Assistant

- **Calendar.** The **Robot schedules** calendar is now called **Schedules** and also
  shows scheduled plans. Its entity ID is the same.
- **Activity** says **Started by its schedule** for a plan that a schedule started.
- **Assist.** The schedules tool lists scheduled plans too. It doesn't list water
  refills, and neither does the calendar.

## Fixes

**Starting and stopping**

- Stop and Pause no longer wait until Home Assistant has confirmed a start.
- An immediate Stop is sent before Home Assistant saves it, so a slow or full disk can't
  hold it back. If the robot's answer is lost, it is still sent home once it has stopped.
- If Home Assistant goes down just after a Stop or **Return to dock**, it remembers the
  Stop and doesn't carry the plan on when it is back.
- If the robot hasn't answered a start after 20 seconds, the dashboard card and the
  household view say so and keep Stop available.
- After a Pause during a start, Matic Map no longer says that it couldn't confirm the
  start, and the card and the household view offer **Resume** at once.
- A plan, or a room or area in one, isn't sent if a clean began in the Matic app just
  before.
- The vacuum no longer shows **Returning** while the robot drives between rooms in a
  clean, or while it waits at a spot you sent it to.
- When a robot stops and starts on its way home, the vacuum stays on **Returning**. Right
  after it docks, Matic Map says that it checks whether the clean is done.
- **Full bag.** A robot that stopped for its bag says so at once instead of about half a
  minute later, and Matic Map says to press **Resume** after the change. **Send to dock**
  works after a Stop with a full bag, or says why the robot stays where it is.
- Matic Map no longer switches between **Docked** and **Run in progress** after a clean,
  or shows the old clean for a moment after a Stop.
- If you stop a clean and then resume it in the Matic app, Matic Map no longer says
  **Stopping**.
- A clean paused right after its start lists its rooms in the right order.
- When two plans have similar names, the card, the household view and Assist start the
  one you picked.
- Assist says whether it stopped the robot or whether it stops after this room.
- **Go to the spot** and photos check no-go zones and no-photo rooms again right before
  the robot is sent.
- A photo trip doesn't start when one of the robot's water refills is due soon, as with
  its cleaning schedules.
- A photo trip checks access to **Latest photo** again before it returns links or an
  answer.

**Photos and saved items**

- A photo stays if only its preview is missing.
- Photos that couldn't be saved on a full disk are fetched again once there is space.
- If a photo can't be deleted from Home Assistant, Matic Map says so and tries again.
- A photo you took in the Matic app just before a photo trip isn't filed as the trip's.
- Photo trips and saved spots no longer look saved when saving failed.

**Activity and schedules**

- A short clean started in the Matic app during a plan is listed on its own.
- A room finished before midnight counts for that day.
- A room without a cleaning time is shown as unknown, not as completed.
- The next clean is right on the day the clocks change.
- If Home Assistant stops while the robot changes floors, each floor keeps its own rooms
  and Areas.
- Removing the robot's only schedule is confirmed only when the robot answers.
- Trying an unconfirmed change to one of the robot's own schedules again after a restart
  no longer adds a refill twice or turns a clean back on.
- **Plans** opens the plan you left it at. It could show another plan after a look at
  another tab, or after that plan was deleted.
- An open schedule shows within seconds that its plan is waiting, and why.
- Matic Map reads the list of cleans less often while the robot works.
- While Home Assistant restarts, Matic Map no longer asks you to connect a robot or says
  that the map is unavailable. Home Assistant can take the page away until Matic has
  loaded. To carry on with a plan you were editing, open the editor again and choose
  **Restore draft**.
- Opening Matic Map no longer shows **Map unavailable** for a moment before the map loads.
- Zones and the robot's own schedules no longer vanish until the next update when the
  robot answers slowly.
- Removing a zone checks right before that the robot still has the same zone under that
  number.
- If the robot stops reporting while the connection stays up, Home Assistant asks it and
  no longer shows an old state for good.
- A name lookup without an answer holds up a connection for 5 seconds at most.
- Editing a zone no longer fails in the moment the clean history is saved.

## Before you update from beta 1

- **Automations that start a plan at set times** keep working. If you add a schedule for
  the same plan and time, turn the automation off, or the plan can run twice.
- **Make a backup first.** Beta 2 replaces beta 1, which HACS then no longer offers, so
  you go back by restoring that backup. Beta 1 doesn't start scheduled plans. The robot's
  own schedules keep running. If beta 1 saves a scheduled plan, that schedule is off when
  you update again: check the plan, then turn it on.

## Not yet tried on a real robot

If something goes wrong for you, please
[open an issue](https://github.com/ProspectOre/matic-home-assistant/issues/new/choose).

These parts pass on the simulated robot only. On a robot, a scheduled plan started once
at its time, and a second time waited while the robot was cleaning.

- **A scheduled plan being skipped**, at once or after waiting an hour.
- **A restart of Home Assistant** around the time a plan is set for.
- **A plan set for about the same minute** as one of the robot's own schedules or refills.
- **Send to dock with a full bag**, and a plan that carries on after a bag change.
- **Pause while a clean is still starting**, and the other fixes above.
- What the [beta 1 notes](release-notes-0.6.0-beta1.md#not-yet-tried-on-a-real-robot)
  list as untried.
