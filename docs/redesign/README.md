# Matic redesign

[Audit](audit.md) · [Structure](structure.md) · [Cleaning](cleaning.md) ·
[Map](map.md) · [Activity](activity.md) · [Home Assistant](home-assistant.md) ·
[Visual system](visual-system.md) · [Settings](settings.md) · [Build plan](build-plan.md)

A greenfield proposal for the whole Matic experience: Matic Map, the device
page, actions, Repairs and setup. It is a design for the owner to approve, not
shipped behavior, and it assigns no release. Source baseline: `release/0.6` at
`abd42dee` (0.6 beta 1). Tracking: PRO-138.

## Why

Matic Map grew one workflow per feature. 0.5 refined that shell; 0.6 added
cleaning history, trails, photos, Wi-Fi, saved maps and queue changes on top
of it. Each part is careful, but the whole asks a household to learn the
product's structure before they can use it. Cleaning one room takes three
taps through a card that hides the map. There's no way to clean everything or
repeat the last clean. What happened in the home is split across four
unlinked screens. The [audit](audit.md) has the evidence.

## Principles

1. **The home is the interface.** Rooms on the map are the objects people act
   on. Tapping one gives what you can do with it. Lists are the equal
   alternative, never a second-class one.
2. **One place for now.** The robot's state, the one action that matters and
   Stop always sit in the same place, at every size, in every view.
3. **Three spaces, not ten workflows.** Home (now and next), Plans (what
   repeats) and Activity (what happened). Everything else is a detail of one
   of these or a robot setting.
4. **Defaults first, rules on request.** A clean starts with sensible settings
   in one or two taps. Room schedules and holds are rules you add to a plan;
   Smart Stop and the daily clean limit are set per room. Each reads as one
   line.
5. **Say less, show more.** Status is a sentence of at most eight words. A row
   has a title and at most one short detail. Disabled reasons are one
   sentence. Pictures, progress and order carry the rest.
6. **Context decides the controls.** The map shows trail, follow and the
   current room while cleaning; room colors and numbers while choosing; dates
   and Compare in history. People rarely need to switch modes themselves.
7. **Honest by construction.** Keep the 0.5 and 0.6 truth model: show what is
   known and how old it is, never present a tap as robot confirmation, and
   never guess a result.

## Owner decisions this keeps

From the 0.5 overhaul, PRO-138's map design (October 31, 2026) and
[copy style](../copy-style.md):

- Launch shows a tightly framed photographic 3D overview with a direct 2D
  option. Choosing and editing rooms happen in 2D. Here, tapping a room on
  the 3D overview opens its card; choosing rooms switches to 2D, as before.
- Every map action has a list or form equivalent.
- Start never asks for a second confirmation. Stop never asks either; it
  stays in one fixed place and works without a usable map.
- Room schedule progress is shared across plans by default.
- Saved maps, history and comparison never show a live robot position.
- The startup bundle stays within 96 KiB gzip. There is no slack today (about
  180 bytes), so this design moves views out of the startup graph before it
  adds anything. See the [build plan](build-plan.md#bytes).

## Decisions this changes

These are proposals for the owner to accept or reject one by one:

- Home's three task cards ("Clean rooms", "Clean custom area", "Your plans")
  and the "Maps" shelf are replaced by the map plus a Clean bar, Plans and
  Activity.
- Cleaning history, Photos, Map history and Map diagnostics merge into
  Activity and robot settings.
- Map history's storage tools (Keep, Pause, Export, Import, Recently deleted)
  move to robot settings; Compare moves to any saved map.
- Robot-wide settings (Double-pass mopping, Wi-Fi survey, photo privacy)
  leave the cleaning screens.
- Owner decisions of 2026-12-01: the feature names are Smart Order and Smart
  Stop, and every other name follows [copy style](../copy-style.md#vocabulary).
  Smart Stop is set per room and per custom area in a plan (PRO-229).

## Reading the evidence

Each design element is tagged by what it needs: **panel** (frontend only, data
exists), **backend** (a new field or read from data the integration already
has) or **robot** (needs new robot evidence first). The
[build plan](build-plan.md) lists every tag. Screenshots of the current
interface come from the synthetic interface stage ([testing](../testing.md));
photos, saved maps, comparison, Wi-Fi and queue screens were audited from
source only.
