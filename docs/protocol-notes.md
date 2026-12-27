# Protocol notes

[Robot protocol map](firmware-endpoint-map.md) · [Working alongside the Matic app](coexistence.md) ·
[Cleaning results](native-cleaning-results.md)

Wire fields the integration decodes, and where each was learned. Field numbers
come from the Matic app's own decoder or from recordings of the app, never from
guesses. They were traced offline: recorded data was replayed through the
app's bindings, and no robot command was sent. Recordings, app binaries and
anything that names a home stay out of this repository.

## Sources

| Topic | Traced in | SHA-256 |
| --- | --- | --- |
| Cleaning history | Matic app 1.182.1 (build 106), robot on firmware v181.10, 2026-11-01 | Base APK `dfb7e989975a6e08eebad62796a32def52bd5e525c8afa1bc8e287ae1eb5a0a5`, native library `d3c4358caad2819810214a325902bbe205a430777273575ac204ae8f529be01e` |
| Stop reason titles | Matic app 1.183.1 (build 108) | Base APK `15f1ec48…c979fc546`, arm64 split `e7907cb2…dab2e43` |
| Schedules | Android arm64 `libmegazord.so`, 2026-11-01 | `150e992f40daf46f204f7de349a5ba154fa2c524f6533fdf330b1fa6432840e9` |
| Cleaning settings | Matic app 1.175.1 against firmware v178.8 | Not recorded |
| Coverage | Matic Android 1.188.3 (build 123), 2026-12-13 | Base APK `8d49ad1cfa3c687282b42020d757698a9a30bbf81cbf7d6bf18501eedf250647`, arm64 split `8bdb8d7bc391b5759f551e51d28b1f06b10a2fedf76019eb3283539ddc475317`, `libmegazord.so` `77675ee9e45a639ad6e3804e1c8986c623c73bdd789adae9dfbcfd758229f755` |

## Tiptoe

Android 1.188.3 (123) arm64 `libmegazord.so` SHA-256 `77675ee9e45a639ad6e3804e1c8986c623c73bdd789adae9dfbcfd758229f755`.
On v188.10, `night_mode_state` matched both OEM time pickers and enabled and active states.
Field 1 holds settings (1 enabled, 2 start, 3 end). Field 2 reports activity. Scalars use field 1 wrappers, empty for zero. Times count seconds from local midnight. A live extended report also includes an optional Boolean as settings field 4. Its meaning is unverified; decode only the three known settings and do not write field 4.
`night_mode_command` writes one setting or the times. Tiptoe for one room of a plan worked on a robot; the switch and the times ran on the simulated robot only.

