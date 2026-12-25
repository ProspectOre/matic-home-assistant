# End-to-end cleaning contract

[Documentation](README.md) · [Actions and events](automation.md) · [Activity diagnostics](activity-diagnostics.md)

This reference defines managed-run outcomes, rotation, and completion checks.
For everyday use, start with [plans and stopping](cleaning.md#saved-plans).

1. **Managed outcomes.** Every managed run gets one local `run_id` and emits a
   `matic_robot_plan_finished` event when its run ends. HA shutdown preserves recoverable runs instead. Its terminal
   `outcome` is `completed`, `recharge_suspended`, `cancelled`, `failed`, or
   `unverified`; `reason_code`, `cause`, and aggregate
   verified room counts explain the result without exposing the saved room list.
   A later `matic_robot_plan_docked` event
   upgrades a cancelled or unverified stop to `stopped_docked` once the robot
   is seen docked: after the correlated final DOCK, or after a Smart Stop
   target. When Smart Stop finishes the final target, `plan_docked` keeps
   `outcome: completed` and reports `ending: smart_stop`. It always follows
   the run's `plan_finished`. `room_completed` is emitted only after
   the existing native completion guard passes. A custom area in a plan is
   its own native mission: `matic_robot_area_started` fires when it is
   dispatched and `matic_robot_area_finished` when that owned session ends;
   `matic_robot_area_failed` carries a `reason_code` such as
   `native_task_taken_over`, or `area_not_cleaned` when the robot gave the area
   up. Area results update area rotation history only,
   never frequency rules, and `room_count` in `plan_finished` counts rooms only.
2. **Trigger provenance.** The run record carries the safe `trigger` label and
   Home Assistant service name. It never carries a context user ID, account
   name, or email. An OEM-app, physical, or robot-originated action remains
   `cause: unknown` unless the integration has direct evidence.
3. **Correlation.** Room events, the active plan snapshot, terminal plan event,
   and integration activity observations carry the same `run_id`. Activity also
   has an `observation_session` and monotonic `sequence`; a restart starts a
   new observation window.
4. **Intelligent rotation.** `MaticGetPlan` and `preview_plan` expose the
   exact selected order, last opportunity, last completion, source, result, and
   tie-break reason. The preview is explicitly labelled `next_run`.
   The preview and executor share the same deterministic rotation key.
5. **Evidence retention.** Low-volume operational events have a separate
   bounded 64-event trail. High-frequency state and command observations retain
   their own bounded 512-record journal, so polling cannot hide a room or
   terminal event. Both surfaces are read-only and payload-free.
6. **Scenario coverage.** The automated matrix covers verified completion,
   native partial/unverified results, managed stop and return, configuration
   unload interruption, failure/timeout, rotation tie-breaking, activity
   churn, and identifier redaction. Each scenario checks both persisted state
   and its native Home Assistant event.
7. **Runtime proof.** A release candidate is complete only after project CI
   passes and that same candidate has install/restart readback and physical
   acceptance. Local tests and UI checks complement live proof; they do not
   replace it.

## Acceptance matrix

| Scenario | Required evidence | Room-credit rule |
| --- | --- | --- |
| Departure trigger starts a plan | Trigger trace, `run_id`, first room event, and command journal | Credit only rooms with verified native completion |
| Return-home stop | `plan_finished: cancelled`, STOP plus final DOCK with the same `run_id`, then `plan_docked: stopped_docked` | Never credit the room that was stopped |
| Stop during a room | Cancellation/interruption event, native result, and no unverified completion credit | Preserve its recorded cleaning opportunity separately from completion |
| Finish-current-room threshold | Policy decision, threshold/progress, room completion, `plan_finished: cancelled` with `managed_stop`, then `plan_docked: stopped_docked` | Credit only when native completion verification passes |
| Recharge and resume | Run status `suspended` with `low_charge` while the robot charges, the same native mission, and resumed room timeline | A resumed room can complete; an unreconciled low-charge stop is `recharge_suspended`. A charge that begins during a pause or a refill keeps the reason `paused` or `water_refill` |
| Full bag | Run status `suspended` with `paused` while the robot reports a pause with its task kept, no command sent, and the same native mission when the robot cleans again | A resumed room can complete. A task the robot drops is `native_task_ended`; one nobody resumes ends at `completion_timeout` |
| Mixed settings | Per-room settings, owned native session, and command timeline | Preserve per-room settings; verify completion for every requested mode |
| Custom areas in a plan | `area_started` and `area_finished` per area in run order, the robot heading back to the dock between missions, then one `plan_finished` | Each area's own owned session ends; the robot's unnamed native area summary is not used for credit |
| All selected rooms verify | `plan_finished: completed`, matching `run_id`, all room events | Credit verified rooms only |
| Queue changed after a room | `room_completed` with `cleaning_observed`, then the clean's own record without that room | Credit a room Home Assistant saw cleaned and left for the next one; a room the record names follows the record, and a skipped room gets none |
| Room unreachable or partly cleaned | `room_skipped` with `room_unreachable` or `room_partly_cleaned` and `cause: robot`, then the next room's dispatch | Settle the room without completion credit (started modes count toward its schedule), keep it due, and continue only on a new `finished` record with the room unattempted or not every requested mode completed |
| Native session ends early | `plan_finished: unverified`, `partial_native_result`, `stopped_in_place`, `native_task_ended`, or `unverified_completion` | Leave unverified rooms without completion credit; a known in-place stop is a controlled unverified result, not a generic service fault |
| Delayed native history | Initial `unverified`/pending reconciliation, then exact room/run match or expiry | Award completion only on an exact match; cleaning opportunity is tracked separately |
| Home Assistant restart recovery | Durable checkpoint, matching floor/native mission, same `run_id`, and new observation session | Retain verified results; resume only with matching ownership |
| External/OEM interruption | Native ownership change, `cause: unknown`, and `external_unknown` provenance | No completion credit and no guessed fault |
| Robot stops answering | `plan_finished: unverified` with `connection_lost` and `cause: unknown` after the reconnect window, and no command sent after the outage | No completion credit for the room in progress, no STOP |
| Timeout or robot error | `plan_finished: failed`, stable failure code, room failure event | No completion credit |
| Start lost or not acknowledged | `plan_finished: failed`, at most one coverage START, and STOP only when the robot reports the session this run dispatched | No completion credit and no second START |
| Rotation preview and execution | Same room order and selection reasons | Advance opportunity on a confirmed cleaning start; credit completion only after verification |
| Activity churn or restart | Operational events remain visible; journal session/sequence boundaries are explicit | Never infer a cause from missing activity |

Keep release evidence separate from robot credentials, network identifiers,
serials, maps, and personal account identifiers.

After a Home Assistant restart, a recoverable checkpoint can rejoin the same
native mission. Inconclusive recovery leaves the managed run unverified and
preserves previously verified results. Old runs without recoverable checkpoints
do not authorize new motion. See [restart recovery](restart-recovery.md) for
dispatch, stop, and history-reconciliation rules.

Late native reconciliation carries the originating `run_id`. The terminal plan
record continues to describe the evidence available when its runner exited;
`room_reconciled` identifies any additional completion verified afterward.

When a multi-room run exits, earlier rooms from that run that still lack a
terminal result become `ended_unverified` and emit a matching room event.
Their rotation opportunity remains recorded; completion credit still requires
native evidence. For runs that cannot be recovered, startup closes stored nonterminal room records, preserving
the previous result and recording the recovery time. It does not reconstruct
missing room events or invent a physical room-end timestamp.
