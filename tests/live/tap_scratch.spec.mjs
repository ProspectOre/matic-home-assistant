// Scratch: why a tap on the map can open nothing.
import { expect } from "@playwright/test";
import { fitMap, selectMapView } from "../browser/map_studio_v4_gallery.mjs";
import { openMaticMap, tapMap, test } from "./live_robot.mjs";

const probe = (page) => page.evaluate(() => {
  const deep = (root, sel) => { for (const e of root.querySelectorAll("*")) { if (e.matches(sel)) return e; const f = e.shadowRoot && deep(e.shadowRoot, sel); if (f) return f; } return null; };
  const region = deep(document, "[aria-label='Interactive map']");
  const canvas = region?.getRootNode().host;
  const r = canvas?.rendererController;
  const box = canvas?.renderRoot.querySelector(".scene-canvas")?.getBoundingClientRect();
  const p = r?.mapToScreen({ x: 3.4, y: 1.1 });
  const s = canvas?.state;
  const inner = (x, y) => { let e = document.elementFromPoint(x, y); while (e?.shadowRoot) { const n = e.shadowRoot.elementFromPoint(x, y); if (!n || n === e) break; e = n; } return e ? `${e.localName}.${e.className}` : null; };
  const at = p && box ? { x: Math.round(box.left + p.x), y: Math.round(box.top + p.y) } : null;
  return { t: Math.round(performance.now()), at, box: box && [box.left, box.top, box.width, box.height].map(Math.round), under: at && inner(at.x, at.y),
    layers: Boolean(r?.layers), workflow: s?.workflow, selected: s?.selectedRoomId ?? s?.selection, activity: s?.activity, command: s?.command, view: s?.viewMode ?? s?.view, follow: s?.followMode,
    card: Boolean([...(deep(document, ".inspect, .map-inspect")?.querySelectorAll("*") ?? [])].length), events: window.__taps };
});

test("a tap on the map opens the spot", async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    window.__taps = [];
    for (const type of ["pointerdown", "pointerup", "pointercancel", "click"]) window.addEventListener(type, (e) => {
      const t = e.composedPath()[0];
      window.__taps.push([type, Math.round(performance.now()), Math.round(e.clientX), Math.round(e.clientY), `${t.localName}.${t.className}`]);
      if (window.__taps.length > 12) window.__taps.shift();
    }, true);
  });
  await openMaticMap(page);
  await selectMapView(page, "2D photo");
  await fitMap(page);
  const before = await probe(page);
  await tapMap(page, 3.4, 1.1);
  const after = await probe(page);
  const stain = page.getByRole("button", { name: "Clean a stain", exact: true });
  const opened = await expect(stain).toBeVisible({ timeout: 12_000 }).then(() => true, () => false);
  const moved = Math.hypot(before.at.x - after.at.x, before.at.y - after.at.y);
  if (opened && moved < 3) return;
  console.log("[tap]", JSON.stringify({ opened, moved, before, after, later: await probe(page) }));
  if (!opened) {
    console.log("[tap-text]", (await page.getByRole("complementary", { name: "Cleaning panel" }).innerText().catch(() => "")).slice(0, 400).replaceAll("\n", " | "));
    await tapMap(page, 3.4, 1.1);
    console.log("[tap-again]", await expect(stain).toBeVisible({ timeout: 12_000 }).then(() => true, () => false));
  }
  expect(opened).toBe(true);
});
