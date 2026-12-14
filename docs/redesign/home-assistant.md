# Home Assistant's own screens

[Redesign](README.md) · [Audit](audit.md) · [Build plan](build-plan.md)

The device page, actions, Repairs and setup should read as the same product
as Matic Map. Changes are split by who they reach, because Home Assistant
keeps an existing entity's enabled state and name in its registry.

## New installs only

These change defaults; existing installs keep what they have.

- **Day-one device page**: about nine entities enabled and uncategorized —
  the vacuum, Battery, Charging, Problem, Robot alert, Current room, Last
  clean (Robot cleaning runs), Run plan, and the map camera. Everything else
  is either a config entity (settings) or diagnostic, and the timing and
  progress sensors (the three "Current room …" timers, Run progress, Time
  remaining, Cleaning phase, Next room to clean, Active cleaning plan, the
  five Cues entities) are disabled by default. Matic Map shows that
  information already.
- **Run plan** and **Default cleaning plan** are enabled by default, so the
  device page can start the default plan without the options menu.

## Every install (no entity IDs or actions change)

- **Link to Matic Map**: set the device's `configuration_url` to the panel,
  so the device page has "Open Matic Map".
- **Repairs that fix themselves in one tap**: each plan, area and room Repair
  links to the matching deep link (`#plans/{id}`, `#room/{id}`). The
  firmware Repair says what changed and what still works, in the three-part
  form, and offers one action or none.
- **One vocabulary**, from [copy style](../copy-style.md#vocabulary): Smart
  Order and Smart Stop are the feature names; "Cleaning frequency" in room settings
  ("Smart cleaning" and "cadence" go); "Matic app schedules", not "Robot
  schedules"; "Cleaning history" for past runs across the entity, panel and
  docs. Action IDs, fields and wire values keep their names.
- **Device trigger names** in household words: "Room ended unconfirmed"
  becomes "Room result not confirmed"; "Room confirmed late" becomes "Room
  result confirmed after the clean". Trigger types stay the same, so
  automations keep working.
- **Setup**: the experimental credential import moves behind "Advanced
  options" in pairing. Bluetooth proxy users are told before Start, not
  after. The "pairing not confirmed" abort offers a Try again button.
- **Options menu**: settings first; history resets move to a "Reset" step at
  the end with their consequence stated; the photo cooldown takes minutes,
  not seconds.

## Actions

Keep every action; group and describe them by job:

| Job | Action | Note |
| --- | --- | --- |
| Clean rooms now | `matic_robot.clean` | The one to use for rooms; `vacuum.clean_area` stays for Home Assistant areas. |
| Run a plan | `matic_robot.run_selected_plan` | |
| Clean rooms in order with mixed settings | `matic_robot.clean_room_sequence` | Described as the advanced form of `clean`; candidate to fold into `clean` with per-room settings in a later release, with a deprecation period. |
| Change a running clean | `skip_room`, `clean_room_next`, `clean_room_again` | |
| Move the robot | `go_to_room`, `sink_summon`, `stay_put` | |
| Plans and areas | `save_plan`, … | |
| Developer | "Advanced: …" | Already prefixed. |

Removing or renaming an action is a breaking change and stays out of this
proposal; the 0.6 removals already used the release-note path.

## Smart Stop (PRO-229)

Smart Stop is configured per saved plan entry. Each room or area entry has a
`smart_stop` boolean, default `false`; room entries also have an integer
`smart_stop_threshold` from 0 to 100, default 50. There is no plan-wide
control. With Smart Stop off, Stop docks immediately and leaves the plan's
progress unchanged. With it on, a room finishes when its estimated progress is
at least its threshold. Only 0% finishes a room with unknown progress.
An enabled area always finishes. Legacy
`finish_current_room` and `finish_current_room_threshold` plan inputs remain
accepted but deprecated, and seed only entry settings that were not supplied.

## Assist and MCP

Tool names and descriptions use the same words as the panel ("Clean
everything", "Repeat last clean", "Cleaning history"). Adding a "Repeat last
clean" tool is **panel-adjacent** work in `llm.py`; the command exists.
