import { expect } from "@playwright/test";
import { spaceTab } from "../browser/map_studio_v4_space_nav.mjs";
import { selectMapView } from "../browser/map_studio_v4_gallery.mjs";
import { cleaningPanel, openMaticMap, test, callWS, entity, tapMap } from "./live_robot.mjs";

const SIZES = [[320, 568], [375, 667], [390, 844], [844, 390], [768, 1024], [1024, 768], [1280, 720], [1512, 860]];
const audit = () => {
  const out = [], W = innerWidth, H = innerHeight;
  const all = [];
  const visit = (root) => { for (const e of root.querySelectorAll("*")) { all.push(e); if (e.shadowRoot) visit(e.shadowRoot); } };
  visit(document);
  const inPanel = (e) => { for (let n = e; n; n = n.parentNode ?? n.host) if (n.localName?.startsWith("matic-map-studio") || n.localName?.startsWith("matic-map-canvas") || n.localName === "matic-map-panel") return true; return false; };
  const host = all.find((e) => e.localName?.includes("matic") && e.getBoundingClientRect().width > 200);
  const mine = host ? (() => { const a = []; const v = (r) => { for (const e of r.querySelectorAll("*")) { a.push(e); if (e.shadowRoot) v(e.shadowRoot); } }; v(host.shadowRoot ?? host); return a; })() : [];
  if (!mine.length) out.push("NO PANEL " + all.filter((e) => e.localName?.includes("matic")).map((e) => e.localName).slice(0, 5));
  const name = (e) => `${e.localName}.${(e.getAttribute("class") ?? "").split(" ").join(".")} "${(e.getAttribute("aria-label") ?? e.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40)}"`;
  const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && e.checkVisibility({ opacityProperty: true, visibilityProperty: true }); };
  const hiddenBy = (e) => { // clipped away by a scrolling ancestor
    const r = e.getBoundingClientRect();
    for (let n = e.parentNode ?? null; n; n = n.assignedSlot ?? n.parentNode ?? n.host) { if (!n.getBoundingClientRect) continue;
      const c = getComputedStyle(n); if (/auto|scroll|hidden|clip/.test(c.overflowY + c.overflowX)) { const p = n.getBoundingClientRect(); if (r.bottom <= p.top + 1 || r.top >= p.bottom - 1 || r.right <= p.left + 1 || r.left >= p.right - 1) return true; } }
    return false; };
  if (document.scrollingElement.scrollWidth > W + 1) out.push(`PAGE scrolls sideways ${document.scrollingElement.scrollWidth}>${W}`);
  const controls = [];
  for (const e of mine) {
    if (!shown(e) || hiddenBy(e)) continue;
    const c = getComputedStyle(e), r = e.getBoundingClientRect();
    if (/auto|scroll/.test(c.overflowX) && e.scrollWidth > e.clientWidth + 1) out.push(`SCROLLX ${name(e)} ${e.scrollWidth}>${e.clientWidth}`);
    const ownText = [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim());
    if (ownText && !/^(style|title|option)$/.test(e.localName)) {
      if (/hidden|clip/.test(c.overflowX) && e.scrollWidth > e.clientWidth + 1 && r.width > 4) out.push(`CUT ${name(e)} ${e.scrollWidth}>${e.clientWidth}`);
      if (parseFloat(c.fontSize) < 11) out.push(`TINY ${name(e)} ${c.fontSize}`);
      if (r.left < -1 || r.right > W + 1) out.push(`OFFSIDE ${name(e)} ${Math.round(r.left)}..${Math.round(r.right)}`);
    }
    if (/^(button|a|input|select|textarea|summary)$/.test(e.localName) || e.getAttribute("role") === "button") {
      if (e.disabled) {}
      if (r.left < -1 || r.right > W + 1) out.push(`OFF ${name(e)} ${Math.round(r.left)}..${Math.round(r.right)}`);
      if (!/^(radio|checkbox|range|file)$/.test(e.type ?? "") && (r.width < 24 || r.height < 24)) out.push(`SMALL ${name(e)} ${Math.round(r.width)}x${Math.round(r.height)}`);
      if (!(e.getAttribute("aria-label") || e.textContent.trim() || e.labels?.length || e.getAttribute("aria-labelledby") || e.title)) out.push(`UNNAMED ${name(e)}`);
      controls.push(e);
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (x > 0 && y > 0 && x < W && y < H) {
        let t = document.elementFromPoint(x, y); while (t?.shadowRoot) { const n = t.shadowRoot.elementFromPoint(x, y); if (!n || n === t) break; t = n; }
        let ok = false; for (let n = t; n; n = n.parentNode ?? n.host) if (n === e) ok = true;
        if (!ok && t && !(e.labels && [...e.labels].some((l) => l.contains(t)))) { let q = false; for (let n = e; n; n = n.parentNode ?? n.host) if (n === t || (n.localName === "label" && n.contains(t))) q = true; if (!q) out.push(`COVERED ${name(e)} by ${name(t)}`); }
      }
    }
  }
  for (let i = 0; i < controls.length; i++) for (let j = i + 1; j < controls.length; j++) {
    const a = controls[i], b = controls[j]; if (a.contains(b) || b.contains(a)) continue;
    const p = a.getBoundingClientRect(), q = b.getBoundingClientRect();
    const w = Math.min(p.right, q.right) - Math.max(p.left, q.left), h = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
    if (w > 4 && h > 4) out.push(`OVERLAP ${name(a)} + ${name(b)} ${Math.round(w)}x${Math.round(h)}`);
  }
  return [...new Set(out)].filter((line) => !/skip-link|sheet-scrim|^OVERLAP/.test(line));
};

