# Clean while everyone is out

[Install](../README.md#install) · [Plans](cleaning.md) · [All guides](README.md)

If the robot always starts in the kitchen, several short trips out can leave
the office untouched. With Smart Order, the next run can start in the office
even if you stop today’s clean.

## Set it up

1. In **Matic Map > Plans**, choose **Create a plan**. Name it *While away*.
   Select Kitchen, Hall and Office. Under **Rules**, choose
   **Smart Order**.
2. Open a room and turn on **Smart Stop** if you’d like the robot to finish
   there when you get home. At 50%, a room that usually takes ten minutes
   gets finished after five minutes of active cleaning. Earlier than that,
   the robot docks. [How the estimate works](cleaning.md#stopping-a-plan)
3. Choose **Save**. To preview the order and settings, open the saved
   plan by name and select **Next run**. **Run** starts cleaning.
4. Import [Clean when everyone leaves](automation.md#ready-to-import-blueprints).
   Choose the robot, the people to watch and the plan. Set a delay so taking
   the trash out won’t start a clean. The default is five minutes.

The automation starts only when the robot is idle or docked. Returning home
calls **Stop cleaning**. If the kitchen was the only room started, Hall and
Office go ahead of it next time. **Last cleaned** changes only for
[confirmed work](native-cleaning-results.md).

## Adapt the same plan

| If… | Change this |
| --- | --- |
| Someone works from home | Turn on [Skip occupied rooms](cleaning.md#occupied-rooms). The plan checks sensors when it starts. |
| The kitchen needs less mopping than vacuuming | Choose **Vacuum** and [mop every third clean](room-schedules.md). Share progress with a second plan if you want both to count. |
| People come and go all day | Set a [daily clean limit](room-schedules.md#daily-clean-limit) for each room. |
| You want a notification when the hall is done | Use the robot’s [Room finished trigger](automation-events.md#run-events-in-automations-the-logbook-and-the-dashboard) and match the room. |

Prefer a fixed time? Add a [plan schedule](schedules.md). Avoid scheduling
the same start in two places.
