# Matic guides

[Install or update](../README.md#install) · [Pairing](hermes-pairing.md) · [Compatibility](firmware-compatibility.md) · [Privacy](privacy.md) · [Troubleshooting](troubleshooting.md)

## Start with a clean

| I want to… | Open |
| --- | --- |
| Clean while everyone is out and give waiting rooms a turn | [Set up an away plan](features.md) |
| Pick rooms, draw a custom area or decide when to dock | [Cleaning, Smart Order and Smart Stop](cleaning.md) |
| Mop every few cleans or limit how often a room gets cleaned | [Cleaning routines and daily limits](room-schedules.md) |
| Start a plan, clean rooms or refill at a set time | [Schedules](schedules.md) |
| Skip a room, move it up or clean it again | [Change a running clean](queue-changes.md) |
| See what finished and what still needs cleaning | [Results](native-cleaning-results.md) · [Why the robot is returning](returning-from.md) |

## Map, photos and robot

- [Matic Map](map.md) shows the live robot, Wi-Fi signal, past runs and saved maps.
  [Add the map to a dashboard](dashboard-card.md).
- [Map a floor](map-a-floor.md), [edit rooms](rooms.md) or [mark zones](zones.md).
- [Check floor hazards](floor-hazards.md) and [care for the robot](robot-care.md).
- [Take photos](photo-tours.md), [save a trip](photo-routes.md),
  [compare before and after](before-after-photos.md) or [clear trip photos](clear-trip-photos.md).

## Automations

Start with a [blueprint or YAML example](automation.md).
[Assist and MCP](assistant-tools.md) can also preview and run plans.

| Reference | Use it for |
| --- | --- |
| [Actions](actions.md) · [Plan actions](plan-actions.md) · [Robot commands](robot-command-actions.md) | What to call and which fields to send |
| [Entities](entities.md) · [Entity IDs](entity-reference.md) | Controls, room statistics and dashboard data |
| [Events and triggers](automation-events.md) | Reacting to a room, a plan or a whole clean finishing |

## When something goes wrong

Check **Settings > System > Repairs**, then [find your symptom](troubleshooting.md).

- [Interrupted clean](activity-diagnostics.md) · [Restart during a clean](restart-recovery.md) · [Another controller took over](coexistence.md)
- [Unexpected schedules](native-schedule-diagnostics.md) · [Firmware alerts](firmware-intelligence.md)
- [Report a bug](https://github.com/ProspectOre/matic-home-assistant/issues/new?template=bug_report.yml) · [Request a feature](https://github.com/ProspectOre/matic-home-assistant/issues/new?template=feature_request.yml) · [Report a security issue privately](../SECURITY.md)

## Releases

[Downloads](https://github.com/ProspectOre/matic-home-assistant/releases) · [0.6 upgrade guide](release-notes-0.6.0.md#before-you-update) · [Roadmap](roadmap.md)

<details>
<summary>Earlier versions and beta changes</summary>

[0.5 upgrade](release-notes-0.5.0.md) · [0.5 archive](https://github.com/ProspectOre/matic-home-assistant/tree/v0.5.3/docs)

0.6 [beta 1](release-notes-0.6.0-beta1.md) · [beta 2](release-notes-0.6.0-beta2.md) · [beta 3](release-notes-0.6.0-beta3.md) · [beta 4](release-notes-0.6.0-beta4.md) · [beta 5](release-notes-0.6.0-beta5.md) · [beta 6](release-notes-0.6.0-beta6.md) · [beta 7](release-notes-0.6.0-beta7.md)

</details>

## For contributors

- [Contributing](../CONTRIBUTING.md) · [Architecture](architecture.md) · [Design](../DESIGN.md) · [Writing](copy-style.md)
- [Changes on the robot](robot-changes.md) · [Protocol map](firmware-endpoint-map.md) · [Decoding notes](protocol-notes.md) · [Coverage](coverage-protocol.md) · [Pairing import](pairing-import-contract.md)
- [Testing](testing.md) · [Plan behavior](e2e-contract.md) · [Simulator](e2e-harness.md) · [Installed build](installed-check.md) · [Upgrade drill](upgrade-drill.md)
- [Map capacity](performance-map-lab.md) · [Frame timing](performance-frame-cost.md) · [Original design proposal](https://github.com/ProspectOre/matic-home-assistant/tree/de50ddce748eb68e81d435ee4f1c3606f521e053/docs/redesign)
