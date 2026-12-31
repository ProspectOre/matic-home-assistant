# Architecture

[Contributing](../CONTRIBUTING.md) · [Testing](testing.md) · [Working alongside the Matic app](coexistence.md)

Where each responsibility lives in the source, and what each part must not do.

## Ownership rules

One part owns each concern, and the others read its answer instead of working
out their own.

| Part | Owns | Must not |
| --- | --- | --- |
| Protocol client | The pinned connection and the vetted commands | Hold Home Assistant workflows or policy |
| Robot session | The client, the robot's live state and whether the robot is reachable | Let anything but the state watch write robot state |
| Heartbeat | The floor the robot reports and its matching floor plan | Treat a cached floor as current after a floor change |
| Map store | Which map data is admitted as live, and its size limits | Restore a floor's identity from old geometry |
| Cleaning policy | Rotation, frequency rules, effective settings and their explanations | Send commands or decide that a room is done |
| Managed executor | Sending each leg, ownership, handoffs, stop settlement and restart recovery | Keep a second record of what completed |
| Completion accounting | Room results the robot confirmed, area missions the run owned, and counting each once | Take completion from the interface or from the robot's unnamed area summary |
| Services, HTTP views, assistant tools and the frontend | Authorized, bounded views of the above | Carry cleaning or map rules of their own |

A preview, the command that follows it and the explanation shown afterwards
all come from the same policy and accounting results.

## Integration and robot

Home Assistant owns setup, entity and service lifecycles. The integration keeps
robot traffic local, validates and pins the robot's identity, and cleans up its
resources on unload. It imports only the protocol client's [public names](../custom_components/matic_robot/client/__init__.py), which import nothing back. The client is protocol, transport and decoding only; its tests in `tests/client` run with Home Assistant blocked.
The [Hermes client](../custom_components/matic_robot/client/api.py) owns the pinned [connection](../custom_components/matic_robot/client/hermes_connection.py)
and extends the classes for collections, decoded reads and validated commands. The [transport](../custom_components/matic_robot/client/transport.py)
patches grpclib internals that have no public hook and refuses any grpclib but the pinned one. One
[supervisor](../custom_components/matic_robot/client/supervisor.py) task dials,
pins the certificate, completes the handshake, pings the open connection and
redials a lost one after a jittered, growing pause; nothing else opens, closes
or retries a connection. The robot ends a connection at 1,000 requests or one hour, failing what is in flight, so the supervisor opens the next one at 900 requests or 3,500 seconds. New requests use it; the old one closes when its last stream ends. Watches keep an old connection open, at most two at a time. A failed request raises a transport, timeout,
protocol, unsupported-endpoint or authentication error, and only the loss of
the connection itself replaces it. Bounded telemetry decoders handle robot
state and native cleaning summaries.
[Discovery](../custom_components/matic_robot/config_flow_discovery.py) selects
a certificate-bound address; [vacuum catalogs](../custom_components/matic_robot/vacuum_catalog.py)
keep each floor's Area mapping in the integration's store and give core only the active floor's. They also record which rooms of each floor the Matic app [re-created](../custom_components/matic_robot/room_moves.py) under the same name. The Area mapping and the [relinker](../custom_components/matic_robot/plan_room_relink.py) for saved plans and [room history](../custom_components/matic_robot/room_history_move.py) both follow that record; core's and the plans' Repairs cover what is left. The [default plan upgrade](../custom_components/matic_robot/default_plan_upgrade.py) turns 0.5's Run plan and Clean custom area buttons into the button of what they ran, removes the other default entities and names what used them in a Repair. [Migrations](../custom_components/matic_robot/migrations.py) upgrade config entries from what 0.5.4 saved. A config entry older than 0.5's (below 1.3) or a plan file older than 0.5.1's (below 1.13) stops the integration before it writes any store, with a Repair that asks for 0.5.4 first; those two versions are all the saved data shows, so 0.5.1 to 0.5.3, and 0.5.0 without a plan file, read as 0.5.4. The [plan storage](../custom_components/matic_robot/plan_storage.py) has no version step: 0.5.4 and 0.6 both write 1.13. The [plan parser](../custom_components/matic_robot/plan_state.py) repairs what older releases saved once per start, and each commit repairs the containers of what it saves.