[Plan overrides](plan-actions.md#tiptoe-for-one-room) borrow the global schedule for the configured start and completion timeouts, plus five minutes for setup, rounded to the next local minute. The window accounts for daylight-saving changes. It is prepared once per dispatch, so an extended interruption beyond the budget can outlast it.
A private journal tracks late delivery for two minutes after an ambiguous write. There is no atomic ownership across clients. Identical edits or later writes may be indistinguishable.

[Live and saved coverage](coverage-protocol.md) describes the tile delivery and run boundaries.

## Cleaning history (`coverage_session_history`)

Twenty history events from the app matched the decoder on every field below.
[history_semantics.py](../custom_components/matic_robot/client/history_semantics.py)
holds the decoder.

| Meaning | Path | Values |
| --- | --- | --- |
| Mission | Root `1`, nested `2` (`fixed32`) | |
| Floor (partition) | Log `2`, repeated `1`, initial event `2`, start goals `1`, repeated goal `2` (or `1`), goal metadata `7`, envelope `1/1/2`, then `1` and `2` (`fixed64` high and low) | The path `2/1/10/2/1/1` holds related data, not the floor |
| Result per mode | Root `5`, `11`, repeated `1`, map value `2`, repeated `2`, mode-map value `2`, status `5` | Mode key `1`: `0` vacuum, `1` mop. Status: `0` not started, `1` incomplete, `2` completed |
| Why it stopped | Root `5`, `10`: `5/1` or `5/2` finished, `8/1` cancelled by the user, and also what a robot records when it gives up on a spot | No stop reason reads as cancelled by the robot |
| Who started it | Log `2/1/2/3`: user variant `2/1/1` is the app; `2` to `6` are Atrium, Button, Matter, Voice and Gesture | A schedule's label is UTF-8 at `3/2` |

- A completed vacuum with an unattempted or partial mop is incomplete overall.
- When the per-mode result is present, the older status fields (`5/5` and
  `5/6/1/2/5`) do not change the app's answer and are ignored.
- Cancelling keeps the work already completed. After a queue change, a record named only the rooms of the last list sent (one clean, 2026-12-24).
- A record without a mission, a floor or a start reason is rejected.
- The app titles a finished clean whose room was never attempted or only
  partly done "Area inaccessible" (the second shown in #566 as a Finished
  clean with the room "Partially vacuumed"), a clean the robot cancelled
  "Stopped unexpectedly" and one the user cancelled "Cancelled". The
  integration reads the first as
  [a room the robot could not reach or finish](native-cleaning-results.md#rooms-the-robot-could-not-reach-or-finish).

## Identifiers

A room, floor or session ID is a message of two `fixed64` words, high in `1`
and low in `2`, under wrappers that depend on the read.
[wire.py](../custom_components/matic_robot/client/wire.py) decodes every one.
Where the path is traced (cleaning history, session keys) it requires exactly
those wrappers and one of each word; elsewhere it reads the first message
within four nested ones that holds both words.

## Robot errors (`kabuki_state`)

Packed wire error `220` (`12 02 dc 01`) is `SolventUnavailable` in the app.
An enum position alone is not proof of a code's meaning: each named error
needs a recording or the app's own text.

## Schedules (`schedule_events`)

| Wire field | Meaning | Enabled reads as |
| --- | --- | --- |
| `8`, empty message | Enabled | true |
| `9`, empty message | Disabled | false |
| `10`, empty message | Suggested | false, with `suggested` set. App 1.189.2 counts it as off, and its switch turns it on with the flip below |

- Field `11` is unrelated. Top-level field `3` is an older enabled flag, used
  only when none of the three markers is present. Missing, conflicting or
  malformed values stay unknown.
- Field `7` holds the rooms: repeated field `1` is the ordered list and
  repeated field `2` the unordered one. Each room is at `7/3/3` within its
  block. The decoder reads both lists, keeps each room once in first-seen
  order, and leaves the order unknown when the lists are missing or mixed.
  An ID anywhere else in a schedule is not a room.
- The entry's key is the mission ID (`1/2`, fixed32) and the event ID (`3/1/2`,
  a UUID). `edit_schedule` takes that key as is: field `3` removes the
  schedule, field `4` flips it on or off, and field `2` holds the key (`1`) and
  a whole event (`2`) to add or replace. Its rooms carry the same goals as a
  start command. A flip doesn't say which way, so it is sent only right after a
  read shows the other state, and never again until a read settles the first.
  The layout matches encoder samples, and each kind of edit worked on a robot.
- Weekdays run Monday to Sunday.
- The app acknowledges every schedule record on the stream before the robot
  sends the next. A reader that closes its side without acknowledging sees
  only the first schedule, which was the cause of
  [#384](https://github.com/ProspectOre/matic-home-assistant/issues/384).
- Parsing is bounded: 64 KiB per schedule, 1,024 fields per goal list, 16,384
  fields across all rooms and 256 distinct rooms.

## Refill schedules (`sink_summons`)

- The key holds the event ID (`1/1/2`, a UUID), then the mission ID (`2/2`).
- The event has the days and time at `1` as in a cleaning schedule, the wait in
  seconds at `4/1` (1800 in the app) and on or off at `6`. One made in the app
  matched this layout by hash.
- `edit_sink_summon_schedule` adds or replaces one with a key and event in field
  `1` and removes one by its key in field `2`. On or off resends the event.
- The stored UTC offset (`1/3/4/3`) was the summer one in December, so times are
  shown from the zone name (`1/3/4/2`), and an edit keeps both.

## Cleaning settings (coverage goals)

- Vacuum coverage applies to vacuum goals only: Quick sends `2`, Optimal `1`
  and Heavy duty `0`. Mop goals always send Standard (`1`), as the app does.
- The double-pass mopping switch is on with field `2`'s empty message and off
  with field `1`'s.
- App 1.181 renamed the VACUUM mode to SWEEP; values written by either side
  read the same.

After sending settings for rooms that differ, the integration reads the
robot's goals back within 30 seconds and accepts only these differences:

- Mop behavior `3` may be missing from a mop-enabled room when the other three
  mop behaviors are each present once at the requested setting.
- Heavy duty vacuum goals, in a schedule too, may come back as `3`, not `0`.
- With double-pass mopping on, a complete Standard mop group may come back as
  setting `3`. Double-pass must read as on both before and after the goals are
  read.

Anything else fails: a partly rewritten group, an extra or repeated goal, mop
setting `4`, or any room, floor, mode or behavior that doesn't match. A
readback that passes shows what the robot holds; it never counts as a
completed clean. A timeout logs a warning with the stage it reached, why the
last read could not be decoded, and up to 32 missing or unexpected goals as
`(room_ordinal, setting, floor, mode, behavior, count)`, without room names
or IDs.

## Commands

The robot does not acknowledge user commands, so the integration confirms
each one from the state it reads back. A new command needs the exact bytes the
app sends, in a synthetic fixture, and a successful try on a robot
([Contributing](../CONTRIBUTING.md#changes-and-pull-requests)).
