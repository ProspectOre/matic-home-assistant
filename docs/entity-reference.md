# Entity reference

[Entities and controls](entities.md) · [Automations](automation.md)

Home Assistant shows each name after the device name. Entity IDs come from a
fixed key, not the name, so renaming an entity never changes its ID. The IDs
below assume a robot named "Matic"; substitute the device name shown on your
device page. A robot that reports no name is called "Matic (Unofficial)"
followed by the last four characters of its host name. Entities marked "off"
are disabled by default; enable them from the device's entity list.

| Name | Entity ID | Default |
| --- | --- | --- |
| (the robot) | `vacuum.matic` | on |
| Run {plan}, one per saved [plan](entities.md#plan-and-area-buttons) | `button.matic_run_…` | on |
| Clean {area}, one per saved custom area | `button.matic_clean_…` | on |
| Default cleaning mode · Default vacuum coverage | `select.matic_cleaning_mode` · `select.matic_coverage` | on |
| Child lock · Pet-waste avoidance | `switch.matic_child_lock` · `switch.matic_pet_waste_avoidance` | on |
| Cues voice assistant · Double-pass mopping | `switch.matic_voice_assistant` · `switch.matic_deep_mop` | on |
| Tiptoe · Tiptoe start · Tiptoe end | `switch.matic_tiptoe` · `time.matic_tiptoe_start` · `time.matic_tiptoe_end` | on |
| Wi-Fi survey · Clear Wi-Fi survey | `switch.matic_wifi_survey` · `button.matic_clear_wifi_survey` | on |
| Mopping water flow (0.5× to 1.5×) | `number.matic_water_flow` | on |
| Map · 3D photo map | `camera.matic_map` · `camera.matic_photorealistic_map` | on · off |
| Take photo · Latest photo | `button.matic_take_photo` · `image.matic_latest_photo` | on |
| One button per saved [photo trip](photo-routes.md) | `button.matic_photo_route_…` | on |
| Schedules | `calendar.matic_native_schedules` | on |
| Cues · Cleaning run · Floor hazard | `event.matic_cues` · `event.matic_cleaning_run` · `event.matic_floor_hazard` | on |
| Firmware · Restart | `update.matic_firmware` · `button.matic_restart` | on |
| Holiday music, once the robot offers it | `select.matic_holiday_music` | on |
| Battery | `sensor.matic_battery` | on |
| Current room | `sensor.matic_current_area` | on |
| Rooms cleaned by plans | `sensor.matic_cleaning_history` | on |
| Floor hazards: cords, cloth and pet waste [on the map](automation-events.md#floor-hazards) | `sensor.matic_floor_hazards` | on |
| Active cleaning plan | `sensor.matic_active_cleaning_plan` | on |
| Current room active cleaning time | `sensor.matic_current_room_active_time` | on |
| Current room expected duration | `sensor.matic_current_room_expected_duration` | on |
| Current room estimated progress | `sensor.matic_current_room_estimated_progress` | on |
| Last clean duration | `sensor.matic_last_run_duration` | on |
| Cleaning phase · Run progress · Time remaining | `sensor.matic_cleaning_phase` · `sensor.matic_run_progress` · `sensor.matic_time_remaining` | on |
| Firmware check status | `sensor.matic_firmware_compatibility` | on |
| Cues voice status · Cues gesture status | `sensor.matic_cues_voice_status` · `sensor.matic_cues_gesture_status` | on |
| Wi-Fi status · Wi-Fi signal | `sensor.matic_wifi_state` · `sensor.matic_wifi_signal` | off |
| *Room* Wi-Fi signal, one per room | `sensor.matic_<room>_wifi_signal` | off |
| Coverage time | `sensor.matic_coverage_time` | off |
| Recorded cleans | `sensor.matic_local_cleaning_sessions` | off |
| Cleaning · Charging · Low charge · Problem | `binary_sensor.matic_cleaning` · `_charging` · `_low_charge` · `_problem` | on |
| Robot alert · Bag full · Bag missing | `sensor.matic_robot_alert` · `binary_sensor.matic_bag_full` · `_bag_missing` | on |
| Following a person | `binary_sensor.matic_following_person` | on |
| Maintenance suggested | `binary_sensor.matic_maintenance_suggested` | on |
| Bag pass ends | `sensor.matic_bag_pass_expires` | on |
| Matter pairing mode | `binary_sensor.matic_matter_pairing_mode` | off |
| Support tunnel permission · Diagnostic upload | `binary_sensor.matic_ssh_tunnel_permission` · `_diagnostic_upload` | off |

Wi-Fi survey is off until you turn it on. While it is on and the robot is
off the dock, the robot runs a Wi-Fi scan, waits 5 seconds after it ends and
scans again, the same scan and pace as the Matic app while its Wi-Fi screen is
open. Each signal reading is stored
against the robot's map position and shown in Matic Map: open **Map options** and turn on
**Wi-Fi signal**. New readings require fresh positions and no more than one
foot (30 cm) of movement during a scan, which takes about seven seconds. The map
estimates the signal near each reading; blank space has not been measured. Each room's Wi-Fi signal sensor is the mean of the readings in
that room, with its weakest reading and the number of readings as attributes;
it is unknown until the room has a reading. Clear Wi-Fi survey deletes the
readings, for example after you move your router.

Matic 0.6 removed 14 entities that repeated another one; see
[Removed in 0.6](release-notes-0.6.0-beta1.md#removed-in-06) for what to use
instead. The status sensors (Cleaning phase, Firmware check status, Wi-Fi status,
both Cues statuses) offer their states as a pick list in the
automation editor. Duration sensors store seconds: room timing and coverage time
suggest minutes, Last clean duration suggests hours, and you can choose another
unit. Existing unit choices stay, and fields ending in `_seconds` stay seconds.

The three current-room sensors refresh together every five seconds, without
extra robot requests. They cover the room a plan or a one-time room clean from
Matic Map is cleaning, while the robot reports it as the current room; active
time excludes pauses. Expected duration is the median of up to seven successful
samples, with at least three required. Samples can come from different plans
but must match the room, cleaning mode and vacuum coverage; each combination
keeps its own estimate across restarts and setting changes. Double-pass mopping
and water flow don't split estimates. Without that history, expected duration
and percentage stay unknown. Matic Map and Smart Stop use the same estimate,
which can be up to five seconds behind. Even **Estimated 100%** does not prove
completion, so use confirmed room results for completion automations. A custom
area, or a run Home Assistant can't match to the current room, has no estimate.

Cleaning phase, Run progress and Time remaining come from the robot and cover
any clean, including one started in the Matic app or by a robot schedule. They
are unknown when no clean is under way. Cleaning phase names the part of the
room being cleaned: interior, edges or toekicks. Time remaining is the robot's
own estimate for the whole clean, read every 30 seconds; Run progress is the
time spent so far as a share of that time plus the time remaining. Adding rooms
to a running clean raises the estimate, so Run progress can step back.