Each config entry has one [robot session](../custom_components/matic_robot/session.py).
It reads identity and state once at setup; after that a `kabuki_state` watch, reopened by the supervisor whenever it ends, is the
only writer of its state store, at most one snapshot a second. [Robot health](../custom_components/matic_robot/robot_health.py)
shows an error code or bag flag once two samples 30 seconds apart carry it, and a bag alert at once when the robot stands still off its dock. An unnamed code already reported on the dock stays
visible but does not make an idle robot read as failed. A failed dial, or 10 seconds with no live state subscription, makes the
robot and the entities that show its state unavailable until the next snapshot;
the keepalive ping ends a silent connection. One `latest_pose` watch feeds the map trail and Matic Map. If the browser loses workspace updates, it reads the same cached position through an administrator-only HTTP view.
The session raises the identity Repair, starts reauthentication when a dial or
subscription is refused, and closes on unload and when Home Assistant stops.

The session keeps one [store](../custom_components/matic_robot/stores.py) per
kind of robot data, each with one writer; entities, Matic Map and listeners
subscribe to the stores they read. Its [heartbeat](../custom_components/matic_robot/heartbeat.py)
writes what the robot does not push: the floor plan, telemetry, run progress
and cleaning history, every 5 minutes docked and every 30 seconds off the dock,
never while the robot is unreachable. Cached geometry alone cannot set a floor.

## Plans and completion

[CleaningPlanManager](../custom_components/matic_robot/plans.py) composes
these owners around one repository:

| Owner | Responsibility |
| --- | --- |
| [Repository](../custom_components/matic_robot/plan_repository.py) | Durable state and its one commit: a writer edits a copy of one robot, the copy is saved, and memory takes it only after the save succeeds. Stop fences take effect in memory at once and are saved with the next commit. |
| [Cadence](../custom_components/matic_robot/plan_cadence.py) | Room schedule policy, progress and reservations; each room's effective settings come from its [resolution](../custom_components/matic_robot/cadence_resolution.py). |
| [Catalog](../custom_components/matic_robot/plan_catalog.py) | Saved plans and areas, rotation and previews. |
| [Run control](../custom_components/matic_robot/run_control.py) | One actor per robot for its run, motion ownership, cancellation, stop fences and whether Smart Stop is pending; background start. |
| [Ledger](../custom_components/matic_robot/plan_ledger.py) | Run checkpoints, room accounting and native-history commits; the current target, which the executor reads; a stopped run's close at the dock, after its `plan_finished`. |
| [History](../custom_components/matic_robot/plan_history.py) | Managed history projections for entities, assistant tools and Matic Map, and duration estimates. Nothing that runs a plan reads the projection. |
| [Plan schedules](../custom_components/matic_robot/plan_schedules.py) | Weekly times at which Home Assistant starts a plan, in a store of their own. The runner saves a start as claimed before it sends it, so a restart can lose one but never send it twice, and starts the plan through the same action a person's start uses. |
| [Recovery](../custom_components/matic_robot/plan_recovery.py) | Recovery checkpoints and dispatch evidence. |
| [Execution planning](../custom_components/matic_robot/execution_planning.py) | Execution previews and rotation target selection. |

