# Matic guides

[Project overview](../README.md) · [What Home Assistant adds](features.md) ·
[Releases](https://github.com/ProspectOre/matic-home-assistant/releases)

## Get more from your robot

| I want to… | Start here |
| --- | --- |
| Rotate fairly through rooms and save per-room settings | [Plans and Smart Order](cleaning.md#saved-plans) |
| Mix rooms and custom areas, and know when the robot docks | [How a plan runs](cleaning.md#how-a-plan-runs) |
| Mop or deep-clean a room every few cleans | [Cleaning routine](room-schedules.md) |
| Clean when I leave or another device triggers it | [Automations and blueprints](automation.md) |
| Finish the current room before docking | [Smart Stop](cleaning.md#stopping-a-plan) |
| Skip a room, clean one next or clean one again mid-clean | [Changing a running clean](queue-changes.md) |
| Draw reusable areas | [Custom areas](cleaning.md#custom-areas) |
| Explore the map, its layers and all four tabs | [Matic Map](map.md) |
| Put the live map and controls on a dashboard | [Dashboard card](dashboard-card.md) |
| Merge, split or delete a room | [Edit rooms](rooms.md) |
| Map a new floor or room, or divide a floor into rooms again | [Map a floor](map-a-floor.md) |
| Add or remove a no-go, pass-through, carpet or hard-floor zone | [Zones](zones.md) |
| Hear about cords, cloth and pet waste on the floor, and pick them up first | [Floor hazards](floor-hazards.md) |
| Build your own dashboard or use room statistics | [Entities](entities.md) |
| Understand what actually finished | [Cleaning results](native-cleaning-results.md) |
| Send the robot to a spot to take photos, with rooms you leave out | [Photo trips](photo-tours.md) |
| Photograph each room of a plan before and after its clean | [Before and after photos](before-after-photos.md) |
| Save a photo trip and run it from a button or automation | [Saved photo trips](photo-routes.md) |
| Keep photo trips from filling the robot's storage | [Clear trip photos off the robot](clear-trip-photos.md) |
| Clean at set times without an automation | [Schedules](schedules.md) |
| Ask Assist about the robot or have it start a clean | [Assistant tools](assistant-tools.md) |

## Setup and help

- [Install or update](../README.md#install) and [pair the robot](hermes-pairing.md).
- [What you need](../README.md#what-you-need), and
  [compatibility](firmware-compatibility.md): the robot firmware checked so far
  and known limits.
- [Troubleshooting](troubleshooting.md): start here when something goes wrong.
  It leads to [interrupted cleaning](activity-diagnostics.md), a
  [Home Assistant restart during a clean](restart-recovery.md),
  [firmware alerts](firmware-intelligence.md) and
  [robot schedules that look wrong](native-schedule-diagnostics.md).
- [Privacy](privacy.md): what is stored, who can see it and how to remove it.

[Report a bug](https://github.com/ProspectOre/matic-home-assistant/issues/new?template=bug_report.yml) ·
[Request a feature](https://github.com/ProspectOre/matic-home-assistant/issues/new?template=feature_request.yml) ·
[Community discussion](https://community.home-assistant.io/t/matic-unofficial-local-robot-vacuum-control-map-room-plans-and-intelligent-rotation/1017684)

## Reference for automations

- [Actions](actions.md), with [plan actions](plan-actions.md) and
  [robot command actions](robot-command-actions.md).
- [Entities](entities.md) and the [entity reference](entity-reference.md).
- [Robot care](robot-care.md): brush roll, holiday music, updates and restart.
- [Automation events](automation-events.md).
- [Why the robot is returning](returning-from.md).

## For contributors

Start with [Contributing](../CONTRIBUTING.md) and [Security](../SECURITY.md).

| Topic | Read |
| --- | --- |
| How the code is organized | [Architecture](architecture.md) |
| Sharing the robot with the Matic app | [Working alongside the Matic app](coexistence.md) and [changes on the robot](robot-changes.md) |
| Words shown to users | [Copy style](copy-style.md) |
| The robot's local protocol | [Robot protocol map](firmware-endpoint-map.md), [protocol notes](protocol-notes.md), [coverage](coverage-protocol.md), and the [pairing import contract](pairing-import-contract.md) |
| Tests and what each one proves | [Testing](testing.md), the [plan run contract](e2e-contract.md), the [simulated robot](e2e-harness.md), the [installed check](installed-check.md), the [upgrade drill](upgrade-drill.md), the [map capacity lab](performance-map-lab.md) and the [map frame cost](performance-frame-cost.md) |
| Reviews and releases | [Contributing](../CONTRIBUTING.md#changes-and-pull-requests), the [roadmap](roadmap.md), the [0.6 notes](release-notes-0.6.0.md), the [0.6 beta 1 notes](release-notes-0.6.0-beta1.md), the [0.6 beta 2 notes](release-notes-0.6.0-beta2.md), the [0.6 beta 3 notes](release-notes-0.6.0-beta3.md), the [0.6 beta 4 notes](release-notes-0.6.0-beta4.md), the [0.6 beta 5 notes](release-notes-0.6.0-beta5.md) and the [0.6 beta 6 notes](release-notes-0.6.0-beta6.md) |
| The approved redesign, being built for 0.6 | [Redesign](redesign/README.md): [audit](redesign/audit.md), [structure](redesign/structure.md), [cleaning](redesign/cleaning.md), [map](redesign/map.md), [activity](redesign/activity.md), [Home Assistant's screens](redesign/home-assistant.md), [visual system](redesign/visual-system.md), [settings](redesign/settings.md) and [build plan](redesign/build-plan.md) |

## Older records

Release notes are on the
[releases page](https://github.com/ProspectOre/matic-home-assistant/releases);
the 0.5 upgrade steps are also [kept here](release-notes-0.5.0.md). The longer
notes for each release up to 0.5.1, with the 0.5 test records, performance
reports, interface specification and release candidate notes, were removed
from this folder and remain in the
[v0.5.3 tree](https://github.com/ProspectOre/matic-home-assistant/tree/v0.5.3/docs).
The 0.6 map design proposals are in
[an earlier commit](https://github.com/ProspectOre/matic-home-assistant/tree/c71361576978b4bf71dc818673cc9348987b4db5/docs).
