# Roadmap

[Releases](https://github.com/ProspectOre/matic-home-assistant/releases) ·
[0.6 beta 2 notes](release-notes-0.6.0-beta2.md) · [Compatibility](firmware-compatibility.md)

What is planned, with what each item waits on. Nothing here is a promise or a
date. 0.6 is built and tested on `release/0.6`; `main` holds the 0.5 stable
line. The `PRO-` numbers are the maintainer's tracker, which is not public: to
discuss an item, open a
[feature request](https://github.com/ProspectOre/matic-home-assistant/issues/new?template=feature_request.yml).

## 0.6 beta 1

Published on December 25, 2026, for testing. 0.5 is still the stable release. Its
[notes](release-notes-0.6.0-beta1.md) list what has run on the
[simulated robot only](release-notes-0.6.0-beta1.md#not-yet-tried-on-a-real-robot).

## 0.6 beta 2

Puts [schedules](schedules.md) for plans, rooms and refills together in **Plans**, and
lets Home Assistant start a plan at set times. The [notes](release-notes-0.6.0-beta2.md)
list what has run on the
[simulated robot only](release-notes-0.6.0-beta2.md#not-yet-tried-on-a-real-robot).

## Before 0.6 is stable

| Check | Why |
| --- | --- |
| What the beta notes list as tried on the simulated robot only | Shows that it works on a real robot |
| [Upgrade drill](upgrade-drill.md) on the final commit, and a backup restored on a real host (PRO-75) | 0.6 changes the saved-map store, and 0.5 can't read the new one |
| [Installed check](installed-check.md) on the candidate (PRO-74) | Shows what a real host installed and loaded |
| Live updates when messages are lost, or from a robot that never serves the state subscription (PRO-130, PRO-131) | Tested on the simulated robot only. Reconnects have been seen on a real robot |
| [Floor hazards](map.md#floor-hazards) after a clean that meets a cable on a real floor: the pin sits where the cable is, and goes once it is picked up and the floor cleaned again (PRO-118) | Read from real maps, but the alert and the pin have only run on the simulated robot |
| Matic Map on real phones and tablets, with a screen reader and at high zoom (PRO-144) | Browser tests emulate devices |
| A home with several floors or several robots (PRO-138) | The [capacity lab](performance-map-lab.md) uses synthetic homes |

## Later

| Item | Waits on |
| --- | --- |
| More named robot alerts, beyond a full or missing bag (PRO-82) | Each code needs a recording or the Matic app's own text |
| Before and after photos for each room of a plan (PRO-119) | Whether the robot can take a photo during a clean |
| Follow-me and point-to-go (PRO-123) | The exact commands. A recording of the Matic app doesn't show them, and this project doesn't guess what to send a robot |
| Changing the room order of a Matic schedule, or cleaning its rooms in different ways (PRO-111) | A recording of such a schedule from the Matic app; everything else about a schedule changes from Matic Map |
| Splitting or merging rooms (PRO-111) | The same. Until then, do it in the Matic app |
| Pairing through a Bluetooth proxy (PRO-44) | Proxy software that passes the pairing code along |
| The protocol client published as its own library | A decision to publish; the integration already uses only its public names |