[Plan model](../custom_components/matic_robot/plan_model.py), [storage](../custom_components/matic_robot/plan_storage.py),
its [parser](../custom_components/matic_robot/plan_state.py) and [timing](../custom_components/matic_robot/plan_timing.py) support those owners. The repository hands out the active plan, the last run and its recovery checkpoint as frozen [records](../custom_components/matic_robot/plan_records.py); the active plan's target is its room, else its custom area, and `LastRun.running` is the one test of a running run. The stored run changes only on a commit's draft, which `draft_run` returns, or while loading.
The [managed executor](../custom_components/matic_robot/managed_executor.py)
orchestrates runs through its dispatch, [leg](../custom_components/matic_robot/managed_leg.py), area, observation
and reconciliation modules. One leg runner runs a mission of one or more rooms and announces each room event; its [settlement](../custom_components/matic_robot/leg_settlement.py) credits, skips, cancels or leaves due each room once the mission ends, and recovery settles a verifying leg through the same code.
The [run machine](../custom_components/matic_robot/run_machine.py) moves a run through its queue and says what to checkpoint, including the verifying write; its `count_room` is the only writer of a run's room tally, which the ledger and native history both call so a room is counted once. After a restart, [recovery](../custom_components/matic_robot/restart.py) feeds the stored run to it as one `Restarted` event, which resumes the run at its checkpointed phase or ends it. An accepted or handoff run then continues in the executor's loop; a verifying leg only finishes its history read and settles its rooms, since the loop would dock or start the next leg. A new run announces `plan_started` once the ledger records it, and one finalizer ends every run and announces `plan_finished`. Plan actions start a run through run control as a background task and return its `run_id` once the robot has the first command, or with `wait` when the run ends. Every run, new or restarted, registers with its robot's actor, which unload stops and awaits. The run starts legs and areas through a [robot port](../custom_components/matic_robot/robot_port.py)
with the [robot commands](../custom_components/matic_robot/robot_commands.py) the vacuum's clean starts use,
and observes the session's typed state through it, not Home Assistant entity state. [Native history](../custom_components/matic_robot/native_history.py) and [grouped reconciliation](../custom_components/matic_robot/grouped_native_reconciliation.py) match room evidence to an owned session. Completion and cadence credit require their own evidence; a UI update or an unnamed area summary is not room proof. Every Stop, from the vacuum or the stop action, is admitted by [one fence](../custom_components/matic_robot/stop_return.py) that applies the run's stop policy and saves its intent. The vacuum's Stop, Return to base and a run's own cleanup STOP the robot through [stop return](../custom_components/matic_robot/stop_return.py), which sends DOCK only once the robot reports that stop settled and then closes the run at the dock.
Each room the robot's history confirms, during the run or reconciled later, or that Home Assistant [saw finished](../custom_components/matic_robot/observed_rooms.py) before a queue change, becomes one [verified completion](../custom_components/matic_robot/verified_completion.py), the only writer of its daily-limit receipt, rotation row, room statistics and cadence credit. Those stores keep different windows: receipts for 72 hours, rotation rows and statistics as running totals, and the shared schedule's replayable ledger.
What the robot's own session records say about each room is [read](../custom_components/matic_robot/room_statistics.py) and [stored](../custom_components/matic_robot/room_statistics_store.py) apart from that verified history: a mode a session disputes stays rejected, and a session a managed run accounts for is left to it. The [room results](../custom_components/matic_robot/room_results.py) rules pick which of the two a room's statistics sensors show; the sensors only display it.
See the [plan run contract](e2e-contract.md) and [cleaning results](native-cleaning-results.md).

## Home Assistant interfaces

