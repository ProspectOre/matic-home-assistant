# Robot protocol map

[Protocol notes](protocol-notes.md) · [Working alongside the Matic app](coexistence.md) ·
[Advanced actions](actions.md#advanced-actions)

Which part of the robot's local protocol each Home Assistant feature uses.
Hermes is Matic's local gRPC protocol. The registry in
[endpoints.py](../custom_components/matic_robot/client/endpoints.py) defines the
44 non-credential endpoints that inspection and firmware snapshots can read.
[Protocol notes](protocol-notes.md) has the decoded fields.

## gRPC methods

| Method | Use |
| --- | --- |
| `GetBotInfo` | Robot and hardware metadata |
| `AuthToken` | Issue a credential during Bluetooth pairing |
| `Handshake` | Authenticate the local session |
| `FetchCollection` | Read properties and collection streams |
| `SendToChannel` | Send session data, settings, and commands |

## Decoded reads

| Endpoint | Home Assistant use |
| --- | --- |
| `night_mode_state` | Tiptoe schedule, local start and end times, and current activity |
| `kabuki_state` | State, battery, errors, current area, Cues lifecycle, brush roll question, holiday season, and read-only bag observations |
| `coverage_plan` | Rooms, geometry, cleaning targets, and floor identity |
| `latest_pose` | Mission-keyed robot translation and native observation time; only a verified current position appears on the map |
| `map_compressed_rgb`, `map_integrated` | Local photographic/structural map layers |
| `current_version`, `update_config`, `update_state` | Software/protocol versions, update channel and state |
| `jukebox_state` | The holiday song that plays, read while `kabuki_state` reports that season |
| `wifi_status` | Connection and signal; SSID is a live, unrecorded attribute |
| `time_zone` | Robot timezone |
| `schedule_events` | Schedule count, live unrecorded definitions, and the schedule calendar |
| `sink_summons` | Refill schedules, read when an administrator opens the schedule list |
| `coverage_session_history` | Native session and per-mode room results |
| `dock_detections`, `sink_summon_locations` | Location counts |
| `coverage_time` | Accumulated coverage seconds |
| `map_semantics`, `map_semantics_override` | Carpet and vent outlines for Matic Map; cords, cloth and pet waste for floor hazard alerts |
| `semantics_override` | Carpet and hard-floor zones: UUID, outline and floor type |
| `child_lock_enabled_state`, `petwaste_enabled_state` | Child lock and pet-waste avoidance |
| `voice_enabled_state` | Matic Cues setting |
| `deep_mop_override_setting_state`, `water_flow_override_state` | Double-pass mopping and water flow |
| `matter_pairing_state` | Matter pairing presence |
| `user_tunnel_ssh_permission`, `uploader_config_state` | Diagnostic settings |
| `active_session_key` | Active native session identity |
| `instamatic_snaps` | Robot camera photos: capture time, WebP image and pixelated preview |
| `recap_history` | Maintenance suggestions from the newest monthly recap |
| `bag_pass_status` | Bag pass end date while a pass is active |

`coverage_session_thumbnails` is decoded for run thumbnails; it adds no
entities or browser overlays.

## Other inspection endpoints

The registry includes `approximate_trajectory`, `planned_path`,
`coverage_corridor`, `coverage_marker`,
`displayed_mission`, `labeled_missions`,
`map_combined_coverage`, `map_compressed_rgb_higher`,
`zones`, `schedule_event_previews`, and `map_vents`. Inspection returns
fingerprints and value-free wire shapes; it does not decode these into entities.

## Writes

| Channel | Use |
| --- | --- |
| `user_data` | Local client session setup |
| `user_command` | Stop, pause, resume, dock, and floor/room/custom-area cleaning |
| `nogo_command` | Add a no-go zone drawn as one or more circles, or remove one by its ID |
| `no_clean_command` | The same for pass-through zones, with the same payload |
| `semantics_override` | Add a carpet or hard-floor zone drawn as one or more circles, or remove one by its UUID |
| `child_lock_enabled_command` | Child lock |
| `petwaste_enabled_command` | Pet-waste avoidance |
| `voice_enabled_command` | Matic Cues |
| `deep_mop_override_setting_command` | Double-pass mopping |
| `water_flow_override_command` | Water flow, 0.5–1.5 in 0.1 steps; the robot keeps 1.5 for more |
| `new_bot_name` | The robot's name, read back from its identity, or from `kabuki_state` when it refuses that |
| `floor_command` | One floor's name, read back from `displayed_mission`; or, sent before mapping, keep the map in use |
| `build_regions` | Divide a floor into rooms again under a new partition ID; confirmed by state `117` |
| `rename_area_command` | One room's name, or a merge, split or deletion of rooms, read back from `coverage_plan` |
| `delete_instamatic_snap` | Deleting one photo, read back from `instamatic_snaps` |
| `edit_schedule` | Add, replace or remove a cleaning schedule, or flip it on or off, by its `schedule_events` key; confirmed by reading `schedule_events` |
| `edit_sink_summon_schedule` | Add, replace or remove a refill schedule by its `sink_summons` key; confirmed by reading `sink_summons` |
| `wifi_scan_command` | One Wi-Fi scan for the opt-in signal survey; empty payload, result read from `wifi_status` |
| `update_command` | Install the waiting software update; `0a 00`, confirmed by `update_state` |
| `reboot_command` | Restart; `0a 00`, confirmed by state `116` or a robot that stops answering |
| `jukebox_command` | Play a holiday song by its number in field `1`, or stop with an empty payload; confirmed by `jukebox_state` |
| `sweeper_maintenance_command` | Answer the brush roll question: field `1` for cleaned, field `2` for how it was; confirmed by `kabuki_state` |

`build_regions`, keeping the map in use, the mapping commands on `user_command`
(confirmed by state `103` or `104`) and the last four come from the encoder in Matic app 1.189.2. None has been tried on
a robot yet. The same app reads these fields:

- `update_state` field `6` says more than that an update waits. Its field `2` is
  the waiting update with the release name in `1`; its fields `1` and `3` say
  that the robot can't check, or is checking. Field `3` of `update_state` counts
  the download: total bytes in `1`, received in `2`.
- A `kabuki_state` item (field `18`) holds the brush roll question in `16`
  (field `1` asks for it to be cleaned, `2` how it was), and a special event in
  `27`, where `1` is Christmas.

The names and photo deletion messages match the app's own encoder and worked on
a robot (v189.8). The messages that merge, split and delete rooms match the app's
encoder too (1.167.0 and 1.189.2), and have not been sent to a robot yet.

New commands follow [Contributing](../CONTRIBUTING.md#changes-and-pull-requests).

## Recording names the integration does not use

These names were seen in the protocol. The integration never reads or sends
them: its map cameras draw the map, and it offers no recordings, clips or live
video. Matic's [recording guide](https://support.maticrobots.com/how-to-take-a-recording-from-matics-point-of-view)
and [privacy policy](https://maticrobots.com/privacy-policy) cover them.

| Kind | Names |
| --- | --- |
| State and collections | `auto_record_voice_enabled_state`, `rolling_recordings_config_state`, `user_audio_recording_state`, `scratch_recordings`, `recording_thumbnails`, `recording_videos` |
| Command channels | `auto_record_voice_enabled_command`, `toggle_rolling_recordings`, `recording_command`, `user_audio_recording_command`, `recording_upload_confirmation` |
