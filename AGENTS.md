# AGENTS

`main` is the stable line and takes hotfixes. New features go to the open
`release/X.Y` branch, which has its own `AGENTS.md`.

## Working

- Run the tests for what you changed, once. Run the full suite once at the end.
- Do what I asked. If you notice other work worth doing, list it at the end and leave it alone.
- A maintainer's agent may merge a routine pull request once `ci`, `browser` and
  `review` pass on its head and its conversations are resolved. Ask the owner first if it touches workflows, release or
  signing code, `scripts/check_public_tree.py`, `.github/scripts/`, acceptance
  tests or `.claude/`. Never merge as an administrator, turn on automatic merge
  or force push. Details: [review and manual merge](docs/maintenance-reviews.md).
- Keep runtime, physical, release and human approval separate, and preserve
  historical review gaps.

## Workspace and writing

- Inherit `/Users/alec/Dev/AGENTS.md` when present; this file adds repository facts only.
- Before substantive work, at material milestones and at handoff, follow the canonical [Linear work-tracking workflow](https://github.com/ProspectOre/wiki/blob/main/workflows/linear-work-tracking.md). When local ancestor or wiki files are absent, read the linked canonical sources through existing authorized session connectors as that workflow requires; report unavailable routes separately.
- Write commits, PR text, reviews, comments and docs as plain, specific, human-quality prose: no AI slop such as filler, hype, restated summaries or decorative emoji. Never add AI/tool attribution or co-author trailers. Commit as the account owner; name branches by purpose.

## OEM baseline for every feature

Before design or implementation, establish the OEM baseline for every feature
and behavior change using the installed Matic app on the Samsung tablet or
another authorized device. Follow the [OEM research workflow](https://github.com/ProspectOre/wiki/blob/main/workflows/oem-protocol-research.md).
Reverse-engineer the relevant OEM behavior using permitted static analysis
and read-only observations. Trace input, decoding, state, UI, and relevant
failure and recovery behavior. Screenshots alone are not protocol evidence.
Do not bypass protections, extract credentials, or redistribute vendor code.

In the PR, record the OEM app build, evidence reference, observed behavior,
intentional differences and remaining verification. If there is no OEM
equivalent, record what was checked and why the feature is integration-only.
If evidence is unavailable, mark it unverified; never guess or claim parity.
Research and synthetic tests do not authorize device changes, robot motion,
or publication and do not replace physical acceptance.

## Build, test, release

- Test: `pip install -e '.[test]' && pytest`, then `ruff check .`, `ruff format --check .`, `mypy custom_components/matic_robot` and `python scripts/check_public_tree.py`. Map Studio: `npm ci && npm run build:map-studio-v4 && npm run test:browser`. CI gates: `.github/workflows/test.yml` and `.github/workflows/browser.yml`.
- Releasing and RC cleanup: [Contributing](CONTRIBUTING.md#releasing).
