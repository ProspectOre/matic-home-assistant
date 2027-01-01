<p align="center"><img src="custom_components/matic_robot/brand/robot-mark.svg" alt="Robot vacuum icon" width="120"></p>

# Matic for Home Assistant

Make your robot part of your home: rotate fairly through rooms, save each room's
cleaning preferences, and start or stop plans as your household comes and goes.
Pair once over Bluetooth; everyday control, maps and state use your local network.

**[Install](#install) · [Guides](docs/README.md) · [Troubleshooting](docs/troubleshooting.md) · [Releases](https://github.com/ProspectOre/matic-home-assistant/releases)**

![Matic Map with four rooms, the robot's position and a plan ready to run](docs/images/matic-map.png)

Matic Map, the sidebar page the integration adds, shown here with a sample home.

## What you get

- **Give every room a turn.** Smart Order starts with the rooms and custom
  areas that have waited longest, so short trips away don't keep restarting the
  same first rooms. Cleans started in the Matic app count too.
- **Plans built around your home.** Save rooms and custom areas in one order,
  each with its own cleaning mode and Quick, Optimal or Heavy duty coverage,
  and preview the next run before it starts.
- **Choose a cleaning routine.** Mop every few cleans or change vacuum coverage.
  Share progress across plans or customize one plan.
- **Clean around your life.** Run plans when everyone leaves, during quiet
  hours or after a litter-box cycle, with ready-to-import blueprints.
- **Set Smart Stop per room.** Choose how far along a room should be for
  the robot to finish it before docking.
- **Matic Map.** A photographic 3D map and a 2D plan with the live robot,
  custom areas you draw, cleaning history, saved maps and a Wi-Fi signal layer.
- **Results you can automate.** Events when a room, plan or clean finishes, and
  last-cleaned times for dashboards. Only work the robot confirms counts.

[What Home Assistant adds](docs/features.md) has the full list. The integration
has no telemetry and no cloud service: maps and plans stay in Home Assistant
([privacy](docs/privacy.md)).

## What you need

| | Supported |
| --- | --- |
| Robot | A robot made by Matic Robots on the same local network as Home Assistant. Add each robot separately. |
| Home Assistant | Home Assistant 2026.10+ |
| Bluetooth | An adapter built into or attached to the Home Assistant host, used for pairing only. Bluetooth proxies can't pair. Home Assistant Container needs a [host setup](docs/hermes-pairing.md#home-assistant-container); a host with no adapter can try the [experimental pairing import](docs/hermes-pairing.md#pair-on-another-device). |
| Robot firmware | The robot updates itself, or from Home Assistant when you choose Install. [Compatibility](docs/firmware-compatibility.md) lists the versions tried so far and the known limits. |
| Access | A Home Assistant administrator, for the assistant tools and everything in Matic Map. Other users get a [limited Matic Map](docs/map.md). |
| Language | English, French and Spanish, following each user's Home Assistant language. Entity names follow the language set for the whole system. The guides and blueprints are in English. |

## Install

Set the robot up and map your home in the Matic app first.

1. In HACS, add [this repository](https://github.com/ProspectOre/matic-home-assistant)
   as a custom **Integration** repository.
2. Download **Matic (Unofficial)** and restart Home Assistant.
3. Open **Settings > Devices & services** and add the discovered robot. If no
   robot is found, add the integration yourself and enter the robot's address
   and port.
4. Place the robot near Home Assistant's Bluetooth adapter. In the Matic app,
   open **Settings > Connectivity > Add another user** and turn on Pairing mode.
5. Choose **Start pairing** in Home Assistant. When prompted, enter the six-digit
   code from the robot's screen and choose **Check code**. Keep the window
   open until setup finishes. If the code expires after about 20 seconds, turn
   Pairing mode off and back on, then choose **Start pairing** again.

To install without HACS, download `matic_robot.zip` from a
[release](https://github.com/ProspectOre/matic-home-assistant/releases),
unpack it into `custom_components/matic_robot` in Home Assistant's
configuration directory and restart. The
[pairing guide](docs/hermes-pairing.md) covers Home Assistant Container and
what to do when a code is rejected.

### Updating

Read the [release notes](https://github.com/ProspectOre/matic-home-assistant/releases)
first. Back up Home Assistant, let the robot dock, update through HACS and
restart. Plans, custom areas and the pairing are kept. 0.6 updates from
0.5.4 or a later 0.5 release. From anything older, update to 0.5.4 first.
Then open Matic Map and check that the live map loads. A custom area on a
changed map may ask you to confirm it.

**To go back, restore the backup you made before the update.** Installing
0.5.1 or 0.5.2 over 0.6 can erase saved [map history](docs/upgrade-drill.md#below-the-floor)
even when the integration fails to start.

<a id="cleaning-ux-and-automation"></a>

## Use it

Open **Matic Map** from the sidebar. To open a particular robot, choose
**Visit** under **Device info** on its Home Assistant device page.

For a first clean as an administrator, go to **Home > Choose rooms**. Select one
room on the map or in the list, check **Cleaning settings** and review the route above **Clean 1 room**.
That button starts the robot. **Save as plan** opens a draft you can reuse.

**Home** also offers **Clean everything**, which uses the robot’s defaults and
shared routines for rooms on its floor. **Pause** and **Stop** appear with
the robot’s status during a clean. In **Plans**, open **Schedules** to set a
time. **Photos** holds the gallery and photo controls. **Activity** shows
past cleans, photo trips and map history.

| I want to… | Read |
| --- | --- |
| Build plans, choose the order and decide how Stop behaves | [Cleaning and plans](docs/cleaning.md) |
| Mop or deep-clean a room every few cleans | [Cleaning routine](docs/room-schedules.md) |
| Schedule a plan, rooms or a refill | [Schedules](docs/schedules.md) |
| Change the order during a clean | [Changing a running clean](docs/queue-changes.md) |
| Explore the map, its layers and all four tabs | [Matic Map](docs/map.md) |
| Clean when I leave, or when another device says so | [Automations and blueprints](docs/automation.md) |
| Build a dashboard | [Dashboard card](docs/dashboard-card.md) and [entities](docs/entities.md) |
| See everything else | [All guides](docs/README.md) |

<a id="limits-and-troubleshooting"></a>

## Troubleshooting

Home Assistant raises a Repair for most things it needs from you, so check
**Settings > System > Repairs** first. [Troubleshooting](docs/troubleshooting.md)
then lists what you might see during pairing, on the map and while cleaning,
and how to send a useful bug report.

- [Report a bug](https://github.com/ProspectOre/matic-home-assistant/issues/new?template=bug_report.yml)
- [Community discussion](https://community.home-assistant.io/t/matic-unofficial-local-robot-vacuum-control-map-room-plans-and-intelligent-rotation/1017684)
- Report a security problem privately, through [Security](SECURITY.md).

## Remove

1. Open **Settings > Devices & services > Matic (Unofficial)**, choose ⋮ on
   the robot's entry, then **Delete**.
2. Remove **Matic (Unofficial)** in HACS and restart Home Assistant.

Deleting the entry removes the pairing, plans, custom areas, saved maps and
firmware history from Home Assistant. Backups made earlier still hold copies.
It does not end Home Assistant's access on the robot itself: the integration
has no way to do that, so ask Matic support if you need it
([privacy](docs/privacy.md#removing-the-integration)).

## About

An independent community project, not affiliated with Matic Robots Inc.
Matic is its trademark; this project uses original robot artwork.
For vendor-supported setup, see [Matic's Home Assistant guide](https://support.maticrobots.com/how-to-connect-matic-to-home-assistant).

[MIT license](LICENSE) · [Contributing](CONTRIBUTING.md) · [Roadmap](docs/roadmap.md)

Buying a robot? The maintainer may receive store credit through this
[optional referral link](https://referrals.maticrobots.com/maticrobots/u/dbaef97f?sub=maticrobots).
