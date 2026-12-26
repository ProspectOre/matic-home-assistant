# Where each setting lives

[Redesign](README.md) · [Cleaning](cleaning.md) · [Copy style](../copy-style.md)

Each setting has one stored value, read by every surface (owner, 2026-12-01). Where the
table names more than one place, each shows and changes that same value.

| Setting | Set in | Used by |
| --- | --- | --- |
| Cleaning mode, vacuum coverage | Robot default; a plan's room; a one-time clean's sheet | The robot default seeds every new plan room, one-time clean, Clean everything and room card Clean, and every action that omits them |
| Double-pass mopping | Robot settings | Every mop run on the selected robot |
| Mopping water flow | Robot settings | Every mop run on the selected robot |
| Pet-waste avoidance | Robot settings | Every run on the selected robot |
| Smart Stop | Each room in a plan or one-time clean, or a custom area switch | Each run keeps the rule in effect when it starts |
| Daily clean limit | Plans → Daily clean limits, a plan’s room settings or Choose rooms | Every plan and one-time clean started from Home Assistant |
| Cleaning routine | Plans > Rooms > Cleaning routine | Shared across plans or This plan only |
| Count app-started cleans | Robot settings, and the integration's options | Shared cleaning routines |
| Names of the robot, its floors and rooms | Robot settings, and the Matic app; the robot keeps them | Everything that shows or matches them |
| Schedules of rooms and refills | Plans > Schedules, and the Matic app; the robot keeps them | The robot, which starts them by itself |
| Schedules of plans | Plans > Schedules, or the plan; Home Assistant keeps them | Home Assistant, which starts the plan and has to be running |
| Photo privacy | Robot settings, Photos, and the integration's options | Every photo Home Assistant asks for |
| Cleaning order, Skip occupied rooms | The plan | That plan's runs |

Actions that omit cleaning mode or coverage default to vacuum and mop today.
Moving them to the robot default changes what existing automations do, so it
ships with a release note.
