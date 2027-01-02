# Roadmap

[Releases](https://github.com/ProspectOre/matic-home-assistant/releases) · [0.6 notes](release-notes-0.6.0.md) · [Request a feature](https://github.com/ProspectOre/matic-home-assistant/issues/new?template=feature_request.yml)

## Before 0.6 stable

The [remaining robot checks](release-notes-0.6.0.md#not-yet-tried-on-a-real-robot)
cover cleaning, scheduling, mapping, robot care and photos. Other tests remain.

- Restore a 0.5 backup on a real host after trying 0.6. The [upgrade drill](upgrade-drill.md) uses isolated copies.
- Check live map updates when the robot drops messages or never sends state updates.
- Confirm that a [floor hazard](floor-hazards.md) clears after pickup and test the pet waste photo alert.
- Check everyday tasks with a screen reader and large text. Phone and tablet tests so far used simulated rooms.
- Try a home with several floors or robots. The [capacity tests](performance-map-lab.md) use synthetic homes.

## Planned for 0.7

Add calendar limits to [cleaning routines](room-schedules.md). For example,
cap kitchen mopping at twice a week while vacuuming as often as needed.
In 0.6, extra passes depend on the number of cleans.

Offer an optional photo when the robot [can’t reach a room](native-cleaning-results.md#rooms-the-robot-could-not-reach-or-finish).
If the robot reports the skip after it leaves, let the user request a later
view from a saved spot outside the doorway. Show when the photo was taken
and respect [photo privacy](photo-tours.md#set-up-privacy-and-safety).

## Later

| Idea | What it needs |
| --- | --- |
| More named robot alerts | A recording or the app’s wording for each code |
| Follow-me and point-to-go | Confirmation of the commands the app sends |
| Reorder rooms or vary cleaning by room in a robot schedule | An example schedule from the Matic app |
| Pair through a Bluetooth proxy | A proxy that passes the pairing code along |
| A standalone protocol library | A decision to publish the client separately |

Plans can change. No release date has been set.