test("audit every screen", async ({ page }) => {
  test.setTimeout(1_500_000);
  await openMaticMap(page);
  const panel = cleaningPanel(page);
  await callWS(page, { type: "call_service", domain: "matic_robot", service: "save_plan",
    service_data: { name: "A plan with a rather long name for upstairs", rooms: [{ room: "Kitchen" }, { room: "Study" }] }, target: { entity_id: (await entity(page, "^vacuum\\.")).id } });
  const home = async () => { await page.goto("/matic-map"); await openMaticMap(page); };
  const screens = {
    home: async () => {},
    "home > choose rooms": async () => { await panel.getByRole("button", { name: "Choose rooms", exact: true }).click(); await panel.getByRole("checkbox").first().check({ timeout: 5000 }).catch(() => {}); },
    "home > clean an area": async () => { await panel.getByRole("button", { name: "Clean an area", exact: true }).click(); },
    "map options": async () => { await page.getByRole("button", { name: "Map options", exact: true }).click(); },
    "2D map, room card": async () => { await selectMapView(page, "2D photo"); await tapMap(page, 3.4, 1.1); },
    plans: async () => { await spaceTab(page, "Plans").click(); },
    "plan editor": async () => { await spaceTab(page, "Plans").click(); await panel.getByRole("button", { name: /^A plan with/u }).first().click(); },
    "new plan": async () => { await spaceTab(page, "Plans").click(); await panel.getByRole("button", { name: "Create a plan", exact: true }).click(); },
    photos: async () => { await spaceTab(page, "Photos").click(); },
    activity: async () => { await spaceTab(page, "Activity").click(); },
    settings: async () => { await page.getByRole("button", { name: /^Settings Simulated/u }).click(); },
  };
  try {
    for (const [width, height] of SIZES.filter(([w]) => !process.env.WIDTHS || process.env.WIDTHS.split(',').includes(String(w)))) {
      await page.setViewportSize({ width, height });
      for (const [name, open] of Object.entries(screens).filter(([n]) => !process.env.ONLY || n.includes(process.env.ONLY))) {
        await home();
        try { await open(); } catch (error) { console.log(`[audit] ${width}x${height} ${name}: CANNOT OPEN ${error.message.split("\n").slice(0, 3).join(" ")}`); continue; }
        await page.waitForTimeout(700);
        for (const line of await page.evaluate(audit)) console.log(`[audit] ${width}x${height} ${name}: ${line}`);
        if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${width}-${name.replace(/\W+/g, "_")}.png` });
      }
    }
  } finally {
    await callWS(page, { type: "call_service", domain: "matic_robot", service: "delete_plan",
      service_data: { plan: "A plan with a rather long name for upstairs" }, target: { entity_id: (await entity(page, "^vacuum\\.")).id } });
  }
});
