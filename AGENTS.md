# AGENTS

## Review

Follow the [review and manual-merge checklist](docs/maintenance-reviews.md). Preserve historical review gaps and keep runtime, physical, release and human approval boundaries separate.

## Workspace and writing

- Inherit `/Users/alec/Dev/AGENTS.md` when present; this file adds repository facts only.
- Before substantive work, at material milestones and at handoff, follow the canonical [Linear work-tracking workflow](https://github.com/ProspectOre/wiki/blob/main/workflows/linear-work-tracking.md). When local ancestor or wiki files are absent, read the linked canonical sources through existing authorized session connectors as that workflow requires; report unavailable routes separately.
- Write commits, PR text, reviews, comments and docs as plain, specific, human-quality prose: no AI slop such as filler, hype, restated summaries or decorative emoji. Never add AI/tool attribution or co-author trailers. Commit as the account owner; name branches by purpose.

## OEM app and protocol research

Learn from the installed Matic OEM app on the Samsung tablet or an equivalent
authorized device before declaring a capability or protocol field unavailable.
Decompilation and reverse engineering are authorized research techniques. Follow
the [OEM research workflow](https://github.com/ProspectOre/wiki/blob/main/workflows/oem-protocol-research.md)
(`/Users/alec/Dev/wiki/workflows/oem-protocol-research.md` locally): verify installed
app and artifact identity, trace wire fields through the OEM decoder and UI, and
distinguish parser omissions from absent protocol evidence. Device changes and
physical acceptance remain separate from read-only research and synthetic tests.

## Build, test, release

- Test: `pip install -e '.[test]' && pytest`. Map Studio: `npm ci && npm run build:map-studio-v4 && npm run test:browser`. CI gates: `.github/workflows/test.yml` and `.github/workflows/browser.yml`.
- Releasing and RC cleanup: [Contributing](CONTRIBUTING.md#releasing).
