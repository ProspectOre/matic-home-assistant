# Assistant and MCP tools

[Documentation](README.md) · [Entities](entities.md)

Three LLM APIs serve Assist conversation agents and Home Assistant's MCP
server. Choose them where you set up the agent or the MCP server. Only
administrators get tools; anyone else gets no tools and a one-line prompt to
ask an administrator. Each tool call checks again that the caller is an
administrator.

| API | Tools | Changes anything |
| --- | --- | --- |
| **Matic: Robot status, read-only (administrators only)** | The read tools below | No |
| **Matic: Robot status and control (administrators only)** | The read tools and the control tools below | Starts, stops and moves the robot, resets cleaning routine progress and takes photos |
| **Matic: Firmware research (administrators only)** | Firmware reports and research records | Writes research records only |

Choose the read-only API to let an agent or MCP client look but not act.
Choose one of the first two, not both: the control API already has every read
tool.

Every tool sees only robots whose vacuum is exposed to Assist, under
**Settings > Voice assistants > Expose**. The MCP server and conversation
agents use the same exposure as Assist. With no robot exposed, a tool says so
instead of answering.

The read tools report robot status, a plan's next run, whether its saved areas
are ready on the current map, robot-reported history, recent events, command
activity, recent runs, the robot's own schedules and its zones
(`MaticGetOperations`, `MaticGetPlan`, `MaticGetPlanReadiness`,
`MaticGetNativeHistory`, `MaticGetRecentEvents`, `MaticGetActivity`,
`MaticGetRunHistory`, `MaticGetSchedules`, `MaticGetZones`,
`MaticGetFirmware`). `MaticGetNativeHistory` and `MaticGetRunHistory` ask the
robot for its cleaning history; the others read what Home Assistant already
holds.

The control tools use Matic Map's own actions and checks: `MaticRunPlan` (a
plan name, which can be left out while the robot has one plan), `MaticCleanRooms` (up to 100 room names and one
cleaning mode; each room keeps its saved schedule), `MaticStopCleaning`,
`MaticResetSchedule` (mopping or vacuum rotation progress for one room or a
whole plan), `MaticGoToRoom` (one room, using [Go to room](actions.md#go-to-room)),
`MaticSendToSink` (the [sink refill](actions.md#sink-refill)), and
`MaticTakePhoto` and `MaticInvestigate` (a [photo trip](photo-tours.md) to
one room or viewpoint). When Matic Map would refuse, the tool returns the same reason
instead. `MaticGoToRoom` and `MaticSendToSink` also refuse while the robot is
offline, still stopping or on an unconfirmed map, and relay the action's own
refusal, such as no saved sink location. `MaticRunPlan` and `MaticCleanRooms`
wait five seconds for an early refusal, then report that the run started; the
run continues after the reply. Assist agents get the read and control tools,
prefixed `matic_robot__`, for administrators.

`MaticGetPlan` lists the next run as legs, one per native mission: consecutive
rooms share a leg and each custom area is its own leg. The robot usually returns to the dock after each custom area.
`MaticGetNativeHistory` returns 5 runs by default and up to 20, with at most 64
room results per response. `MaticGetRecentEvents` returns up to 64 events kept
since Home Assistant started, and `MaticGetActivity` pages through up to 128
observations at a time.
Recent events keep room and final-state evidence separate from the
[command and raw-state observation trail](activity-diagnostics.md).
`MaticGetRunHistory` lists up to 20 recent runs, newest first, the same runs
as Matic Map's history. Runs Home Assistant started say why they ended (finished,
stopped, low battery, a robot problem, taken over by another task or lost
contact with the robot);
runs started in the Matic app or by a robot schedule come from the robot's
history, and `started_by` names what the robot recorded as starting each, or
`home_assistant` for a single clean sent from here. A run
another task took over names what started that task in `taken_over_by` once the
robot's history shows it. Captured stop reasons distinguish finished, stopped and
unknown without identifying who stopped the run. The ending is separate from the outcome
and per-room completion results. If the robot's history can't
be read, `robot_history` is false and only Home Assistant's runs are listed.
`MaticGetSchedules` lists the robot's weekly schedules, the plans Home Assistant
starts on a schedule and the scheduled runs in the next 7 days (up to 14). Water refill schedules are excluded. One the robot only suggests has `suggested` set and never runs. See also the
[robot schedules calendar](entities.md), which also excludes water refill schedules. `MaticGetZones` lists the zones on the
current map and the rooms each one covers, except carpet and hard-floor zones.
Both read up to 64 schedules or zones from the robot. When the robot's list
couldn't be read, `schedules_readable` or `zones_readable` is false. No
assistant tool changes a schedule or zone.
`MaticGetOperations` includes current-room active time, expected duration and
Estimated % from the same entity sample shown in Matic Map. Paused time stays
frozen; unknown estimates stay unknown. Even Estimated 100% does not prove a
room finished. The sample refreshes every five seconds; the tool never starts
another clock or sends a command to read it. Missing, disabled, unavailable or
unmatched timing stays unknown. Dust-bag observations are also available here.

These tools ship with the Home Assistant integration. After installing an
update and restarting Home Assistant, reconnect the MCP client if it retains
the previous tool descriptions. An agent or MCP server set up with the API
that 0.5 called **Matic: Robot status** now has **Matic: Robot status and
control**, with the same tools. With several APIs chosen, Home Assistant names
each tool after its API, so those tool names change with the API's name.
`MaticGetPlanReadiness` reports only map and saved-area readiness for a
preview; the normal robot control checks still decide whether a cleaning run
can start.

**Matic: Firmware research (administrators only)** reads the
[firmware intelligence inbox](firmware-intelligence.md) (`MaticGetFirmware`) and
claims and completes research (`MaticClaimFirmwareInvestigation`,
`MaticCompleteFirmwareInvestigation`). It writes research records only, never a
robot command. Assist never receives it; a client such as an MCP client must
select this API explicitly.
