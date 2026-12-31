// Keyboard scripts for Map Studio v4 (gallery). Each step prints PASS/FAIL with the
// observed active element. usage: node tests/browser/ux-audit-tools/keyboard.mjs
import { launch, openScenario, inject, settle, sleep, GALLERY_TAG } from "./common.mjs";

const { browser, context } = await launch();
const page = await context.newPage();
const results = [];
const log = (id, ok, detail) => { results.push({ id, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${id}  ${detail}`); };

const active = () => page.evaluate(() => {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  if (!el || el === document.body) return { tag: "body", name: "", cls: "", inShell: false, rect: null };
  const label = (el.getAttribute("aria-label") || el.textContent || el.value || "").trim().replace(/\s+/g, " ").slice(0, 44);
  const r = el.getBoundingClientRect();
  return {
    tag: el.localName, cls: [...el.classList].slice(0, 3).join("."), name: label, id: el.id,
    tabindex: el.getAttribute("tabindex"), inShell: true, inModal: Boolean(el.closest("dialog:modal")), role: el.getAttribute("role"),
    rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
    inViewport: r.top >= -1 && r.bottom <= innerHeight + 1 && r.left >= -1 && r.right <= innerWidth + 1,
  };
});
const fmt = (a) => `${a.tag}${a.cls ? "." + a.cls : ""} "${a.name}"`;
const snap = () => page.evaluate((tag) => {
  const s = document.querySelector(tag).getWorkspaceSnapshot();
  return { workflow: s.workflow, dialog: s.dialog, precisionOpen: s.precisionOpen, fullMap: s.fullMap };
}, GALLERY_TAG);
const tabTo = async (pred, max = 60, shift = false) => {
  for (let i = 0; i < max; i += 1) {
    await page.keyboard.press(shift ? "Shift+Tab" : "Tab");
    const a = await active();
    if (pred(a)) return { ok: true, steps: i + 1, a };
  }
  return { ok: false, steps: max, a: await active() };
};
const settleAll = async () => { await settle(page); await sleep(150); };

// ---------- K1: Tab order on `ready` (phone + desktop) ----------
for (const [w, h] of [[390, 844], [1440, 900]]) {
  await openScenario(page, "ready", { width: w, height: h });
  await inject(page);
  const order = [];
  for (let i = 0; i < 16; i += 1) {
    await page.keyboard.press("Tab");
    const a = await active();
    order.push(`${i + 1}:${a.tag}.${a.cls.split(".")[0] || ""}"${a.name.slice(0, 22)}"${a.inViewport === false ? "(offscreen)" : ""}`);
  }
  console.log(`\nK1 tab order ready ${w}x${h}:\n  ` + order.join("\n  "));
}

// ---------- K2: Rooms launcher -> heading focus -> Escape -> launcher ----------
for (const [w, h] of [[390, 844], [1440, 900]]) {
  console.log(`\n--- K2 rooms open/close @${w}x${h}`);
  await openScenario(page, "ready", { width: w, height: h });
  await inject(page);
  const t = await tabTo((a) => /Choose rooms/.test(a.name));
  log(`K2a Tab reaches "Choose rooms" launcher @${w}`, t.ok, `after ${t.steps} Tab presses -> ${fmt(t.a)}`);
  await page.keyboard.press("Enter");
  await settleAll();
  let a = await active();
  log(`K2b Enter opens Rooms; focus moves to workflow heading @${w}`, a.tag === "h2" && /Choose rooms/.test(a.name), `focus = ${fmt(a)} state=${JSON.stringify(await snap())}`);
  await page.keyboard.press("Escape");
  await settleAll();
  a = await active();
  const s = await snap();
  log(`K2c Escape closes Rooms (workflow none) @${w}`, s.workflow === "none", JSON.stringify(s));
  log(`K2d Focus returns to the "Choose rooms" launcher @${w}`, /Choose rooms/.test(a.name), `focus = ${fmt(a)}`);
}

// ---------- K3: plan preview heading focus + Escape ----------
for (const [w, h] of [[390, 844], [1440, 900]]) {
  console.log(`\n--- K3 plan editor @${w}x${h}`);
  await openScenario(page, "ready", { width: w, height: h });
  await inject(page);
  // The picker opens from the Plans tab, which keeps the focus.
  const tab = await tabTo((x) => x.role === "tab" ? x.name === "Home" : x.name === "Plans");
  if (tab.a.role === "tab") await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await settleAll();
  let a = await active();
  log(`K3a Plans tab -> picker, focus stays on the tab @${w}`, (await snap()).workflow === "plans" && /^Plans/.test(a.name), `focus = ${fmt(a)}`);
  const t = await tabTo((x) => x.cls.includes("saved-row__open"));
  console.log("   saved plan:", fmt(t.a));
  await page.keyboard.press("Enter");
  await settleAll();
  a = await active();
  const s = await snap();
  log(`K3b Plan list -> plan preview heading focus @${w}`, t.ok && s.workflow === "plan" && a.tag === "h2", `workflow=${s.workflow} focus = ${fmt(a)}`);
  await page.keyboard.press("Escape");
  await settleAll();
  a = await active();
  const s2 = await snap();
  log(`K3c Escape from plan preview returns to plans list @${w}`, s2.workflow === "plans", JSON.stringify(s2));
  log(`K3d Focus restored to the plan row that opened the preview @${w}`, a.cls.includes("saved-row__open") && a.name === t.a.name, `focus = ${fmt(a)}`);
}

// ---------- K4: Escape ordering dialog -> precision -> Full map -> workflow ----------
for (const [w, h] of [[390, 844], [1440, 900]]) {
  console.log(`\n--- K4 Escape ordering @${w}x${h} dialog=discardDraft`);
  // Wide panels show the brush settings inline. Only the phone has a
  // separate precision layer to dismiss before exiting the full map.
  const narrow = w === 390;
  await openScenario(page, "draw", { width: w, height: h, patch: { workflow: "draw", precisionOpen: narrow, fullMap: true, dialog: "discardDraft" } });
  await inject(page);
  // put focus inside the shell via the dialog's own initial focus (what a user would have)
  await settleAll();
  let a = await active();
  const initial = await snap();
  log(`K4 starts with the draft dialog over the expected layers @${w}`, initial.dialog === "discardDraft"
    && initial.precisionOpen === narrow && initial.fullMap, `${fmt(a)} ${JSON.stringify(initial)}`);
  const seq = [];
  for (let i = 0; i < (narrow ? 5 : 4); i += 1) {
    await page.keyboard.press("Escape");
    await settleAll();
    const s = await snap();
    a = await active();
    seq.push({ s, a: fmt(a), inShell: a.inShell });
    console.log(`   Esc#${i + 1} -> ${JSON.stringify(s)} focus=${fmt(a)}`);
  }
  const order = seq.map((x) => x.s);
  const dialogGone = order[0].dialog === null && order[0].precisionOpen === narrow && order[0].fullMap;
  log(`K4 discardDraft @${w}: Escape closes only the dialog`, dialogGone, JSON.stringify(order[0]));
  if (narrow) log(`K4 discardDraft @${w}: Escape closes only precision`,
    order[1].precisionOpen === false && order[1].fullMap && order[1].dialog === null, JSON.stringify(order[1]));
  const [exit, ask, keep] = order.slice(-3);
  log(`K4 discardDraft @${w}: Escape leaves Full map`, exit.fullMap === false && exit.dialog === null && exit.workflow === "draw", JSON.stringify(exit));
  log(`K4 discardDraft @${w}: Escape asks before discarding and another keeps the draft`,
    ask.workflow === "draw" && ask.dialog === "discardDraft" && keep.dialog === null && keep.workflow === "draw", JSON.stringify([ask, keep]));
  log(`K4 discardDraft @${w}: focus stays inside the shell after every Esc (so the next Esc works)`, seq.every((x) => x.inShell), seq.map((x) => x.a).join(" | "));
}

// ---------- K5: dialog focus trap + inert background ----------
for (const [w, h] of [[390, 844]]) {
  await openScenario(page, "plan-dirty", { width: w, height: h, patch: { dialog: "discardDraft" } });
  await inject(page);
  await settleAll();
  // A native modal lets Tab visit browser chrome but keeps the page behind it inert.
  const cycle = async key => {
    const seen = [await active()];
    for (let i = 0; i < 4; i += 1) {
      await page.keyboard.press(key);
      seen.push(await active());
    }
    return seen;
  };
  const staysInModal = seen => seen.every(a => a.inModal || a.tag === "body")
    && new Set(seen.filter(a => a.inModal).map(a => a.name)).size === 3;
  const forward = await cycle("Tab");
  log("K5a Tab reaches all three dialog actions", staysInModal(forward), forward.map(fmt).join(" -> "));
  await page.locator("[data-map-menu]").focus();
  const focused = await active();
  log("K5b The modal blocks focus on the map", focused.inModal, fmt(focused));
  const backward = await cycle("Shift+Tab");
  log("K5c Shift+Tab stays out of the background", staysInModal(backward), backward.map(fmt).join(" -> "));
}

// ---------- K6: draw toolbar roving focus ----------
await openScenario(page, "draw", { width: 390, height: 844 });
await inject(page);
{
  const t = await tabTo((x) => x.tag === "button" && /Zone|Paint|Erase|Move map/.test(x.name), 30);
  log("K6a Tab reaches the draw toolbar (one stop)", t.ok, `${t.steps} Tabs -> ${fmt(t.a)}`);
  await page.keyboard.press("ArrowRight");
  const a1 = await active();
  await page.keyboard.press("ArrowRight");
  const a2 = await active();
  log("K6b ArrowRight moves between tools", a1.name !== t.a.name && a2.name !== a1.name, `${fmt(t.a)} -> ${fmt(a1)} -> ${fmt(a2)}`);
  await page.keyboard.press("Tab");
  const a3 = await active();
  log("K6c Tab leaves the toolbar (roving, single tab stop)", !/Zone|Paint|Erase|Move map|Undo|Redo|Brush/.test(a3.name), fmt(a3));
}

// ---------- K7: Map options menu + help popover Escape/focus return ----------
for (const [w, h] of [[1440, 900], [390, 844]]) {
  await openScenario(page, "ready", { width: w, height: h });
  await inject(page);
  const menu = page.locator("[data-map-menu]");
  const toggle = await tabTo(x => x.name === "Map options");
  await page.keyboard.press("Enter");
  await settleAll();
  const expanded = () => menu.getAttribute("aria-expanded");
  const onMenu = async () => (await active()).name === "Map options";
  log(`K7a Map options opens with focus on its heading @${w}`, toggle.ok && await onMenu() && await expanded() === "true", fmt(await active()));
  await page.keyboard.press("Escape");
  await settleAll();
  log(`K7b Escape closes Map options and restores focus @${w}`, await onMenu() && await expanded() === "false", fmt(await active()));
  await page.keyboard.press("Enter");
  await settleAll();
  const help = await tabTo(x => x.name === "Map controls");
  await page.keyboard.press("Enter");
  await settleAll();
  const dialog = page.getByRole("dialog", { name: "How to move the map" });
  log(`K7c Help opens and takes focus @${w}`, help.ok && await dialog.isVisible() && await dialog.evaluate(el => el.matches(":focus-within")), fmt(await active()));
  await page.keyboard.press("Escape");
  await settleAll();
  log(`K7d Escape closes help and returns to Map options @${w}`, await dialog.isHidden() && await onMenu(), fmt(await active()));
}

// ---------- K8: Full map enter/exit via keyboard ----------
for (const [w, h] of [[390, 844], [1440, 900]]) {
  await openScenario(page, "ready", { width: w, height: h });
  await inject(page);
  const t = await tabTo((x) => /Full map/.test(x.name));
  await page.keyboard.press("Enter");
  await settleAll();
  let a = await active();
  log(`K8a Full map entered with its exit button focused @${w}`, a.name === "Exit full map" && a.tag === "button" && (await snap()).fullMap === true, `${fmt(a)} ${JSON.stringify(await snap())}`);
  await page.keyboard.press("Escape");
  await settleAll();
  a = await active();
  const s = await snap();
  log(`K8b Escape leaves Full map and returns focus to the toggle @${w}`, s.fullMap === false && a.name === "Full map" && a.tag === "button", `${fmt(a)} ${JSON.stringify(s)}`);
}

// ---------- K9: skip links ----------
await openScenario(page, "ready", { width: 390, height: 844 });
await inject(page);
{
  await page.keyboard.press("Tab");
  let a = await active();
  const vis = await page.evaluate(() => {
    const a = window.__uxAudit;
    const el = a.all().find((e) => e.classList?.contains("skip-link") && e.getRootNode().activeElement === e);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y), clip: cs.clipPath };
  });
  log("K9a First Tab stop is a visible Skip link", /Skip to the map$/.test(a.name) && vis && vis.clip === "none", `${fmt(a)} ${JSON.stringify(vis)}`);
  await page.keyboard.press("Enter");
  await settleAll();
  a = await active();
  log("K9b Skip to the map focuses the canvas (map-root)", /Interactive map/.test(a.name) || a.cls.includes("map-root"), fmt(a));
}

await browser.close();
const fails = results.filter((r) => !r.ok);
console.log(`\nSUMMARY: ${results.length - fails.length} PASS / ${fails.length} FAIL`);
for (const f of fails) console.log("  FAIL:", f.id);
if (fails.length) process.exitCode = 1;
