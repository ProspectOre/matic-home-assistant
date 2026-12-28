# Schedules

[Documentation](README.md) · [Matic Map](map.md) · [Automations](automation.md)

An administrator finds **Schedules** at the top of **Plans**: the next clean, the week, and every schedule with its switch. **Add** takes a plan, rooms or a water refill, then the days and time. A plan's own page has its schedules too.

- **The robot runs rooms and refills by itself**, even when Home Assistant is off. The Matic app shows the same ones.
- **Home Assistant starts plans**, in its own time zone, so it has to be running at that time. The start counts as the schedule's in **Activity**.

When the robot holds a suggested schedule, it is listed under **Suggested**. It never runs, and no plan waits for it, until you press **Use** or open it and save. Removing one can't be undone.

If two schedules start the same plan at the same time, it runs once. Editing one schedule to match another keeps a single schedule. It stays off if both were off. Adding the same schedule again turns it on. If someone changes a schedule while you have it open, check the refreshed list before trying again.

A scheduled plan never interrupts a clean, a paused one included. When the robot is busy or offline, its schedules cannot be read, it needs attention, its lid is open, or every room in the plan is occupied, the plan waits and starts as soon as it can. A robot schedule or refill set for about the same minute goes first. After an hour it is skipped, and the schedule says why. A paused plan, one that needs attention or one whose rooms have all reached their daily limit is skipped at once.

If Home Assistant was off at the time, it starts the plan when it is back within the hour. A start that a restart cuts off isn't repeated, so a plan never runs twice for one time. When the clocks change, a time that doesn't exist that day moves on to one that does, and one that happens twice counts once. Changing a schedule or turning it on is for the next time, never for one just past. Deleting a plan deletes its schedules.

When Home Assistant cannot confirm a start that may have reached the robot, it
does not send it again. Check **Activity** to see whether it ran. A refusal
before any command was sent because the robot became busy or offline, or the
rooms became occupied, waits within the same hour. The waiting reason survives
a Home Assistant restart. A robot schedule or refill within two minutes on
either side takes priority. If a schedule read fails, the plan waits for the next
successful read. Only entries with a day and time reserve a slot. The robot
must still be idle. Firmware without schedule support can run scheduled plans.
