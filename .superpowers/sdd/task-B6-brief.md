### Task B6: Deep links

**Files:**
- Create: `frontend/map-studio-v4/space-link.ts`
- Modify: `panel.ts`, reading the link on connect and on `hashchange`.
- Modify: `map-canvas.ts`, adding the public `inspectRoom(roomId: string): void`.
  It sets `#inspected` to the room entry, the same shape `inspectAt`
  (`map-inspect.ts:41`) produces.
- Test: `tests/node/space_link.test.mjs` (create)
- Test: `tests/browser/map_studio_v4_spaces.spec.mjs`

**Interfaces:**
- `type SpaceLink = { kind: "home" } | { kind: "plans"; planId: string | null } | { kind: "activity"; runId: string | null } | { kind: "room"; roomId: string }`
- `parseSpaceLink(hash: string): SpaceLink | null` accepts exactly these
  forms and returns null for everything else, including `#w=…`:
  - `#home`
  - `#plans` and `#plans/{id}`
  - `#activity` and `#activity/{id}`
  - `#room/{id}`
  Ids are URI-decoded.
- `linkIntents(link: SpaceLink): readonly WorkspaceIntent[]`:
  - home → `open-space home`
  - plans with an id → `open-space plans`, then `select-plan`
  - activity with an id → `open-space activity`, then `open-run`
  - room → `open-space home`, then the shell calls `inspectRoom`
- An unknown id falls back to the space root through the existing missing
  plan and run handling, with no error notice.
- A link is consumed once. After dispatching, `panel.ts` clears the hash
  with `history.replaceState`, as `forgetPhotoLink()` does
  (`photo-link.ts:22`), so a reload doesn't reopen it.
- A link wins over `takeResume()` (`lazy-chunk.ts:110`). When both are
  present, the resume entry is discarded.
- A link that would leave a dirty draft goes through the B3 guard.
- `photo-link.ts` (`?entry=&photo=`) stays as it is.

- [ ] **Step 1: Write the failing node test** `parseSpaceLink accepts the
  four forms and ignores the stage hash`. Include `#w=390&h=844&step=3`,
  `#plans/`, `#room/`, encoded ids and unknown words.
- [ ] **Step 2: Write the failing browser test** `deep links open the right
  place and fall back to the root` (Review Focus 3). Cover a known plan, an
  unknown plan, a known run, a removed room and the stage hash.
- [ ] **Step 3: Run them.** Expect failures.
- [ ] **Step 4: Implement it.**
- [ ] **Step 5: Run** the tests and
  `tests/browser/map_studio_v4_walkthrough_stage.spec.mjs`. Expect a pass.
- [ ] **Step 6: Commit** "Open Home, a plan, a run or a room from a link".
  Include the startup line.

