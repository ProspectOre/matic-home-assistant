# Entities and controls

[Documentation](README.md) · [Automations](automation.md)

Build dashboards, adjust settings, and use cleaning results in automations.
Enable per-room statistics to track each room’s last clean and successful duration.

Each robot has fixed entities and two opt-in statistics sensors per mapped room.

## Names and entity IDs

See the [entity reference](entity-reference.md) for names, IDs, defaults and sensor behavior.

## How entities update

The robot pushes its state, such as the vacuum's activity, battery and errors,
and entities follow within a second. Home Assistant reads the floor plan,
telemetry, run progress and cleaning history itself: every 5 minutes while the
robot is docked and every 30 seconds while it is out. The current-room sensors
refresh every five seconds. If Home Assistant loses the robot for 10 seconds,
the entities that show the robot's state become unavailable until it answers
again. Cleaning run and the sensors kept in Home Assistant, such as run history,
stay available.

## Controls

Use Matic Map for plans, room selection, and custom areas, or the standard vacuum
controls for a full-floor clean, pause/resume, Stop, and dock; the vacuum's Stop
follows a running plan's Smart Stop setting. Default mode and coverage appear
under **Configuration**. Each saved plan and custom area has its own
[button](#plan-and-area-buttons). **Tiptoe** turns quiet hours on or off, and **Tiptoe start** and **Tiptoe end** set them in the robot's local time; the end can fall on the next day. The switch's `active` attribute is true while quiet hours are on now, `room_hours` while a [plan room](plan-actions.md#tiptoe-for-one-room) has borrowed them, and `restoration_pending` while Home Assistant puts them back and cannot. If that keeps failing, the switch stays with an unknown state, the two times are unavailable, and a Repair names the household's hours. Matic Map shows Tiptoe in **Robot settings**.

### Plan and area buttons

Each saved plan has a **Run {plan}** button and each custom area a **Clean
{area}** button. A rename keeps the entity ID, and deleting the plan or area
removes its button. A plan's button runs the plan the way it is saved, in one or
more [parts](cleaning.md#how-a-plan-runs), and is unavailable while the map isn't ready
or the plan can't run. Its `next_room` attribute names the room or custom area
the next run starts with. To pick Smart Order or Saved order for one run, call Run plan with
[`run_behavior`](actions.md#cleaning). To stop a plan, use the vacuum's Stop.

**Active cleaning plan** names a running plan from start to end, with the current room or area in its `active`
attribute; **Rooms cleaned by plans** has `plan_running` on for the same span.

## Cleaning run

**Cleaning run** is an event entity that records each run event: a plan
starting, each room and custom area starting and ending, the plan ending, and
the robot's own Cleaning finished. Its event type names the event and its
attributes hold the event's fields. Its events are the run's logbook entries.
See [run events](automation-events.md#run-events-in-automations-the-logbook-and-the-dashboard)
to trigger on it.

## Maps

`camera.matic_map` provides a labeled room map for dashboards. The photographic
SLAM camera is disabled by default; enable it from the device's entity list if
needed. Both return PNG images. Every user gets [Matic Map](map.md), limited for non-administrators; whoever may see `camera.matic_map` sees its [live map](privacy.md#map-access).

## Photos

The robot has a camera. **Take photo** asks it to take a picture, the same as
the snap emote: it counts down for about nine seconds, then saves the photo on
the robot. `image.matic_latest_photo` shows the newest photo on the robot,
including ones taken from the Matic app, as WebP. Its state is the capture time,
so an automation can act on each new photo when the state changes, for example
send it with `image: /api/image_proxy/image.matic_latest_photo` or save it with
`image.snapshot`. Deleting the newest photo sets an earlier time; to skip that,
add the condition `{{ trigger.to_state.state > trigger.from_state.state }}`.
`photo_count` counts the photos saved in Home Assistant, which keeps them for up
to 30 days and 500 MB (see [photo trips](photo-tours.md)). A photo deleted in
the Matic app stays saved here.

## Maintenance

The robot's monthly cleaning recap can suggest maintenance. **Maintenance
suggested** is on while the newest recap does, and its `recap_month` attribute
names that month. The sensor stays unknown until a recap can be read. The recap
lists parts by code, and which code means which part (brush roll, side brush,
mop roll, caster and wedge) is not known yet, so check them all.

**Bag pass ends** shows when an active bag pass runs out, and is unknown without
one.

When the robot asks for its brush roll to be cleaned, or asks how it looked, Home
Assistant raises a Repair with the same question. Answer it there or in the
Matic app; it clears once the robot stops asking.

## Holiday music

**Holiday music** plays *Oh Hanukkah*, *Deck the Halls* or *Jingle Bells* on the
robot, and shows a song started in the Matic app. It appears once the robot
offers its songs, which it does only in that season, and is unavailable for the
rest of the year.

## Firmware

While the robot reports an update, **Install** on the firmware entity starts it
and shows how much has arrived. The robot also installs updates by itself. An
update that failed shows as waiting again.

The latest version is the release the robot names. A robot that names none reads
"Newer than" the installed version (or "Newer firmware" if that is unknown), in
Home Assistant's language. **Skip** lasts until that text changes. Without a
named release that is after the robot installs firmware or when Home Assistant's
language changes, so a second update offered before the robot installs the first
stays skipped. With no installed version, Home Assistant shows the update's
state as unknown, so there is nothing to skip. The device page shows the
software and hardware versions.

**Restart** restarts the robot. Install and Restart refuse while the robot is
cleaning, paused or driving, or a plan runs. Shutting the robot down stays in
the Matic app.

If **Problem** turns on, its `errors` attribute names the reported conditions,
and **Robot alert** keeps their numeric codes in `codes`; a condition with no
known name appears as `error_code_<n>`.
Codes the robot reports while it sits normally on its dock don't turn **Problem** on. Each new error must be seen twice, 30 seconds apart, except a bag alert from a robot that stopped off its dock; existing errors stay visible while others change.
Code 207's lid meaning is physically confirmed. Matic app 1.182.1 maps
220 to mopping water unavailable; broader firmware coverage remains unqualified. Recorded activity keeps their numeric codes after clearing.

**Robot alert** names the alert when its code has a known meaning (bag full,
bag missing, lid open; the lid as soon as the robot reports it, the bag as soon as the robot stops for it) and shows Unknown alert otherwise. Its `unknown_codes_seen`
attribute keeps when each unmapped code first and most recently started, so a
code can be named later by matching it to what the Matic app showed at that time.
A full or missing bag also raises a Repair with the fix, which clears when the
robot stops reporting it.

## Room statistics and the recorder

Enable each room's **Last cleaned** and **Last clean duration** for completed app-started cleans.
Check `native_statistics_blocked_reason` for withheld app results and `statistics_source` for displayed evidence.
See [cleaning results](native-cleaning-results.md) for floor limits. Robot-wide duration is recorded by default.
For missing **Schedules** calendar entries or on/off details, see [schedule diagnostics](native-schedule-diagnostics.md).

Room lists, SSID, schedules, detailed run results, and plan history remain
available to templates through `state_attr()` but are excluded from Recorder
attributes. See [privacy](privacy.md) for stored data and event data.

## Schedules

**Schedules** shows the robot's cleaning schedules and [scheduled plans](schedules.md).
It leaves out refills and switched-off schedules. This read-only calendar uses each
schedule's time zone or the robot's. Runs fill one hour because the robot gives no end time.
Descriptions list the mode, rooms and order. Details stay out of Recorder.
Matic Map shows the next run on **Home**.

## Matic Cues

Voice and gesture sensors, a following-person binary sensor, and the Cues event
entity expose robot-reported lifecycle changes. The integration receives no
transcripts, media, or pointing coordinates. Enabling the Cues voice assistant
switch also activates [Matic's voice processing](privacy.md#matic-cues).

## Entity ID history

The one-time 0.2 migration renamed older numbered IDs where possible. 0.5
removed four duplicate entities once, on its first start; see the
[release notes](release-notes-0.5.0.md#before-you-update) for replacements.
0.6 removes 14 more, enabled or not, each time it starts; see
[Removed in 0.6](release-notes-0.6.0-beta1.md#removed-in-06).
User-assigned names and IDs are preserved.
## Assistant tools

See [Assistant and MCP tools](assistant-tools.md) for administrator access,
status and cleaning actions, and the separate firmware research tools.