[Services](../custom_components/matic_robot/services.py) compose action
registrations for execution, editing, controls and firmware. Every action but the two firmware research ones, which work offline, is a
platform entity service of the vacuum: core resolves the target and checks control permission, and the shared
[context](../custom_components/matic_robot/service_context.py) first refuses a target with an unavailable or no loaded robot, then checks administrators; [schemas](../custom_components/matic_robot/service_schemas.py)
and [plan preparation](../custom_components/matic_robot/service_plans.py) validate and prepare requests. Local HTTP views use the shared
[entry lookup](../custom_components/matic_robot/http.py) and expose bounded,
authorized projections for [plans](../custom_components/matic_robot/plan_views.py)
and [areas](../custom_components/matic_robot/area_views.py). The [assistant APIs](../custom_components/matic_robot/llm.py)
are read-only status, control (status plus control tools, under 0.5's id) and firmware research; Assist gets status and control.
[Shared authorization](../custom_components/matic_robot/llm_common.py) admits current administrators and, on every path, only robots whose vacuum is exposed to the calling assistant.
The run lifecycle is announced once, as `matic_robot_*` bus events from the executor, ledger and session (the list is `RUN_EVENT_TYPES` in [const](../custom_components/matic_robot/const.py)). The [Cleaning run event entity](../custom_components/matic_robot/event.py) and the [device triggers](../custom_components/matic_robot/device_trigger.py) read those events and fire none of their own. The entity stays available while the robot is unreachable, and its state changes are the run's only logbook entries; Home Assistant's `event.received` trigger works on it. Interface adapters do not establish independent cleaning or map truth. Actions, assistant tools, buttons and photo checks send direct commands through [robot controls](../custom_components/matic_robot/robot_controls.py), not `vacuum.send_command`, and like a vacuum action send nothing while the robot is unreachable; `vacuum.send_command` keeps the [documented commands](robot-command-actions.md), `resume` for Matic Map, and until 0.7 the deprecated clean and motion commands.

[Floor layers](../custom_components/matic_robot/floor_layers.py) are the one reader of the robot's semantic map: when an entry loads, after each clean and when Matic Map asks for an old copy. [Floor hazards](../custom_components/matic_robot/floor_hazards.py) groups the cord, cloth and pet waste cells of a read into items, and the [hazard tracker](../custom_components/matic_robot/hazard_tracker.py) compares those with the items it keeps for that map, fires `matic_robot_hazard_detected` for new ones and drops those the robot no longer marks. A read made while the robot is out never reaches the tracker, since the robot is still changing its map.

[Photo trips](../custom_components/matic_robot/photo_tours.py) check privacy, room, schedule and robot ownership before capture. Each entry runs at most one trip; unload ends it and waits for it before closing the session. [Viewpoints](../custom_components/matic_robot/viewpoints.py) hold the saved spots and [photo routes](../custom_components/matic_robot/photo_routes.py) the saved lists of stops, each with a button. The [photo library](../custom_components/matic_robot/photo_library.py)
saves each photo to disk in an album, the [views](../custom_components/matic_robot/photos.py)
serve photos and previews, [photo clearing](../custom_components/matic_robot/photo_clearing.py) deletes old trip photos from the robot, and the [photo guide](photo-tours.md) has the limits. [Before and after photos](../custom_components/matic_robot/before_after_photos.py) are two such trips around a plan run, never part of it: the first ends before the executor is asked to start, and the second follows `plan_finished`. Only each photo's record names its run and room, so a restart in between picks up from there.

## Map Studio

The frontend's [HA adapter](../frontend/map-studio-v4/hass-adapter.ts) projects Home Assistant state, with the current room and run status from their sensors and the managed run, its target and its Smart Stop phase from the `run` summary that History publishes on the Cleaning history sensor;
the [workspace store and coherence machine](../frontend/map-studio-v4/state.ts)
manage state, identity and admission. The [effect controller](../frontend/map-studio-v4/effects.ts)
routes Home Assistant admission and actions around that shared state. Separate
controllers own [workspace synchronization](../frontend/map-studio-v4/workspace-synchronizer.ts),
[catalog resources](../frontend/map-studio-v4/catalog-resources.ts),
[spatial reads and recovery](../frontend/map-studio-v4/spatial-resources.ts),
[motion](../frontend/map-studio-v4/robot-motion-controller.ts), room previews,
home shortcuts and run history.

The synchronizer opens a workspace stream after the map is ready. The
[stream’s snapshot handler](../frontend/map-studio-v4/workspace-snapshot-projection.ts)
loads with the transport. It owns the revision cursor for one user and robot.
If a store listener changes that selection, the handler drops any remaining
work from the old stream. A removed robot stays disconnected until a fresh
catalog read succeeds.

The [sheet controller](../frontend/map-studio-v4/sheet-controller.ts)
owns sheet interaction. The [renderer](../frontend/map-studio-v4/renderer-controller.ts)
owns the canvases and the frame loop; its camera, GPU resources, overlays,
robot mesh and hit-testing are modules beside it, held to a [frame cost](performance-frame-cost.md).
The [gesture controller](../frontend/map-studio-v4/gesture-controller.ts)
owns map interaction. Workflow, history and drawing assets load on demand.
The [dashboard card](../frontend/map-studio-v4/card.ts) and the household view share their [controls](../frontend/map-studio-v4/household-controls.ts) and [map feed](../frontend/map-studio-v4/household-map.ts). Home Assistant loads the card's small [loader](../frontend/map-studio-v4/card-loader.ts) on every page; it registers the card and imports the rest once a dashboard shows one.

The [map store](../custom_components/matic_robot/slam_map_store.py) owns live
admission and recovery. It validates pages in the executor, and the scene, history
and camera share [one decode per revision](../custom_components/matic_robot/slam_decoded_map.py). The [snapshot codec](../custom_components/matic_robot/slam_snapshot.py)
validates persisted maps without proving a live session. The [page store](../custom_components/matic_robot/slam_page_store.py) saves them as a [binary page log](../custom_components/matic_robot/slam_page_log.py), appending only changed pages and committing each save by writing its JSON index; it rewrites the log once dead records outweigh live ones. The client decodes
[SLAM tiles](../custom_components/matic_robot/client/slam_tiles.py); the integration encodes
[scenes](../custom_components/matic_robot/scene_encoding.py), outlines [floor types](../custom_components/matic_robot/floor_types.py) and traces
[geometry](../custom_components/matic_robot/slam_geometry.py). HTTP views
serve authorized projections, built through one [schema](../custom_components/matic_robot/map_schema.py) (the scene metadata's is the [scene schema](../custom_components/matic_robot/scene_schema.py); the plan and daily limit views have the [plan schema](../custom_components/matic_robot/plan_schema.py), the workspace socket its [own](../custom_components/matic_robot/workspace_schema.py)) from which `scripts/contract_types.py` generates Matic Map's [wire types](../frontend/map-studio-v4/backend-schema.ts); the browser still validates every value it reads. The [live scene view](../custom_components/matic_robot/slam_scene.py) serves a manifest of content-addressed pages, encoded in the executor; Matic Map fetches only the pages it lacks and assembles the scene in its [parser](../frontend/map-studio-v4/scene-parser.ts). Whoever may read the robot's Map camera may read the live scene ([map access](../custom_components/matic_robot/map_access.py)); a user who is not an administrator learns its revision and the robot's position from the [household map view](../custom_components/matic_robot/household_map.py). The administrator-only [workspace socket](../custom_components/matic_robot/workspace_socket.py) announces each new scene revision, and its snapshot on every subscribe carries the current one; without a subscription, the five-second catalog poll does, and a lost Home Assistant connection shows Reconnecting over the last map until a fresh catalog reloads it. The catalog row counts the floors the history view lists; above one, Matic Map reads that list once the live map shows and again when the robot changes floor, the count changes or the socket announces a history revision. Saved-map scenes are served whole. Server-side [floor](../custom_components/matic_robot/floor_render.py)
and [SLAM](../custom_components/matic_robot/slam_render.py) renderers produce local PNG projections; they do not authorize commands.

[Area binding](../custom_components/matic_robot/area_binding.py) relates saved
areas to a verified floor through the v7 binding, the only one it writes. Separate modules handle bounded
[geometry](../custom_components/matic_robot/area_binding_geometry.py), floor-scoped [Repairs](../custom_components/matic_robot/area_binding_repairs.py)
and the [bindings 0.5 saved](../custom_components/matic_robot/area_binding_legacy.py), read through their exact v7 form
until the startup upgrade stores it. Any older binding is invalid and its area must be redrawn.

## Tests and delivery

[Testing](testing.md) says what each kind of test proves. Review and CI, a
check of the installed release, behavior on a real robot and the owner's release
approval are separate steps; see [Contributing](../CONTRIBUTING.md#releasing).
