# Visual system

[Redesign](README.md) · [Structure](structure.md) · [Build plan](build-plan.md)

Keep the token architecture: Home Assistant theme variables first
(except the status colors below), one
`--ms-local` surface rule, forced colors and reduced motion at the token
level, logical properties for RTL. Change what the tokens express.

## Type

Four sizes with a real range, each with one weight:

| Token | Size / line | Weight | Use |
| --- | --- | --- | --- |
| `--ms-t-title` | 22 / 28 | 600 | Space and detail titles |
| `--ms-t-head` | 17 / 22 | 600 | Now bar status |
| `--ms-t-body` | 15 / 20 | 400 | Rows, buttons |
| `--ms-t-meta` | 13 / 18 | 400 | Row details, captions, group titles |

Bold is for titles, the Now bar and the first sentence of a message. Numbers use tabular figures so the
queue and timers don't jitter.

## Grouping instead of boxes

- Lists are inset groups: one rounded surface per group, hairline
  separators between rows from the row's text to its trailing value, no per-row borders.
- Cards are used for three things only: the Now bar, shortcut tiles and the
  inspect card. Each uses one elevation level from the existing scale.
- Group titles are small (`--ms-t-meta`, secondary color) above the group,
  not inside it.

## Components

One of each; delete the rest:

| Component | Replaces |
| --- | --- |
| Row (title, one detail, trailing value, switch or chevron) | `.ms-row` and about eight bespoke rows |
| Chip (neutral, selected, attention) | Five chip and badge variants |
| Switch row | Three or four switch layouts |
| Select row (opens a sheet on phones, a menu on wide screens) | Three select styles |
| Segmented control | Two segmented styles |
| Sheet / dialog | The shell dialog and the photo viewer's `<dialog>` become one modal primitive on native `<dialog>` |
| Toast | Notices that repeat the status line |
| Message (the tone's icon, what happened in bold, what to do, its button) | Error and warning boxes |

A message is a plain card whose icon carries the color. The card is never
tinted and never has a colored edge. A form's own error is one line with the
error icon. Each tone has one color and one shape everywhere:

| Tone | Light | Dark | Shape |
| --- | --- | --- | --- |
| Error | `#d04134` | `#e8594c` | Circle with an exclamation mark |
| Warning | `#cc7a00` | `#ffbf47` | Triangle |
| Success | `#17845a` | `#4fd19c` | Circle with a check mark |
| Information | the accent | the accent | Circle with an i |

Room colors and Wi-Fi bands keep their current validated palettes.

The robot trail's color runs over the whole clean (owner, 2026-12-25), blue at
its start to yellow at its end, by distance, so a charge uses up no colors. The
replay slider carries the same colors. The line is 4 px in a dark edge and
narrows when zoomed out. Arrowheads, at least 44 px apart, give the direction
without color. `trail-colours.ts` holds the values.

## Motion

Two durations: 120 ms (press, toggle) and 220 ms (sheet detents, pushes,
cards), both on one ease-out curve. Under reduced motion everything is 0 ms
and the camera cuts. Sheets follow the finger and settle on release; queue
rows animate when the robot confirms a change.

## Copy budget

| Element | Limit |
| --- | --- |
| Button | 1–3 words, outcome first ("Clean 3 rooms") |
| Now bar status | 8 words |
| Row title / detail | 4 words / 60 characters |
| Disabled reason | One sentence, ≤ 90 characters, cause and fix |
| Empty state | One sentence and one button |

Today about ten normal-state strings run 170 to 220 characters; each gets
rewritten or replaced by something visible. Vocabulary and the denylist stay
as [copy style](../copy-style.md) defines them.

## Icons

Material Design Icons through Home Assistant, as now; one icon per concept,
always paired with text in rows and buttons. Map buttons that are icon-only
get visible labels on wide screens and accessible names everywhere.

## Accessibility bar

Everything in the current bar stays: 44 px targets, one focus ring, live
regions, skip links, focus return, forced colors, 200 and 400% zoom. Add:
the Now bar has no live role of its own; the shell's one polite region
announces its title once when the state changes, never its detail or progress
ticks; the queue is a list with position ("2 of 6") in each row's
accessible name.
