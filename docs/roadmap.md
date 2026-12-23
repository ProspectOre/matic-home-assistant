# Roadmap

[Releases](https://github.com/ProspectOre/matic-home-assistant/releases) ·
[0.6 beta 1 draft notes](release-notes-0.6.0-beta1.md) · [Compatibility](firmware-compatibility.md)

What is planned, with what each item waits on. Nothing here is a promise or a
date. 0.6 is built and tested on `release/0.6`; `main` holds the 0.5 stable
line. The `PRO-` numbers are the maintainer's tracker, which is not public: to
discuss an item, open a
[feature request](https://github.com/ProspectOre/matic-home-assistant/issues/new?template=feature_request.yml).

## Before 0.6 beta 1

Beta 1 waits for these. The [draft notes](release-notes-0.6.0-beta1.md) list
what is already in it.

| Item | Waits on |
| --- | --- |
| A Matic Map card for dashboards, and translations (PRO-89) | Being built |
| Target stain and renaming the robot (PRO-108) | The Matic app's exact commands, then a try on a real robot |
| Follow-me and point-to-go from Home Assistant (PRO-123) | The same |
| Editing the robot's rooms, zones, schedules and floors (PRO-111) | The same, with a way to undo each edit |
| Sink refill schedules in the calendar (PRO-110) | One such schedule recorded from the app |
| Deleting photos from the robot (PRO-122) | The app's exact command, then a try on a real robot |

## Before 0.6 is stable

| Check | Why |
| --- | --- |
| [Upgrade drill](upgrade-drill.md) on the final commit, and a backup restored on a real host (PRO-75) | 0.6 changes the saved-map store, and 0.5 can't read the new one |
| [Installed check](installed-check.md) on the candidate (PRO-74) | Shows what a real host installed and loaded |
| Live updates when messages are lost, or from a robot that never serves the state subscription (PRO-130, PRO-131) | Tested on the simulated robot only. Reconnects have been seen on a real robot |
| Matic Map on real phones and tablets, with a screen reader and at high zoom (PRO-144) | Browser tests emulate devices |
| A home with several floors or several robots (PRO-138) | The [capacity lab](performance-map-lab.md) uses synthetic homes |
| The full test suite on Home Assistant 2026.11 and later | The live tests run on the newest stable release for every pull request. The full suite runs on 2026.10.4 until its test package supports a newer one |

## Later

| Item | Waits on |
| --- | --- |
| More named robot alerts, beyond a full or missing bag (PRO-82) | Each code needs a recording or the Matic app's own text |
| Before and after photos for each room of a plan (PRO-119) | Whether the robot can take a photo during a clean |
| Pairing through a Bluetooth proxy (PRO-44) | Proxy software that passes the pairing code along |
| The protocol client published as its own library | A decision to publish; the integration already uses only its public names |
