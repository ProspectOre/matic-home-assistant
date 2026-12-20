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
Sender `0xcd6098` uses `night_mode_command`. Encoder `0xe82e20` calls `0xf058b8` for one setting and `0xe631c4` for times. Only simulated writes have been tested.

[Plan overrides](plan-actions.md#tiptoe-for-one-room) borrow the global schedule for the configured start and completion timeouts, plus five minutes for setup, rounded to the next local minute. The window accounts for daylight-saving changes. It is prepared once per dispatch, so an extended interruption beyond the budget can outlast it.
A private journal tracks late delivery for two minutes after an ambiguous write. There is no atomic ownership across clients. Identical edits or later writes may be indistinguishable.

## Saved cleaning coverage

In a read-only sample, all 20 `coverage_session_thumbnails` records matched
`coverage_session_history` by the same 22-byte key. Field `2/1` contains a
WebP image with the floor and coverage already combined. Vacuum-only and
mop-only results matched teal and mauve areas respectively. Earlier mixed
runs also showed indigo where both modes cleaned. The viewer uses the original
image. It does not infer coverage from a route or align old floors to a live map.

The Android library references `map_combined_coverage`, `CoverageMapTile`
and `process_coverage_map_tile_message`. The app's `coverage.gdshader` reads
sweep and mop from the low and high nibbles of a texture. Two active-clean samples yielded 91 and 119 distinct pages. The 32 × 32 cells
are column-major at 15 mm. Both mission envelopes and the signed cell origin
must agree with the page key. Tracked reads acknowledge each tile sequence
before the next one arrives. A private session key brackets each read because
tiles lack a run identifier. Only increases over each tile’s first read are
displayed; an unseen tile starts its own baseline, not proof of earlier passes.

## Live graphics delivery

Matic Android 1.188.3 (123) consumes one graphics message channel. Its
client dispatches coverage tiles, robot pose and trajectory independently.
The scene handler forwards coverage tiles to its native renderer, and the
active coverage session controls whether that layer is shown. This
establishes the client data path, not the native transport route, resumption
rules, or exact baseline semantics when a run changes.

Our existing authenticated tracked collection stream supports incremental
delivery on the same subscription. The loopback test checks a replacement
page and a newly emitted tile without reopening that stream. This is not
physical evidence of firmware replay or of parity after a dropped link.

The coverage tile identifies the SLAM mission, not the cleaning run. Two
cleans can share the same mission and map. A continuous coverage producer
must verify the opaque active cleaning identity and the current frame
before publishing a batch, and discard staged tiles if either changes.
An unavailable identity is not proof that the previous clean is still
active. Neither the browser's request cadence nor a pose can establish
that boundary.

## Cleaning history (`coverage_session_history`)

Twenty history events from the app matched the decoder on every field below.
[history_semantics.py](../custom_components/matic_robot/client/history_semantics.py)
holds the decoder.

| Meaning | Path | Values |
| --- | --- | --- |
| Mission | Root `1`, nested `2` (`fixed32`) | |
| Floor (partition) | Log `2`, repeated `1`, initial event `2`, start goals `1`, repeated goal `2` (or `1`), goal metadata `7`, envelope `1/1/2`, then `1` and `2` (`fixed64` high and low) | The path `2/1/10/2/1/1` holds related data, not the floor |
| Result per mode | Root `5`, `11`, repeated `1`, map value `2`, repeated `2`, mode-map value `2`, status `5` | Mode key `1`: `0` vacuum, `1` mop. Status: `0` not started, `1` incomplete, `2` completed |
| Why it stopped | Root `5`, `10`: `5/1` or `5/2` finished, `8/1` cancelled by the user | No stop reason reads as cancelled by the robot |
| Who started it | Log `2/1/2/3`: user variant `2/1/1` is the app; `2` to `6` are Atrium, Button, Matter, Voice and Gesture | A schedule's label is UTF-8 at `3/2` |

- A completed vacuum with an unattempted or partial mop is incomplete overall.
- When the per-mode result is present, the older status fields (`5/5` and
  `5/6/1/2/5`) do not change the app's answer and are ignored.
- Cancelling keeps the work already completed.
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
| `10`, empty message | Suggested | unknown |

- Field `11` is unrelated. Top-level field `3` is an older enabled flag, used
  only when none of the three markers is present. Missing, conflicting or
  malformed values stay unknown.
- Field `7` holds the rooms: repeated field `1` is the ordered list and
  repeated field `2` the unordered one. Each room is at `7/3/3` within its
  block. The decoder reads both lists, keeps each room once in first-seen
  order, and leaves the order unknown when the lists are missing or mixed.
  An ID anywhere else in a schedule is not a room.
- Weekdays run Monday to Sunday.
- The app acknowledges every schedule record on the stream before the robot
  sends the next. A reader that closes its side without acknowledging sees
  only the first schedule, which was the cause of
  [#384](https://github.com/ProspectOre/matic-home-assistant/issues/384).
- Parsing is bounded: 64 KiB per schedule, 1,024 fields per goal list, 16,384
  fields across all rooms and 256 distinct rooms.

## Cleaning settings (coverage goals)

- Vacuum coverage applies to vacuum goals only: Quick sends `2`, Optimal `1`
  and Heavy duty `0`. Mop goals always send Standard (`1`), as the app does.
- The double-pass mopping switch is on with field `2`'s empty message and off
  with field `1`'s.
- App 1.181 renamed the VACUUM mode to SWEEP; values written by either side
  read the same.

After sending settings for rooms that differ, the integration reads the
robot's goals back within 8 seconds and accepts only these differences:

- Mop behavior `3` may be missing from a mop-enabled room when the other three
  mop behaviors are each present once at the requested setting.
- A Heavy duty vacuum group may come back as setting `3` instead of `0`.
- With double-pass mopping on, a complete Standard mop group may come back as
  setting `3`. Double-pass must read as on both before and after the goals are
  read.

Anything else fails: a partly rewritten group, an extra or repeated goal, mop
setting `4`, or any room, floor, mode or behavior that doesn't match. A
readback that passes shows what the robot holds; it never counts as a
completed clean. With debug logging on for
`custom_components.matic_robot.client.api`, a timeout logs the stage it
reached and up to 32 missing or unexpected goals as
`(room_ordinal, setting, floor, mode, behavior, count)`, without room names
or IDs.

## Commands

The robot does not acknowledge user commands, so the integration confirms
each one from the state it reads back. A new command needs the exact bytes the
app sends, in a synthetic fixture, and a successful try on a robot
([Contributing](../CONTRIBUTING.md#changes-and-pull-requests)).
