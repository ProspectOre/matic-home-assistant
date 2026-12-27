# Matic 0.6 beta 1

Guides: [Matic Map](map.md), [features](features.md), [actions](actions.md) and [entities](entities.md).

## Highlights

**New look**

- **A redesigned Matic Map.** **Home**, **Plans**, **Photos** and **Activity** each
  have a tab, and the robot's status stays in view above them. Every screen has
  one way back, and the layout fits a phone, a tablet and a desktop.
- **Much higher quality maps.** Zoom in and the floor, walls and furniture are solid
  surfaces, where 0.5 drew dots. Rooms have softer colors that are easy to tell
  apart, and their names keep clear of each other.
- **A live robot in 3D.** It turns as it drives. A compass and a **2D**/**3D** button
  sit on the map, and the floor it has vacuumed or mopped is drawn in as it cleans.

**See it**

- **Watch a clean again.** Open a clean in **Activity** and play it back: the robot
  drives its path on the map, and the trail's color runs from blue at the start to
  yellow at the end.
- **Photo trips.** Tap the map where the robot should go, point the camera and take
  a photo. Add more spots to make a trip, and save it to use again.

**Run it**

- **Schedules.** See the next clean and the whole week. Add, change, switch off or
  remove the cleaning and water refill schedules the robot keeps.
- **Change a running clean.** Skip a room or custom area, clean one next, or clean
  one again.
- **Skip occupied rooms.** A plan can leave out rooms whose occupancy or presence
  sensor is on when the run starts.
- **Go to a room, a spot or the sink.** Send the robot there without cleaning, then
  back to its dock.
- **Clean a stain.** Tap the floor and choose **Dry stain** or **Wet spill**.

**Set it up**

- **Draw zones.** Draw a no-go or pass-through zone in any shape, or tell the robot
  a floor is carpet or hard floor.
- **Rename** the robot, its floors and its rooms.
- **A dashboard card.** Put the live map, the robot's status, **Clean everything**
  and your saved plans on any dashboard. [Add the card](dashboard-card.md).
- **Bag alerts, maintenance reminders and a Wi-Fi signal map.**
- **Spanish and French.** The translations are automatic and no Spanish or French
  speaker has checked them yet; [report anything that reads wrong](https://github.com/ProspectOre/matic-home-assistant/issues).

Some of this has only been tried on a simulated robot; see
[what is untested](release-notes-0.6.0-beta1.md#not-yet-tried-on-a-real-robot). Make a
backup and read [Before you update](release-notes-0.6.0-beta1.md#before-you-update)
first: 0.6 has no default plan, and some entities and actions are gone.

## Matic Map

- **[Cleaning routine](room-schedules.md).** Share progress across plans
  or keep it in one plan. An early confirmed mop starts
  the mop count over. The vacuum count stays independent. Previous results
  keep their original credit.
- **[Smart Stop](cleaning.md#stopping-a-plan).** Set a separate percentage for
  each room in a plan or one-time clean. If the room’s progress is unknown,
  the robot docks immediately unless you chose 0% to always finish the room.

- **Recovering the live map.** Ride Along keeps the last map in view during a
  disconnect, then resumes on the same floor after a fresh robot position.
  A saved map links back to the live floor for the current clean's coverage.
- **Starting after a long idle.** Before a Start can use an old Home Assistant
  status, Matic Map checks the robot directly. It does not automatically
  resend a command after a disconnect.
- **A command without an answer.** If Home Assistant can't tell whether the robot
  took a command, Matic Map asks the robot by itself, from 20 seconds after the
  command, until it answers. Until then it holds other starts and never sends the
  command twice. Stop stays available. A start, Stop, Pause or Resume that came to
  nothing says so.
- **Pause and Resume after a long wait.** Both work on a robot that has stood
  paused, or cleaned without a change, for minutes.

- **Interrupted edits.** Reopen the same plan or area editor on the same
  browser and floor within 24 hours to [restore a local draft](privacy.md#recover-an-interrupted-edit).
  You choose whether to restore or discard it.
- **Choose rooms.** **Cancel** and **Clean** sit together at the bottom, and
  **Save as plan** is a button in words above the rooms. A room's settings open
  on the same screen as in a plan.
- **Robot settings.** The gear opens settings as their own page. **Photo privacy**
  and **Count app-started cleans** are there too, so you no longer need the
  integration's own settings for them. So are **Cleaning defaults**, the mode and
  coverage new plan rooms and one-time cleans start with.
- **Names.** Administrators can rename the robot, its floors and the current
  floor's rooms under **Names** in Robot settings. The Matic app shows the same
  names. Saved plans, cleaning history and Home Assistant areas follow a renamed
  room; automations that mention its old name need the new one.
- **Delete photo.** Administrators can delete a photo from the robot and Home
  Assistant while viewing it. Matic Map asks first, because it can't be undone.
- **Vacuum coverage.** One line says what Quick, Optimal or Heavy duty does.
- **Clean everything for the whole household.** Users who are not administrators
  can start it when a room has a daily limit. It follows the shared routines and
  leaves out rooms that reached their limit. Automations can do the same with
  Clean room sequence's `all_rooms`.
- **Full map.** The map takes the whole panel, with one way back.
- **Plans.** Preview the next clean before you start it. **Edit** opens on
  the plan's rooms; its name, cleaning order and other rules are in one row
  under them. A plan looks and works the same on **Home** and in **Plans**.
  **More actions** > **Duplicate** starts a new plan from this one. **Save**
  always stays in view and says what it is waiting for.
- **Activity.** Browse cleans and photo trips by day, for the whole home or
  one room. Tap a clean to open its page, with its trail, its photos and the
  result for each room and custom area. This includes
  cleans started in the Matic app or by a schedule on the robot. Each clean's row
  shows the robot's small map of what it vacuumed and mopped, when it kept one.
- **How a clean ended.** Finished, stopped, ended after the current room by
  Smart Stop, low battery, a robot problem, or another task took over.
- **What started a clean.** A clean from the robot's history says whether the
  Matic app, a schedule, the robot's button, voice, a gesture or Matter started
  it, and a plan another clean took over names what started that clean.
- **Map of each clean.** Open a clean to see the robot's own map picture of it,
  for the recent cleans the robot still keeps.
- **Robot trail.** Opening a clean draws the robot's path on the map. Drag the
  slider or press play to watch it again: the coloured trail ends at a 3D
  model of the robot and grows as it drives, and the rest of the path stays faint. The trail's
  colour runs through the whole clean, from blue at the start to yellow at the
  end, and the slider shows the same colours. Its lines are thin enough to leave
  the floor in view.
  Small arrowheads show the way it went. A centre stripe marks backing up when the reported heading supports
  it. The trail keeps more detail around tight turns, and keeps the robot's
  short steps back and aside.
- **3D robot.** The live robot is a 3D model that turns with its heading.
- **Ride along** keeps the robot centered in 2D and 3D. Drag to rotate, tilt in 3D
  or pinch to zoom. Tap **Ride along** again to restore your previous view.
- **Compass and 2D/3D.** Two buttons sit under Map options. The compass points the
  way the map is turned, and one press straightens it. **2D** or **3D** switches
  the view and keeps your place. **Turn** and **Tilt** are in Map options.
- **Floors.** In a home with more than one mapped floor, the floor menu lists
  them and the live map follows the robot to its floor. If the map doesn't
  load, **Try again** reads it again.
- **This clean.** While the robot cleans, Home names the room, such as
  **Cleaning Kitchen**, and lists the clean: what a plan run has finished, the
  robot's own queue, then the run's later rooms and custom areas. Open a room
  or area to skip it, clean it next or clean it again, or add another room.
- **Zones.** No-go, stair and pass-through zones show on the map in the Matic
  app's colours; stairs carry a stairs sign. A room or custom area that overlaps
  one says what the robot skips there. Tap a room to draw a no-go or
  pass-through zone in any shape, with the same tools as a custom area, or to tell
  the robot the floor there is carpet or hard floor. Each can be removed again
  from the map. Matic Map confirms each change from the robot's own map.
- **Wi-Fi signal.** Turn on the robot's **Wi-Fi survey** switch, and the robot
  scans Wi-Fi again 5 seconds after each scan ends while it's away from the dock. In **Map
  options**, turn on **Wi-Fi signal** to see surveyed cells in four bands,
  from Strong to Very weak. Tap a spot for its reading or a labeled nearby
  estimate. **Clear Wi-Fi survey** starts over, for example after you move
  your router.
- **Carpet and vents.** In **Map options**, turn on **Carpet and vents** to see
  the rugs and floor vents the robot has found: carpet in brown, vents in blue.
- **Photos.** Tap the map where the robot should go, drag the arrow to point the
  camera and press **Take photo**. Add more spots to make it a trip, and save
  either to use again. Photos appear in their spots as the robot
  takes them, with any AI answer beside each. Star, download and compare photos
  with an earlier one from the same spot.
- **Status while cleaning.** The status shows whether the robot is cleaning the
  interior, edges or toekicks, and the robot's estimate of the time left. The
  same values are the **Cleaning phase**, **Run progress** and **Time
  remaining** sensors, for cleans started anywhere.
- **Large maps.** Home Assistant saves the robot's map one page at a time in
  its own file, so saving a large photographic floor no longer rewrites and
  copies the whole map.
- **Live cleaning coverage.** While the robot cleans, the live map outlines the
  floor it has covered since tracking began: solid for vacuumed, dashed for
  mopped, double for both. See [Matic Map](map.md).
- **Reconnecting.** The live map updates as the robot maps. If the connection
  to Home Assistant drops, the last map stays on screen while the status says
  **Reconnecting**.

## Plans

- **Skip occupied rooms.** With **Skip occupied rooms** on, a plan leaves out
  rooms whose occupancy or presence sensor in the room's Home Assistant area is
  on when the run starts. A plan can name one sensor for a room instead.
- **Held rooms keep their place.** A held room isn't cleaned, and under Smart
  Order its priority carries over to the next run. The Run view names the sensor
  holding each room, and each held room fires **Room held**.
- **Rooms changed in the Matic app.** Your plans and Home Assistant areas follow
  a room when a map edit renames it or gives it a new ID under the same name.
  Its settings, clean history and daily limit stay, and a new ID restarts its
  cleaning routine progress. A Repair appears only when a room a plan or an area
  uses is gone with no clear replacement, and clears by itself if the room comes
  back.
- **Tiptoe for one room.** Turn on **Tiptoe** for a room in a plan and the robot
  moves more quietly there, even outside its quiet hours. Home Assistant
  shifts the robot's quiet hours for that room and puts them back afterwards.
  The **Tiptoe** switch and **Tiptoe start** and **Tiptoe end** times set the
  robot's daily quiet hours. See [plan actions](plan-actions.md#tiptoe-for-one-room).
- **One-time room clean.** Unsaved room runs started from Matic Map are called
  **One-time room clean**.

## Robot commands

- **Cleaning defaults.** Actions that omit cleaning mode or vacuum coverage now
  use the robot's configured defaults. Existing automations that relied on
  omitted fields now follow those settings instead of the former vacuum-and-mop
  and standard-coverage defaults. Explicit action settings are unchanged.
- **Send to sink.** `vacuum.send_command` with `command: sink_summon` sends the
  robot to the sink location saved in the Matic app and waits up to 15 minutes
  for a refill. Sent during a clean, the robot keeps its task and carries on
  after the refill.
- **Go to room.** The **Go to room** action (`matic_robot.go_to_room`) and the
  `go_to_room` command send the robot to one room, by name or ID, without
  marking it cleaned. In Matic Map, pick one room and press **Go to room**,
  or tap the floor and press **Go to this spot**.
- **Clean a stain.** Tap the floor in Matic Map, set the size of the spot and
  choose **Dry stain** or **Wet spill**, like Target stain in the Matic app. See
  [Clean a stain](robot-command-actions.md#clean-a-stain).
- **Stay put and emotes.** The `stay_put` command keeps the robot where it is
  instead of returning to the dock. `emote` with `kind: snap` takes a photo
  with the robot's camera.
- **Clean again.** The `redo_last_clean` command repeats the robot's most
  recent finished clean, like **Clean again** in the Matic app.
- **Repeat after a skip.** **Repeat last clean** offers every room of a plan run
  except the ones you skipped or ended the clean before with **Finish after this
  room**, though Matic's own record names only the last rooms it was sent. A run
  from before this update isn't offered if its record is short.
- **Skip, next and again.** **Skip room**, **Clean room next** and **Clean room
  again** change what the robot cleans next, as the queue sheet in the Matic
  app does. Each takes one room by name or ID and returns once the robot shows
  the change. In a plan run, a skipped room keeps its place, so the next run
  still treats it as due. During a plan run they also skip, move or repeat a
  custom area, or a room in a part that hasn't started, by changing the run's
  remaining parts. Skipping the area being cleaned stops it and the run goes
  on to its next part ([changing a running clean](queue-changes.md)).
  Rooms finished before a change keep their credit: Matic's own record leaves
  them out, so Home Assistant counts a room it saw Matic clean and then leave
  for the next one ([how it counts](native-cleaning-results.md#rooms-finished-before-a-queue-change)).
  This worked with **Skip room** on a robot. The other two and Smart Stop use the
  same rule, but haven't been tried on a real robot after a finished room.
  For a room counted this way, **Last cleaned** shows when Matic was last seen
  cleaning there, and **Last clean duration** is unknown until the room's next
  clean, because Matic gives no time for it. A Home Assistant restart before the
  change doesn't lose the credit, unless Matic moved on during the restart or
  less than about half a minute before it.

## Robot status

- **Robot schedules.** `calendar.matic_native_schedules` shows each enabled
  weekly schedule from the Matic app, with its rooms and cleaning mode.
  Schedule details stay out of Recorder. In Matic Map, an administrator can open
  **Schedules** in Robot settings. It shows the next clean and the week, then
  each schedule in plain words with a switch. **Add** makes a cleaning or a water
  refill schedule, and opening one changes or removes it. A schedule that cleans
  its rooms in different ways keeps its rooms and cleaning mode; those change in
  the Matic app.
- **Water refill.** When the robot runs out of water while mopping, it drives to
  the sink and waits there to be refilled. The vacuum shows paused with a
  `water_refill` attribute of `heading_to_sink` or `waiting_for_refill`, a plan
  holds the room and its clock, and Matic Map says **Heading to the sink** and
  **Waiting for a water refill**. The robot carries on by itself once refilled;
  Start is refused meanwhile, because it would replace the clean.
- **Charging in the middle of a clean.** While the robot charges to resume, a
  plan holds the room and its clock, so Smart Stop and the room's usual time no
  longer count the charging.
- **Robot alert.** Names a full or missing bag, or an open lid. A bag alert
  raises a Repair with the fix, which clears when the robot stops reporting it.
- **An open lid in the middle of a clean.** The vacuum shows paused and Matic
  Map says to close the lid. A plan holds the room and its clock meanwhile. The
  robot carries on by itself once it's closed, as one did in a plan run. Start is
  refused until then, because it would replace the clean. An automation that
  waits for the vacuum to start cleaning can run again when the lid is closed.
- **A full bag in the middle of a clean.** While the robot is paused with its
  clean kept, the plan and the room's clock wait too, and Matic Map says to
  replace the bag. Home Assistant never restarts the robot by itself. If the
  robot drops the clean, the plan ends.
- **A clean that finishes right after a pause.** Its rooms now count even if Home
  Assistant didn't see it resume, for example because the robot was offline.
- **Maintenance suggested.** On while the robot's newest monthly recap suggests
  maintenance; its `recap_month` attribute names the month. The recap doesn't
  say which part, so check the brush roll, side brush, mop roll, caster and
  wedge.
- **Bag pass ends.** Shows when an active bag pass runs out.
- **Photos.** **Take photo** asks the robot to take a picture, and **Latest
  photo** shows the newest one, including photos taken in the Matic app.
- **Photo trips.** Turn them on and choose no-photo rooms under **Photo
  privacy**, then send the robot to rooms and saved spots to photograph
  each. Notification links show pixelated previews by default. The **Matic:
  Photo trip on alert** blueprint runs one when a sensor turns on. Save the
  stops as a [trip](photo-routes.md) and it gets its own button; **Matic: Saved
  photo trip** runs it on a schedule or when everyone leaves, and with an AI
  Task entity tells you only about problems. A stop the robot can't reach no
  longer ends the check, and photos already taken are kept. See
  [Photo trips](photo-tours.md).
- **Time zone Repair.** If the robot's time zone would run its schedules at a
  different local time than Home Assistant's, a Repair says so.

## Automations

- **Smart Stop for each room or custom area.** Turn it off to dock immediately
  without checking progress. For a room, turn it on to finish the room when it
  reaches its progress threshold (50% by default); for a custom area, turn it
  on to finish that area before docking. Existing plans carry their previous
  settings into each room and custom area. Automations using the old plan-wide
  fields still work in 0.6. New automations can set Smart Stop for each entry.

- **Cleaning run.** The event entity `event.matic_cleaning_run` records each
  run event, from a plan starting to the robot's own Cleaning finished, with
  the event's fields as attributes. See
  [run events](automation-events.md#run-events-in-automations-the-logbook-and-the-dashboard).
- **Plan started.** A run fires `matic_robot_plan_started` when it begins.
- **Device triggers for every run event.** Plan started, each room and custom
  area event, Plan docked and the rest join Room finished, Plan finished and
  Cleaning finished.
- **Logbook.** Each run event shows once in the logbook, for example "Matic
  Cleaning run: Room finished".
- **How a clean ended.** The Cleaning finished event and the Recorded cleans
  sensor say whether a clean finished on its own or was stopped, and `unknown`
  for any other ending. Their `started_by` and `latest_started_by` name what
  the robot recorded as starting it, or `home_assistant` for a clean Home
  Assistant sent.
- **Runs across a restart.** After a Home Assistant restart, rooms a run
  can't prove it cleaned end with `partial_native_result`, as in a run that
  never restarted. 0.5's `restart_remaining_queue_unverified` reason is gone;
  automations that match it should match `partial_native_result`.
- **Plans give way.** When the Matic app, the robot's button, voice or a robot
  schedule takes over, a running plan ends as taken over and never sends a
  command to win the robot back. See [Working alongside the Matic app](coexistence.md).

## Assistant tools

- **Sink and rooms.** Assist and MCP clients can send the robot to the sink or
  a room.
- **Recent runs, schedules and zones.** New read-only tools list recent cleans
  and how each ended, the robot's schedules and their next runs, and the
  robot's no-go, stair and pass-through zones with the rooms they cover.
- **Read-only API.** **Matic: Robot status, read-only (administrators only)**
  gives an agent or MCP client the read tools alone. The API 0.5 called
  **Matic: Robot status (administrators only)** is now **Matic: Robot status
  and control (administrators only)**; agents and MCP servers set up with it
  keep every tool. See [assistant tools](assistant-tools.md).

## Removed in 0.6

Matic (Unofficial) 0.6 removes 14 entities, 6 actions and 4 vacuum attributes that repeated
something else. Each time it starts, 0.6 deletes any of the 14 entities it
finds in Home Assistant, enabled or not, so going back to 0.5 and updating
again leaves none behind. A call to a removed action fails. Matic
(Unofficial) 0.5.4 and 0.5.5 show a Repair for a removed action when it runs and for a removed
entity something still uses. Update the automations, scripts, dashboards and
templates that use one.

- **Cleaning order for one run.** Run plan (`run_selected_plan`) takes an
  optional `run_behavior`: `intelligent` for Smart Order or `ordered` for Saved
  order. Leave it out to use the order saved with the plan.
- **Imported blueprints.** A Matic (Unofficial) cleaning blueprint imported before 0.5.4
  calls a removed action. The Repair **Robot blueprints need an update** has a
  Submit button that switches your copies to Run plan with the same cleaning
  order and reloads your automations.
- **Runs in progress.** A plan run started with a removed action carries on
  after the update as a Run plan run.
- **Internal event.** Home Assistant no longer fires the undocumented
  `matic_robot_native_history_updated` event.

Entity IDs assume a robot named "Matic".

### The default plan and default custom area

0.6 has no default plan or default custom area. Each saved plan has a **Run
{plan}** button and each custom area a **Clean {area}** button, on from the
start, that follow a rename and go when you delete the plan or area. What
changes for an automation, script or dashboard:

- **The old Run plan button.** If you had turned it on, it is now the button of
  the plan that was the default when you updated, with the same entity ID. The
  same goes for Clean custom area. An automation that picked a plan in the
  selector and then pressed the button now always runs that one plan.
- **The selectors and Next room to clean.** They are gone. If one was in use, a
  Repair lists the automations and scripts that still name it. Check dashboards
  and templates yourself.
- **Run plan without a plan.** An action or blueprint that leaves `plan` empty
  still works while the robot has one plan. With several, it used to run the
  default; now it fails, cleans nothing and names the plans, and a Repair names
  the automation or script. The same goes for the other actions that let you leave `plan` out.
- **Saving a plan with `select`.** The action refuses the field. Remove it.

| Removed | Use instead |
| --- | --- |
| `select.matic_saved_cleaning_plan` (Default cleaning plan) | The button of the plan to run, or `run_selected_plan` with `plan` |
| `select.matic_custom_cleaning_area` (Custom cleaning area) | The button of the area to clean, or `clean_area` with `area` |
| `button.matic_run_selected_plan`, `button.matic_clean_selected_area`, if never turned on | The button of the plan or area |
| `sensor.matic_next_cleaning_room` (Next room to clean) | The `next_room` attribute of the plan's button, or `preview_plan` for the whole order |
| `run_selected_plan`, `preview_plan` or another action without `plan`, on a robot with several plans | The same action with `plan` |
| `select` in `save_plan` | Nothing; saving a plan no longer chooses it |
| `selected_plan` in the `list_plans` response | Nothing; name the plan in each action |
| `selected_plan`, `selected_plan_name`, `selected_area` and `selected_area_name` attributes of `sensor.matic_cleaning_history` | Nothing; each plan and area has its own button |
| **Default plan** in the integration's settings | The plan's own button |

### Other entities, actions and attributes

| Removed | Use instead |
| --- | --- |
| `intelligent_clean` (Run Smart Order) | `run_selected_plan` with `run_behavior: intelligent` |
| `clean_entire_plan` (Run saved order) | `run_selected_plan` with `run_behavior: ordered` |
| `select_plan` | The plan's own button, or `run_selected_plan` with `plan` |
| `save_plan_room`, `move_plan_room`, `delete_plan_room` | `save_plan` with the plan's whole room list, or the plan editor in Matic Map |
| `button.matic_intelligent_clean`, `button.matic_clean_entire_plan` | The plan's own button, or `run_selected_plan` with `plan` and `run_behavior` |
| `button.matic_stop_intelligent_cleaning` | `vacuum.stop` on `vacuum.matic` |
| `binary_sensor.matic_paused`, `binary_sensor.matic_returning` | `vacuum.matic` in state `paused` or `returning` |
| `sensor.matic_activity` | The state of `vacuum.matic`: `ready` reads `idle`, and `charging` reads `docked` with `binary_sensor.matic_charging` on. Its `errors` are on `binary_sensor.matic_problem`, where the first item is what `primary_error` held. Its error codes are the `codes` attribute of `sensor.matic_robot_alert`, and `current_area` is `sensor.matic_current_area` |
| `binary_sensor.matic_fully_charged` | `sensor.matic_battery` at 100 while `binary_sensor.matic_charging` is on |
| `sensor.matic_rooms` | The `rooms` attribute of `vacuum.matic`, which maps each room ID to its name |
| `sensor.matic_update_state`, `sensor.matic_update_channel` | The `update_state` and `update_channel` attributes of `update.matic_firmware` |
| `sensor.matic_scheduled_cleanings` | `calendar.matic_native_schedules` (Robot schedules) |
| `sensor.matic_protocol_version`, `sensor.matic_dock_detections`, `sensor.matic_sink_summon_locations` | The device page's Download diagnostics file. Automations cannot read it |
| Mopping water flow above 1.5× on `number.matic_water_flow` | 1.5×, the most the robot and its app allow. The robot kept 1.5× for anything higher |
| Attributes `charging` and `problem` of `vacuum.matic` | `binary_sensor.matic_charging` and `binary_sensor.matic_problem` |
| Attributes `current_area` and `low_charge` of `vacuum.matic` | `sensor.matic_current_area` (Current room) and `binary_sensor.matic_low_charge` |

## Deprecated, removed in 0.7

`vacuum.send_command` with `start`, `clean_all`, `clean_rooms`,
`clean_segments`, `pause`, `stop`, `dock` or `return_home` still works in 0.6,
and the first use of each logs a warning. Matic (Unofficial) 0.7 removes them.

| Deprecated | Use instead |
| --- | --- |
| `start`, `clean_all` | `matic_robot.clean` without `rooms` |
| `clean_rooms`, `clean_segments` | `matic_robot.clean` with `rooms` |
| `pause`, `stop` | `vacuum.pause`, `vacuum.stop` |
| `dock`, `return_home` | `vacuum.return_to_base` |

## Not yet tried on a real robot

These pass on the simulated robot only. If one goes wrong for you, please
[open an issue](https://github.com/ProspectOre/matic-home-assistant/issues/new/choose).

- **Refilling at the sink in the middle of a mop.** A refill with no clean
  running worked on a robot.
- **Keeping a room's daily limit** when the Matic app gives the room a new ID.
  Its clean history followed the new ID on a robot.
- **A long plan from start to finish.** Two-room plans finished on a robot; a
  plan of eight rooms was started and then stopped.
- **Starting and stopping a clean as a user who isn't an administrator.**
- **Charging in the middle of a plan.** The room and its clock should wait.
- **A clean that ends right after a pause**, before Home Assistant sees it
  running again. Its finished rooms should count.
- **Repeat last clean after a skipped room** or another queue change. It should
  start every room of that clean except the skipped ones.
- **Restarting Home Assistant before you skip a room.** Rooms finished before the
  restart should still count. Without a restart, this worked on a robot.
- **Matic Map asking the robot by itself** after a command got no answer.
- **A bag that fills up in the middle of a plan, on this version.** An earlier
  build waited through one on a robot.
- **What Home Assistant shows while the lid is open.** A plan run on a robot
  carried on through an open lid, but showed cleaning and an unknown alert. The
  room and its clock should wait too.
- **A Matic app schedule starting at a time set from Home Assistant.** Adding,
  changing, switching and removing cleaning and refill schedules worked on a
  robot.
- **The Tiptoe switch and its start and end times.** Tiptoe for one room of a
  plan worked on a robot.
- **Photos taken around a full turn.** A photo trip to saved spots, with one
  stop the robot couldn't reach, worked on a robot.
- **Drawn pass-through, carpet and hard floor zones.** Round zones of each kind
  worked on a robot, and so did one L-shaped no-go zone: it came back as one zone
  in that shape and was removed completely. It was sent through Matic Map's
  request, not drawn by hand. Matic Map tells you if the robot saves a different
  shape.
- **Adding or removing a zone beside one drawn in the Matic app.** Each kind of
  round zone, and a second zone beside a first, was added and removed on a map
  where Home Assistant had drawn them all. Check in the Matic app that your other
  zones are still there.
- **What Cleaning history says when the robot gives up on a stain.** One robot
  drove to two dry stains and left without cleaning them. Later that day it
  cleaned a dry stain on the same spot, and a wet spill, and the cause isn't
  known. If yours leaves a stain, start it again. The robot records giving up
  the way it records a Stop, so the history may only say **Stopped before it
  finished**.
- **Going back to 0.5.** The steps under
  [Before you update](release-notes-0.6.0-beta1.md#before-you-update) were run on test
  copies, not on a home in use.

## Before you update

- **Update from 0.5.4 or a later 0.5 release.** From anything older, install 0.5.4 first and
  restart once, then install 0.6. If 0.6 finds a configuration from 0.4 or
  plans last saved by 0.5.0 or older, it changes nothing, doesn't start and
  shows a Repair asking for 0.5.4. Your current release still runs on that
  data. 0.6 can't tell 0.5.1 to 0.5.3 from 0.5.4 and starts on them.
- **Back up first.** Make a Home Assistant backup before installing. To go back
  to 0.5, restore that backup. 0.5 can't read the saved maps 0.6 writes, and it
  hides custom areas 0.6 converted, so plans that use them won't run there
  until the areas are redrawn. Without the backup, 0.5 shows an empty live map
  until the robot sends it again.
- **No more default plan.** An action, automation or blueprint that runs a plan
  without naming it stops working on a robot with several plans. See
  [what changes](release-notes-0.6.0-beta1.md#the-default-plan-and-default-custom-area).
- **Run plan returns sooner.** Run plan (`run_selected_plan`) and Clean room
  sequence (`clean_room_sequence`) now return once the robot has the run's
  first command, with its `run_id`, instead of when the run ends. An automation
  that waited for the clean to finish, or caught a failed run as a failed
  action, needs `wait: true`; see [actions](actions.md#cleaning).
- **Assistant tools follow exposure.** An MCP client or conversation agent
  using the Matic (Unofficial) assistant tools sees only robots whose vacuum is exposed
  under **Settings > Voice assistants > Expose**. Expose the vacuum if a tool
  says no robot is exposed.
- **Actions belong to the vacuum.** Matic (Unofficial) actions are now actions of the
  robot's vacuum entity, with the same fields, targets and responses. A user
  who isn't an administrator needs control of every entity a target names, not
  only the vacuum.
- **Changing plans needs an administrator.** Saving or deleting a plan,
  resetting its history or room schedules, and the firmware research actions
  refuse a person who isn't an administrator, also through a script they run.
  Automations with no user behind them still work.
- **Saved photos follow Latest photo.** A user who isn't an administrator can
  open a saved photo only while they can see the `Latest photo` image.
- **Everyone sees the live map.** Every Home Assistant user can open Matic
  Map. People who aren't administrators can start and stop cleans and follow
  the robot on the live map, whose 3D photo can show the inside of your home.
  To keep the map to administrators, disable the robot's `Map` camera; see
  [Privacy](privacy.md#map-access).
- **Old custom areas.** Custom areas saved before 0.5 that 0.5 never updated
  must be redrawn. A Repair lists them, and plans that use them won't run until
  they are.
- **What carries over.** Your plans, cleaning routines and saved maps carry over.
- **Install.** HACS installs `matic_robot.zip` from the release. For a manual
  install, unpack that zip into `custom_components/matic_robot`.

## Thanks

Thanks to @parkerbxyz for reporting what happens to a saved plan after a room
is removed or re-created, and for explaining when one room should stop
immediately. [Missing-room report #517](https://github.com/ProspectOre/matic-home-assistant/issues/517),
[map-edit request #519](https://github.com/ProspectOre/matic-home-assistant/issues/519),
[Smart Stop request #615](https://github.com/ProspectOre/matic-home-assistant/issues/615).

Thanks to @simplytoast1 for reporting the newer pairing IDs and proposing the
fix in #608. Version 0.5.7-beta1 shipped a fix based on that proposal, and
0.6 includes it. [Pairing report #607](https://github.com/ProspectOre/matic-home-assistant/issues/607),
[proposed change #608](https://github.com/ProspectOre/matic-home-assistant/pull/608),
[beta fix #609](https://github.com/ProspectOre/matic-home-assistant/pull/609),
[0.6 port #610](https://github.com/ProspectOre/matic-home-assistant/pull/610).

Thanks to @d01 for finding why a dropped robot connection could interrupt the
reconnect that followed, and for proposing the fix in #731. 0.6 fixes it in
#732 and includes a test adapted from theirs.
[Proposed change #731](https://github.com/ProspectOre/matic-home-assistant/pull/731),
[0.6 fix #732](https://github.com/ProspectOre/matic-home-assistant/pull/732).
