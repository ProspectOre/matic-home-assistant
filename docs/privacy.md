# Privacy

Home Assistant talks directly to the robot over an encrypted local connection.
This integration runs without telemetry, analytics or a maintainer cloud service.

**Sharing a dashboard can reveal your home.** Check the robot’s **Map**
camera and **Latest photo** image before giving others access. Protect
backups, screenshots and notifications too.

## Map access

Every Home Assistant user can open [Matic Map](map.md). The live 3D view
can show belongings, room names and the robot’s location. The [dashboard
card](dashboard-card.md) follows the same rules.

| What to restrict | Where to change it |
| --- | --- |
| Live map | Disable the **Map** camera on the device to keep the panel’s map for administrators. This also removes that camera from dashboards. A user without camera access can’t see the map. |
| Separate photographic map camera | Leave it disabled (the default) or restrict camera permissions. |
| Latest and saved photos | Restrict or disable **Latest photo** (`image.matic_latest_photo`). Other users need access to this image to open saved photos. |
| Cleaning controls | Home Assistant entity permissions apply. Hiding a map leaves status, plan names and available controls visible. |

Administrators have access to map history, plans, queue details, schedules,
the gallery, Wi-Fi data and floor layers. Map and photo responses tell browsers
not to cache them. Reloading keeps the stored maps.

### Photo links and sharing

- **Anyone with a signed photo link can open that photo for 24 hours**
  without signing in. Trip links are returned only when the person requesting
  them can access **Latest photo**. Automations running without a user can
  also receive links. Notification previews default to pixelated images.
- [Photo trips](photo-tours.md#set-up-privacy-and-safety) start off. Excluded
  rooms block trips, saved spots and snapshots from Home Assistant. A camera
  in another room can still see through an open door. The Matic app has its
  own controls.
- An administrator can delete an individual photo from Home Assistant and
  the robot. [Automatic cleanup](clear-trip-photos.md) deletes older trip
  photos only from the robot and starts off. Backups may retain copies.

## Stored data

| Where | What’s kept |
| --- | --- |
| Home Assistant config entry | Pairing credential, network address, robot certificate identity and Bluetooth address. The one-time code is never stored. |
| Private integration storage | Plans and schedules, room preferences, progress, results, durations, areas and the current plan’s restart data. |
| Floor hazards | Kind, position and first sighting for up to 100 items on each of 8 maps. Only administrators see positions. Events and entities give kind, room and count. |
| Wi-Fi survey | Mean signal per 30 cm cell, up to 4,096 cells on each of 8 floors. The survey stores no network names. |
| Maps | Up to 4,096 pages per layer and 64 MiB of raw data for the current map. [Saved maps](map.md#saved-maps) share a 12-map, 48 MiB limit. |
| Photos | Robot originals and a copy in `matic_robot/photos` outside `www`, up to 30 days and 500 MB. Private storage holds album, time, position and related clean. |
| Firmware | Up to 52 summaries and 8 older reports. Sizes, hashes and field shapes, plus research text and public links. No raw values. |
| In memory | The last 512 command and state observations with times and outcomes. Assistant tools also keep 64 recent events with short fields until restart. |

Home Assistant Recorder keeps enabled entity states and events according to
your settings. It excludes the live room lists, Wi-Fi network name, schedules,
detailed results and plan history. Opt-in room statistics record names and
durations. The **Cleaning run** entity can record room and area names.
Automations or event recording can retain **Cleaning finished** results.

Custom-area coordinates stay out of entity state, action data, events and
diagnostics. Automations refer to the saved area by name.

## Recover an interrupted edit

Return to the same browser, account, robot, floor and editor. For a new plan
use **Plans > Create a plan**. For a new area reopen **Clean an area** or
**Plans > Custom areas > New area**, whichever you used. Open existing areas
in **Plans > Custom areas**.

**Restore draft** opens the last edit for review without saving or starting
a clean. A shape has no undo history. Saving or choosing **Discard draft**
removes the copy. Clearing site data removes all local drafts.

Drafts can include names, rooms, settings, sensor IDs and outlines.
**Browser storage is unencrypted.** Avoid shared browser profiles for private
edits. Recovery lasts up to 24 hours. Editors remove expired copies on the
next storage check. Private windows, map changes, competing tabs, very
large edits or lack of storage can prevent recovery.

## Assistant tools

[Assist and MCP tools](assistant-tools.md) require an administrator.
Robot, room, plan and area names, recent activity and cleaning history can
go to the connected agent or client, including cloud providers. Map geometry
and area coordinates stay local. [Ask AI](photo-tours.md#ask-a-question-about-a-photo)
can send a full photo and question to the provider you select.

## Matic Cues

The integration receives status and command categories. It receives no
audio, video, transcripts, person identity or pointing coordinates. It has
no recording or clip controls. Matic says detection runs on the robot and
audio after the chime goes to Gemini when Cues is enabled.
[Matic’s voice data policy](https://maticrobots.com/blog/how-your-voice-data-is-handled)

## Diagnostics

From **Settings > Devices & services > Matic (Unofficial)**, open the robot
menu and choose **Download diagnostics**. The report contains versions,
state and error codes, counters, connection and map health, pairing method,
a running-code check and [recent observations](activity-diagnostics.md).

It omits pairing secrets, addresses, serials, device certificate identity,
map contents, Wi-Fi names, schedules, detailed history, command contents
and exception messages. **Review it before sharing.** Home Assistant can
add open Repairs about changed areas, removed 0.5 entities and firmware.
Versions before 2027.1 can include names, entity IDs and automation links
in those Repairs.

## Removing the integration

Deleting the robot removes its connection, pairing credential, plans,
areas, maps, saved photos, spots, trips and firmware history from Home
Assistant. Backups may retain copies. Contact Matic support to revoke
the pairing on the robot itself.
