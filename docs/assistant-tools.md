# Assist and MCP tools

[Automation examples](automation.md) · [Entities](entities.md) · [Data sharing](privacy.md#assistant-tools)

To ask “Which rooms would the evening plan clean next?”, expose the vacuum
under **Settings > Voice assistants > Expose** and choose the read-only API
when setting up your conversation agent or MCP server. You need an administrator
account and an agent that supports tools. The built-in sentence agent can’t
use them.

## Choose access

| API | What it allows |
| --- | --- |
| **Matic: Robot status, read-only (administrators only)** | Check the robot, preview plans and look up history. |
| **Matic: Robot status and control (administrators only)** | All read tools plus movement, cleaning, photos and progress resets. |
| **Matic: Firmware research (administrators only)** | Read and write research records. No robot commands. Select explicitly in an MCP client. |

Choose one of the first two. Every call checks administrator access and
vacuum exposure. Assist prefixes tool names with `matic_robot__`.
After an update, reconnect clients that show old descriptions. The 0.5
**Matic: Robot status** API is now **Matic: Robot status and control**.
If you select several APIs, Home Assistant includes the API name in tool names.

## Read a plan or check the robot

| Tool | Result |
| --- | --- |
| `MaticGetOperations` | Status, bag observations and the same active time, duration estimate and progress shown on the map. The sample refreshes every five seconds. Pauses freeze time. Even 100% is an estimate. |
| `MaticGetPlan` | [Next run](cleaning.md#how-a-plan-runs) in parts. Consecutive rooms share a part and each custom area has its own. |
| `MaticGetPlanReadiness` | Whether the map and saved areas are ready for a preview. A start still checks the robot. |
| `MaticGetSchedules` | Up to 64 robot schedules, scheduled plans and up to 14 starts in the next seven days. Excludes water refill schedules. Suggestions don’t run. |
| `MaticGetZones` | Up to 64 zones on the current floor and their rooms, excluding carpet and hard-floor zones. |
| `MaticGetFirmware` | [Firmware reports](firmware-intelligence.md). |

`schedules_readable` or `zones_readable` is false when the corresponding
list can’t be read. No tool edits a zone or schedule.

## Understand a past run

- `MaticGetNativeHistory` reads five robot runs by default, up to 20 with
  a maximum of 64 room results per response. Supply
  [the cleaning mode](native-cleaning-results.md#history-for-assistants)
  for matching completion flags.
- `MaticGetRunHistory` returns up to 20 runs, newest first. `started_by` and
  `taken_over_by` identify controllers when known. Check individual room
  results separately from how the run ended. If `robot_history` is false,
  only Home Assistant runs are available.
- `MaticGetRecentEvents` returns up to 64 recent events since startup.
  `MaticGetActivity` pages through up to 128 [command and state observations](activity-diagnostics.md)
  at a time. It can’t show commands sent by the Matic app.

## Control the robot

| Tool | What to provide |
| --- | --- |
| `MaticRunPlan` | Plan name, optional only with a single plan |
| `MaticCleanRooms` | Up to 100 room names and one cleaning mode. Each room keeps its cleaning routine. |
| `MaticStopCleaning` | Robot to stop using [Smart Stop](cleaning.md#stopping-a-plan) |
| `MaticResetSchedule` | Room or plan and the mop or vacuum count to reset |
| `MaticGoToRoom` | One [room](actions.md#go-to-room) |
| `MaticSendToSink` | Robot with a [saved sink location](actions.md#sink-refill) |
| `MaticTakePhoto` or `MaticInvestigate` | One room or saved spot for a [photo trip](photo-tours.md), with a preview or an AI question |

The tools apply the same checks as Matic Map. Plan and room starts wait
five seconds for an early refusal. The robot can still be cleaning after
the reply. Room and sink trips also require a connected robot, a confirmed
map and no stop in progress.

Only the firmware research API offers `MaticClaimFirmwareInvestigation` and
`MaticCompleteFirmwareInvestigation`. Assist doesn’t receive them.
