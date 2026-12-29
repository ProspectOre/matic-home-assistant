# Roadmap

[Releases](https://github.com/ProspectOre/matic-home-assistant/releases) ·
[0.6 notes](release-notes-0.6.0.md) · [Compatibility](firmware-compatibility.md)

What is planned, with what each item waits on. Nothing here is a promise or a
date. The `PRO-` numbers are the maintainer's tracker, which is not public: to
discuss an item, open a
[feature request](https://github.com/ProspectOre/matic-home-assistant/issues/new?template=feature_request.yml).

## Still to check on a real robot

The [0.6 notes](release-notes-0.6.0.md#not-yet-tried-on-a-real-robot) name what has run on
the simulated robot only. These checks come first.

| Check | Why |
| --- | --- |
| A 0.5 backup restored on a real host after trying 0.6 (PRO-75) | 0.6 changes the saved-map store, and 0.5 can't read the new one. The [upgrade drill](upgrade-drill.md) covers it on test copies |
| Before and after photos of a plan with several rooms, on a floor that was just mopped, and with **Stop** pressed during the photos (PRO-119) | Tried on a real robot in a plan with one room; the rest has run on the simulated robot only |
| Live updates when messages are lost, or from a robot that never serves the state subscription (PRO-130, PRO-131) | Tested on the simulated robot only. Reconnects have been seen on a real robot |
| [Floor hazards](floor-hazards.md): the mark goes once the item is picked up and the floor cleaned again, and the pet waste alert with its photo (PRO-118) | Tried on a real robot: the alert for a cable left on the floor. The rest has run on the simulated robot only |
| Matic Map on real phones and tablets, with a screen reader and at high zoom (PRO-144) | Browser tests emulate devices |
| A home with several floors or several robots (PRO-138) | The [capacity lab](performance-map-lab.md) uses synthetic homes |

## Later

| Item | Waits on |
| --- | --- |
| More named robot alerts, beyond a full or missing bag (PRO-82) | Each code needs a recording or the Matic app's own text |
| Follow-me and point-to-go (PRO-123) | The exact commands. A recording of the Matic app doesn't show them, and this project doesn't guess what to send a robot |
| Changing the room order of a Matic schedule, or cleaning its rooms in different ways (PRO-111) | A recording of such a schedule from the Matic app; everything else about a schedule changes from Matic Map |
| Pairing through a Bluetooth proxy (PRO-44) | Proxy software that passes the pairing code along |
| The protocol client published as its own library | A decision to publish; the integration already uses only its public names |
