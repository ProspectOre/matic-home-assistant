# Where each setting lives

[Redesign](README.md) · [Cleaning](cleaning.md) · [Copy style](../copy-style.md)

Each setting has one home, read by every surface (owner, 2026-12-01).

| Setting | Set in | Used by |
| --- | --- | --- |
| Cleaning mode, vacuum coverage | Robot default; a plan's room; a one-time clean's sheet | The robot default seeds every new plan room, one-time clean, Clean everything and room card Clean, and every action that omits them |
| Smart Stop | A plan's room (on or off and a percent) or custom area (on or off) | That plan's runs; one-time cleans once they run as unsaved plans |
| Daily clean limit | The room, edited from a plan's room or the composer | Every plan and one-time clean started from Home Assistant |
| Room schedule | The room's schedule sheet (shared) or a plan (this plan only) | Every run that counts toward it |
| Cleaning order, Return to the dock, Hold occupied rooms | The plan | That plan's runs |

Actions that omit cleaning mode or coverage default to vacuum and mop today.
Moving them to the robot default changes what existing automations do, so it
ships with a release note.
