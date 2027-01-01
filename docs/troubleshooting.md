# Troubleshooting

Start in **Settings > System > Repairs**. For a clean that ended early, open
**Matic Map > Activity** and select the run.

## Setup and pairing

| Symptom | Try this |
| --- | --- |
| No robot found | In **Settings > Devices & services**, add **Matic (Unofficial)** with the robot’s address and port. |
| Can’t use Bluetooth | Use an adapter on the Home Assistant host. [Container checklist](hermes-pairing.md#home-assistant-container) |
| Pairing code missing, expired or rejected | Toggle **Pairing mode** in the Matic app and [try again](hermes-pairing.md#troubleshooting). |
| Asked to pair again | [Repeat pairing](hermes-pairing.md#reauthentication). Your plans and areas stay saved. |
| **Can’t confirm this is {name}** | Check whether the robot was reset or replaced before choosing **Fix**. [Robot was reset](hermes-pairing.md#robot-was-reset) |

## The robot and the map

| Symptom | Try this |
| --- | --- |
| **Robot offline** or entities unavailable | Check power and Wi-Fi. If the address changed, choose **Reconfigure** from the integration’s menu. |
| **Locating** | Wait for the robot to identify its floor. |
| **Map limited** or **Map unavailable** | Wait for a current map to choose rooms or areas. If connected, you can still stop. **Clean everything** requires a known floor. |
| **Ride along** freezes | The robot can keep cleaning. Wait for the live map and a new position. If only the Matic app recovers, [report it](#report-a-problem). |
| **Map changed** on a custom area | Check its outline, then [confirm or redraw](cleaning.md#custom-areas). |
| Plan has missing rooms | Open the plan and reconnect or remove them. A unique same-name match can reconnect automatically when idle. A new room ID resets its cleaning routine count. [Room changes](rooms.md#plans-photos-and-history) |
| Vacuum’s rooms changed | Remap the Home Assistant area from the Repair or restore the missing room in the Matic app. |
| Time zone warning | Match the Matic app and Home Assistant clocks. [Schedule timing](schedules.md) |
| Bag or maintenance warning | Follow [robot care](robot-care.md). The Repair clears when the robot stops reporting it. |
| Repeated failures reading robot data | Check [firmware status](firmware-compatibility.md#automatic-firmware-checks). One failure alone doesn’t establish a firmware problem. |

## Cleaning

| Symptom | Try this |
| --- | --- |
| Unexpected stop or return to dock | Check whether [another controller took over](activity-diagnostics.md). |
| **Last cleaned** didn’t change | Look for [confirmed room results](native-cleaning-results.md). A partial clean can move a room back in Smart Order without marking it clean. |
| **Couldn’t reach** | Clear the doorway. The room stays due and the plan moves on. |
| Room left out | Check the plan for an [occupancy hold](cleaning.md#occupied-rooms) or [daily limit](room-schedules.md#daily-clean-limit). |
| Restart during a clean | Check [restart recovery](restart-recovery.md) before starting again. |
| Can’t skip or reorder | Check [when the queue can change](queue-changes.md#limits). |
| Photo trip refused | Check [permission, excluded rooms, battery and time between trips](photo-tours.md#set-up-privacy-and-safety). |
| Unexpected start or wrong calendar | Compare [plan schedules](schedules.md), automations and [the robot’s schedules](native-schedule-diagnostics.md). |

## After an update

Restart Home Assistant and open the live map. For updated blueprints, use
the [stable list](https://github.com/ProspectOre/matic-home-assistant/blob/main/docs/automation.md#ready-to-import-blueprints)
or the guide for the [beta you installed](https://github.com/ProspectOre/matic-home-assistant/releases).
An older beta guide imports that beta’s copies. Reconnect MCP clients with
stale tool descriptions. To go back, restore your pre-update backup.

## Report a problem

1. In **Settings > Devices & services > Matic (Unofficial)**, open the
   robot’s menu and choose **Download diagnostics** soon after the problem.
   [Check the file before sharing](privacy.md#diagnostics). Older Home
   Assistant versions can include names and automation links in Repairs.
2. For connection or pairing problems, add the following to
   `configuration.yaml`, restart and reproduce the issue. Remove the extra
   logging afterward.

   ```yaml
   logger:
     logs:
       custom_components.matic_robot: debug
   ```

3. [Report a bug](https://github.com/ProspectOre/matic-home-assistant/issues/new?template=bug_report.yml).
   Include the steps, Home Assistant version and installation type, integration
   version and robot firmware. Remove home details from logs and screenshots.

[Report a security problem privately](../SECURITY.md).
