// Zoom / reflow audit: 320 CSS px stands in for 400% zoom (WCAG 1.4.10: 320x256).
// Reports horizontal page scroll, inner horizontal scrollers, clipped (ellipsized /
// overflow:hidden) text, and dialog fit.   usage: node tests/browser/ux-audit-tools/reflow.mjs
import { errors } from "@playwright/test";
import { launch, openScenario, inject } from "./common.mjs";

const VIEWPORTS = [[320, 844], [320, 256], [640, 400], [720, 450]];
const SCENARIOS = ["ready", "rooms", "draw", "plan-saved-intelligent", "plan-cadence-shared", "plan-schedule-available", "plan-schedule-joining", "plan-schedule-conflict", "history", "robot", "multi-robot", "plans", "area-review-new", "full-map", "problem", "draw-points", "draw-redraw", "area-review-saved", "area-review-stale", "history-floors", "full-map-cleaning"];
const DIALOGS = [["confirmResetCadence", "plan-cadence-shared", ["Cancel", "Reset"]],
  ["discardDraft", "plan-dirty", ["Keep editing", "Save", "Discard"]],
  ["confirmDeletePlan", "plan-saved-intelligent", ["Cancel", "Delete"]]];

const { browser, context } = await launch();
const page = await context.newPage();

const measure = () => page.evaluate(() => {
  const a = window.__uxAudit;
  const doc = document.scrollingElement;
  const clipped = [];
  const hscroll = [];
  for (const e of a.all()) {
    const cs = getComputedStyle(e);
    if (cs.display === "none") continue;
    const r = e.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (e.scrollWidth > e.clientWidth + 1 && /(auto|scroll)/.test(cs.overflowX) && e.clientWidth > 0) {
      hscroll.push(a.hostPath(e) + ` scrollW=${e.scrollWidth} clientW=${e.clientWidth}`);
    }
    const hasText = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 0);
    if (hasText && e.scrollWidth > e.clientWidth + 1 && /(hidden|clip)/.test(cs.overflowX)) {
      clipped.push(`${e.localName}.${[...e.classList].slice(0, 2).join(".")} "${e.textContent.trim().replace(/\s+/g, " ").slice(0, 40)}" ${e.clientWidth}/${e.scrollWidth}px`);
    }
  }
  const body = a.shell().shadowRoot.querySelector(".sheet-body, .workflow-body");
  return {
    pageHScroll: doc.scrollWidth - doc.clientWidth, pageVScroll: doc.scrollHeight - doc.clientHeight,
    sheetBodyHScroll: body ? body.scrollWidth - body.clientWidth : null,
    hscroll: hscroll.slice(0, 6), clipped: [...new Set(clipped)].slice(0, 12),
  };
});

console.log("== Page / scroller overflow and clipped text");
for (const [w, h] of VIEWPORTS) {
  for (const scenario of SCENARIOS) {
    await openScenario(page, scenario, { width: w, height: h });
    await inject(page);
    await page.evaluate(async () => {
      for (const d of window.__uxAudit.all().filter((e) => e.localName === "details")) d.open = true;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
    const m = await measure();
    // A short landscape sheet intentionally keeps the draw tools on one scrollable row.
    const toolbar = h < 480 && m.hscroll.length === 1 && m.hscroll[0].includes(".sheet-tools > div.draw-tools.");
    const flag = m.pageHScroll > 0 || (m.sheetBodyHScroll ?? 0) > 0 || (m.hscroll.length && !toolbar) ? "FAIL" : toolbar ? "TOOL" : "ok  ";
    if (flag === "FAIL") process.exitCode = 1;
    console.log(`${flag} ${w}x${h} ${scenario.padEnd(24)} pageH=${m.pageHScroll} pageV=${m.pageVScroll} bodyH=${m.sheetBodyHScroll} hscrollers=${m.hscroll.length} clipped=${m.clipped.length}${m.clipped.length ? " :: " + m.clipped.slice(0, 3).join(" | ") : ""}`);
  }
}

console.log("\n== Dialog fit (rect vs viewport; is it reachable?)");
for (const [w, h] of [[320, 844], [320, 256], [844, 390]]) {
  for (const [dialog, base, required] of DIALOGS) {
    await openScenario(page, base, {
      width: w, height: h,
      patch: { dialog, ...(dialog === "confirmResetCadence" ? { cadenceResetRequest: { planId: "daily", roomId: "room-a", mode: "mop" } } : {}) },
    });
    await inject(page);
    // A dialog may load after its workflow. Report a missing dialog without
    // losing the remaining viewport checks or masking browser errors.
    try {
      await page.locator("dialog:modal").waitFor({ state: "visible", timeout: 5000 });
    } catch (error) {
      if (!(error instanceof errors.TimeoutError)) throw error;
    }
    const d = await page.evaluate(async (expected) => {
      const a = window.__uxAudit;
      const dlg = a.all().find((e) => e.matches("dialog:modal") && a.visible(e));
      if (!dlg) return null;
      const r = dlg.getBoundingClientRect();
      const buttons = [...dlg.querySelectorAll("button")];
      const btns = expected.filter((label) => !buttons.some((button) => button.textContent.trim() === label));
      for (const button of buttons) {
        if (!button.getClientRects().length || getComputedStyle(button).visibility !== "visible") {
          btns.push(button.textContent.trim());
          continue;
        }
        // Scroll only containers a person can scroll. scrollIntoView also
        // moves overflow:hidden ancestors, masking inaccessible actions.
        for (let parent = button.parentElement; parent; parent = parent.parentElement) {
          const style = getComputedStyle(parent);
          const box = parent.getBoundingClientRect();
          const rect = button.getBoundingClientRect();
          if (/auto|scroll/.test(style.overflowY)) parent.scrollTop += rect.top - box.top + (rect.height - box.height) / 2;
          if (/auto|scroll/.test(style.overflowX)) parent.scrollLeft += rect.left - box.left + (rect.width - box.width) / 2;
          if (parent === dlg) break;
        }
        const visible = await new Promise((resolve) => {
          const observer = new IntersectionObserver(([entry]) => {
            observer.disconnect();
            resolve(entry.intersectionRatio >= 0.99);
          });
          observer.observe(button);
        });
        const rect = button.getBoundingClientRect();
        const hit = button.getRootNode().elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        if (!visible || !button.contains(hit)) btns.push(button.getAttribute("aria-label") || button.textContent.trim().slice(0, 32));
      }
      const backdrop = dlg.parentElement;
      const cs = getComputedStyle(dlg), bs = getComputedStyle(backdrop);
      return { left: r.left, right: r.right, vw: innerWidth, top: r.top, bottom: r.bottom, h: Math.round(r.height), w: Math.round(r.width), vh: innerHeight, overflowY: cs.overflowY, maxH: cs.maxBlockSize, backdropOverflow: bs.overflowY, btns };
    }, required);
    if (!d) {
      console.log(`FAIL ${w}x${h} ${dialog}: not found`);
      process.exitCode = 1;
      continue;
    }
    const outside = d.btns.length > 0 || d.left < 0 || d.right > d.vw || d.top < 0 || d.bottom > d.vh;
    if (outside) process.exitCode = 1;
    console.log(`${outside ? "FAIL" : "ok  "} ${w}x${h} ${dialog.padEnd(20)} dialog ${d.w}x${d.h} x=${d.left}..${d.right} of vw ${d.vw} y=${d.top}..${d.bottom} of vh ${d.vh} overflowY=${d.overflowY} maxBlock=${d.maxH} backdropOverflow=${d.backdropOverflow} unreachableButtons=${JSON.stringify(d.btns)}`);
  }
}
await browser.close();
