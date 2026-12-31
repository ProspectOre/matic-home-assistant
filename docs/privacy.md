# Privacy

[Documentation](README.md) · [Security](../SECURITY.md)

Routine control, maps, and state travel directly between Home Assistant and the
robot over an encrypted LAN connection. The integration has no telemetry,
analytics, or maintainer cloud service.

## Recover an interrupted edit

Open the same editor on the same browser profile and floor. For a new plan,
choose **Plans → Create a plan**. For a new area, return through **Clean an area**
or **Plans → Custom areas → New area**, whichever you used to start it.
For a saved area, open it in **Plans → Custom areas**. Restoring a changed
shape opens the drawing tools so you can check the outline.
Choose **Restore draft** to review your work or **Discard draft** to remove
the copy. Restoring never saves a plan or starts cleaning.

Matic Map keeps the latest edits for each item in browser local storage for
up to 24 hours of recovery. Copies can include names, room choices, cleaning
settings, occupancy sensor IDs and drawn geometry. The panel checks the signed-in user, robot and
map before offering a copy. This check does not encrypt browser storage.
Avoid shared browser profiles for private edits. Saving or discarding clears
the matching copy. Expired copies are removed when an editor next checks
storage. Clearing site data removes them too.

Recovery depends on available browser storage and a verified map. Private
windows, changed maps, competing tabs and very large drafts can prevent
recovery. A draft contains the latest shape, without its undo history.

## Stored data

| Data | Where it lives |
| --- | --- |
| Local credential, endpoint, certificate identity, and the robot's Bluetooth address | Home Assistant config entry |
| Plans and their schedules, room preferences, cleaning routine progress, room duration history, results, custom-area geometry, and a running plan's restart checkpoint | Private integration storage |
| Cords, cloth and pet waste on the floor | Private integration storage: kind, position and when first seen, for up to 100 items on each of 8 maps. Entities and events name only the kind, room and count; positions go to administrators in Matic Map |
| Wi-Fi survey readings | Private integration storage; mean signal per one-foot (30 cm) map cell, up to 4,096 cells on each of 8 floors. Network names are not stored |
| Current photographic map and saved map history | Private integration storage; the current map holds up to 4,096 pages per layer and 64 MiB of raw page data, and history is capped at 12 scenes and 48 MiB |
| Robot camera photos | On the robot, and copied to `matic_robot/photos` in the Home Assistant configuration folder, outside `www`, for up to 30 days and 500 MB. Album, capture time, where the robot was and the clean a photo was taken for are in private integration storage; never in the Recorder |
| Firmware endpoint summaries and research reports | Private storage, up to 52 snapshots and 8 superseded reports; sizes, hashes, and field shapes without payload values, plus any investigator's research text and public source links |
| Activity and enabled entity states | Home Assistant Recorder, according to its configuration |
| Command names, transport outcomes, and raw state transitions with timestamps | Last 512 observations in memory; local events follow Recorder retention |
| Recent room, plan, firmware, and Cues events for the assistant tools | Last 64 in memory, limited to short scalar fields; cleared on restart |

Room lists, Wi-Fi SSID, schedules, detailed session results, and plan history are
live template attributes but are excluded from Recorder. Opt-in room statistics
record room names and durations. The cleaning-finished event includes room
results, so automations or event recording can retain them. The Cleaning run
event entity records each run event's fields, including room and area names,
but not Cleaning finished's room lists and durations.

Bluetooth passkeys are used for one pairing attempt and are never stored.
Custom-area coordinates are omitted from entity state, action data, events,
and downloaded diagnostics; automations refer to areas by name.

## Map access

Every Home Assistant user can open Matic Map. **A user who is not an
administrator sees the live map too, and its 3D photo can show the inside of
your home**: floors, furniture and belongings, with room outlines, room names
and the robot's position. They also see the robot's status, the names of
enabled plans and the controls listed in [Matic Map](map.md). The controls read
Home Assistant entity states and call Home Assistant actions, so Home
Assistant's entity permissions apply.

The live map follows the permission of the robot's `Map` camera. To keep it to
administrators, disable that camera under the device's entities; this also
removes the camera from dashboards. A user whose permissions leave out the
camera does not get the map either. The
[dashboard card](dashboard-card.md) shows the same map under the same rule.

The saved-map, area, plan, queue, schedule, photo gallery, Wi-Fi, floor layer and history
endpoints, and the workspace updates, require an administrator. The separate
photographic map camera, a picture for dashboards, is disabled by default; if
you enable it, Home Assistant's camera permissions govern access.

Map responses are not browser-cached. An ordinary reload preserves the local
map store; removing the integration deletes it.

`image.matic_latest_photo` shows pictures the robot took inside your home.
Every Home Assistant user who can see entities can open it; disable the entity
if that is not wanted. Saved photos follow that entity: a user who isn't an
administrator can open one only while they can see it. Browsers never cache
them. A photo trip returns links signed for 24
hours, unless the person who ran it can't see that entity. Each opens one
photo without signing in, so notifications can show
it; anyone holding such a link can open that photo until it expires. Home Assistant backups may include
credentials, plans, maps and saved photos—protect backups and screenshots
accordingly. Removing the robot erases its saved photos, photo spots and photo trips.

[Photo trips](photo-tours.md) need explicit opt-in and defaults to pixelated
notification previews. Configured no-photo rooms block photo trips, saved spots and manual
snapshots requested through Home Assistant. They do not control the Matic app
or remove existing photos from the robot. An administrator can delete one photo
at a time from the robot and Home Assistant in Matic Map; a Home Assistant
backup can still hold it. **Clear trip photos off the robot**, off until you turn it
on, deletes [older trip photos](clear-trip-photos.md) from the robot only.

## Assistant tools

The [assistant and MCP tools](assistant-tools.md) are offered only to
administrators. Their results include robot, plan, room, and area names,
cleaning history, and command activity, but no map geometry or area
coordinates. Results go to the conversation agent or MCP client you connect; if
that agent runs in the cloud, they leave your network.

## Matic Cues

The integration receives Cues status and intent categories, not transcripts,
audio, video, person identity, or pointing coordinates.

Enabling Cues activates Matic's separate voice processing. Matic says wake-word
and gesture detection run on the robot; audio after the chime is sent to Gemini.
Read [Matic's voice-data explanation](https://maticrobots.com/blog/how-your-voice-data-is-handled).
The integration offers no recording, clip-sharing, or clip-deletion controls.

## Diagnostics

**Download diagnostics** (Settings > Devices & services > Matic (Unofficial) >
⋮ on the robot's entry) creates a report only when requested. It contains
software/protocol versions, state and error codes, counters, endpoint/map
health, the pairing method, a check that the running code matches the
installed integration files, and the bounded
[command and state observation trail](activity-diagnostics.md).
Observations contain no command payloads or exception messages.
The report omits credentials, addresses, serials, certificate identity, names,
room/map content, Wi-Fi identities, schedules, and detailed cleaning history.

Home Assistant adds the texts of three saved Repairs while they are open: changed
custom areas, removed 0.5 entities and a firmware problem. On Home Assistant 2027.1 and
later, names, entity IDs and links to your automations are left out of them. Earlier
versions include them.

Review any report before sharing it.

## Removing the integration

Deleting the config entry stops access and removes its credential, plans,
areas, map stores, and firmware history from Home Assistant. Backups may retain
older copies. Deletion does not revoke the credential on the robot: no verified
per-user revocation action is available. Contact Matic support if revocation is
needed.
