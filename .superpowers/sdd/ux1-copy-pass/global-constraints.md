# Global constraints: UX1 Copy pass

Plan: /Users/alec/.claude/plans/ux1-copy-pass.md. The two sections below are copied verbatim from the plan; the session rules after them apply to every implementer and reviewer dispatch.

## Global Constraints

- Copy only. A string that needs a placeholder the code does not yet supply gets the placeholder at its raise site and nothing else. No layout, selector, `selectPrimaryAction`, intent, unique_id, entity_id, service name/field, blueprint input key, blueprint file name or `tokens.ts` change.
- No new key without a spec entry; the only new keys are Task 8's exception keys (programme scope "vacuum.py exceptions → translation keys" and keys already raised but missing). No dead `common` keys (scanner `tests/frontend_sources.py`).
- One path: no allowlists, no ratchets. The Advanced exemption is structural: a service whose `strings.json` name starts `"Advanced: "`.
- `translations/en.json` stays byte-identical to `strings.json`; every TS fallback equals its stored value.
- Startup graph ≤ 92160 B (`STARTUP_BUDGET_BYTES`); baseline 91248 B, headroom 912 B. Never raise the budget; shorten copy within the guide instead, or stop and escalate.
- Every Markdown doc ≤ 150 lines. Synthetic fixtures only. Commits imperative, no trailers, no attribution, no Co-Authored-By.
- Docs that quote a changed string are fixed in the same commit (procedure D). Historical records are never edited: `docs/release-notes-*`, `docs/verification-*`, `docs/ux-audit-0.5*`, `docs/ux-spec-0.5*`, `docs/review-0.5-product.md`, `docs/acceptance-0.4.md`, `docs/0.4.4.1-upgrade.md`, `docs/performance-0.5*`, `docs/maintenance-reviews.md`.
- Not UX1 (UX6): LLM API split, write tools, `llm_*` exception keys, non-admin empty tool set, LLM result-payload prose (`llm.py:554-558,668-680,784-791,870,883-890`), firmware-tool `str(err)` passthrough (`llm.py:353,395`), service `advanced:`/`multiple:`/object fields/icons, entity class/category/default/removal, config/options structural steps and new keys (`robot_not_found`, `recover_identity`, `submit` labels, `{name}`/`{help_url}`/`{device_url}` placeholders), blueprint data templates. Spec NEW keys belong to UX2–UX6.
- Spec text is applied to an existing key only when its placeholders are already supplied and it is true of today's UI; otherwise the row says "written to style".

**Shared procedures** (each task names the ones it runs):
- **P (parity):** `cp custom_components/matic_robot/strings.json custom_components/matic_robot/translations/en.json`; for each changed `common` key, `grep -n '"<key>"' frontend/map-studio-v4/*.ts` and set the fallback literal to the new value; `.venv/bin/pytest tests/test_frontend_translations.py -q` → PASS.
- **B (build + size):** `npm run build:map-studio-v4` → exit 0; `node -e 'import("./scripts/startup_graph.mjs").then(m=>{const a=m.startupGraph();console.log(Object.values(a).reduce((x,y)=>x+y,0), m.STARTUP_BUDGET_BYTES)})'` → first number ≤ 92160, recorded in the commit body; `.venv/bin/pytest tests/test_frontend.py -q` → PASS (lazy chunks ≤ 30 KiB gzip). Stage `custom_components/matic_robot/map_studio_v4/`.
- **W (browser):** `grep -rn -F -e '<before 1>' -e '<before 2>' … tests/browser` for every Before in the task; change each asserted name/text to the After; `npx playwright test` → PASS. Where two controls now share a name, assert with `{ exact: true }` inside the owning region.
- **D (docs):** `grep -rln -F -e '<before 1>' … docs/*.md README.md`, drop historical files listed above, replace with the After, `wc -l` each edited doc ≤ 150.

## Session rules

- Commits are imperative-mood subjects with no trailers and no attribution of any kind (no Co-Authored-By, no tool or AI credit), in the commit message and in any PR text.
- Browser tests use public contracts only: roles, accessible names, visible text and exported selectors; never private fields, shadow-DOM internals added for tests, or implementation names.
- Implementer version control is limited to `add`, `commit`, `status`, `diff`, `log` and `show`. No `stash`, `branch`, `checkout -b`, `rebase`, `reset`, `merge`, `cherry-pick` or `push`.
- The worktree is `/Users/alec/Dev/lab/matic-home-assistant/.claude/worktrees/ux1-copy-pass`. `cd` into it once at the start and use paths relative to it; never read from, write to or run commands in any other checkout (the main checkout and the `ux0-foundations` worktree included).
- UX0 Fix 3 owns the deletion of the 45 legacy unreferenced `common` keys and the `_LEGACY_UNREFERENCED` ratchet. UX1 neither deletes them nor edits that ratchet; its base still has them, and `_common()` scans only keys that code references.
