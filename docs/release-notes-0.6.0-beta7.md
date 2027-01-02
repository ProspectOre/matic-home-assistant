# Matic 0.6 beta 7

During a clean, open **Layers** in Matic Map. Under **Live map layer**,
choose **Coverage** to see where the robot has cleaned, **Wi-Fi** to
check signal strength or **Off** to see the floor without either overlay.
One tap switches views. Cleaning and coverage tracking continue.

![Live map layer set to Coverage during a simulated clean on a phone](https://github.com/user-attachments/assets/506065e1-fb22-49cd-ab07-9f0121a61143)

For signal readings, turn on [Wi-Fi survey](map.md#wi-fi-signal) on the
robot’s device page. Between cleans, you can switch **Wi-Fi signal** on
and off without losing your previous coverage choice in the open panel.
**Reset** restores the default layers.

## Updating from beta 6

Let the robot dock and [back up Home Assistant](release-notes-0.6.0.md#before-you-update).
Update **Matic (Unofficial)** in HACS and restart Home Assistant.
Existing plans, schedules and cleaning routines need no changes.
If you use 0.5, check the [upgrade steps](release-notes-0.6.0.md#before-you-update)
first.

We tested the new control with simulated cleans. The [remaining checks
for 0.6](roadmap.md#before-06-stable) include real homes with multiple
floors or robots and restoring an older backup on a real host.
