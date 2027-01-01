# Matic for Home Assistant

**Give every room a turn, even on short trips out.** Come home while the
robot is cleaning the kitchen? With **Smart Stop**, it can finish that
room and dock. Next time you leave, **Smart Order** puts the rooms it
didn’t reach first.

[Set up this plan](docs/features.md) · [Install](#install) · [All guides](docs/README.md) · [Get help](docs/troubleshooting.md) · [Releases](https://github.com/ProspectOre/matic-home-assistant/releases)

![Matic Map showing a kitchen due for mopping, a three-room Smart Order plan and a live queue with Pause and Stop](docs/images/matic-map.png)

*Room selection, plan preview and cleaning progress in a simulated home.*

## Which connection do I need?

| What you want | Where to start |
| --- | --- |
| Set up the robot, map your home or schedule regular cleans | The [Matic app](https://support.maticrobots.com/frequently-asked-questions) |
| Use Home Assistant to clean specific rooms when everyone leaves | [Matic’s Matter integration](https://support.maticrobots.com/how-to-connect-matic-to-home-assistant) supports room selection and automations. |
| Decide which rooms go first, what’s due in each and when to stop | **Matic (Unofficial)** adds reusable plans, a live map and room results to Home Assistant. |

With this integration, one plan can [skip an occupied office](docs/cleaning.md#occupied-rooms),
[mop the kitchen every third clean](docs/room-schedules.md) and include a
[custom area under the table](docs/cleaning.md#custom-areas). Put it on a
[dashboard](docs/dashboard-card.md) or [automate it](docs/automation.md).

Keep using the [Matic app](docs/coexistence.md). Home Assistant connects
directly to the robot on your network. The integration needs no Matter server
and sends no telemetry. [Check who can see your map and photos](docs/privacy.md#map-access).

## What you need

- **Home Assistant 2026.10+**, an administrator account and a [robot from Matic Robots](docs/firmware-compatibility.md) on the same local network.
- **Bluetooth on the Home Assistant host** for pairing. Proxies can’t pair.
  See [Container setup](docs/hermes-pairing.md#home-assistant-container) or
  [pair on another device](docs/hermes-pairing.md#pair-on-another-device) (experimental).

## Install

1. Set up the robot and map your home in the Matic app.
2. In HACS, add [this repository](https://github.com/ProspectOre/matic-home-assistant)
   as a custom **Integration** repository. Choose **Matic (Unofficial)**. For
   the 0.6 beta, select the pre-release. Download it and restart Home Assistant.
3. Under **Settings > Devices & services**, add the discovered robot or
   add **Matic (Unofficial)** manually with the robot’s address and port.
4. Bring the robot near the adapter. In the Matic app, open
   **Settings > Connectivity > Add another user** and turn on **Pairing mode**.
5. Choose **Start pairing** in Home Assistant. Enter the six-digit code from
   the robot’s screen, choose **Check code** and keep the window open.
   The code lasts about 20 seconds. [Pairing help](docs/hermes-pairing.md#troubleshooting)

Without HACS, unpack the release’s `matic_robot.zip` into
`custom_components/matic_robot` in the Home Assistant configuration directory,
restart and continue at step 3.

<a id="cleaning-ux-and-automation"></a>

## Use it

Open **Matic Map** from the sidebar or choose **Visit** on the robot’s device
page. As an administrator, choose **Home > Choose rooms** and tap a room on
the map or in the list. Check **Cleaning settings** and the route.
**Save as plan** opens a draft. **Clean 1 room** starts the robot.

[Map controls](docs/map.md) · [Ready-made automations](docs/automation.md) · [Actions](docs/actions.md) · [Entities](docs/entities.md)

### Updating

**Back up Home Assistant first.** Upgrade to 0.6 from 0.5.4 or later.
[Check your automations](docs/release-notes-0.6.0.md#before-you-update), let
the robot dock, update in HACS, restart and check the live map.
To go back, restore the backup. Installing 0.5.1 or 0.5.2 over 0.6 can
[erase saved maps](docs/upgrade-drill.md#below-the-floor) even if setup fails.

<a id="limits-and-troubleshooting"></a>

## Troubleshooting

Check **Settings > System > Repairs**, then [find your symptom](docs/troubleshooting.md).
[Report a bug](https://github.com/ProspectOre/matic-home-assistant/issues/new?template=bug_report.yml) · [Community](https://community.home-assistant.io/t/matic-unofficial-local-robot-vacuum-control-map-room-plans-and-intelligent-rotation/1017684) · [Security](SECURITY.md)

## Remove

Under **Settings > Devices & services > Matic (Unofficial)**, open the
robot’s menu and choose **Delete**. This erases its pairing, plans, custom
areas, saved maps and firmware history in Home Assistant. Backups retain
copies. Ask Matic support to [revoke access on the robot](docs/privacy.md#removing-the-integration).
Remove the integration in HACS and restart.

## About

Independent project, unaffiliated with Matic Robots Inc., which owns the
Matic trademark. [License](LICENSE) · [Contributing](CONTRIBUTING.md) · [Roadmap](docs/roadmap.md)

The maintainer may receive store credit through this [optional referral link](https://referrals.maticrobots.com/maticrobots/u/dbaef97f?sub=maticrobots).
