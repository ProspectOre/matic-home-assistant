// MS-AXE-02. A short panel scrolls as a whole. When the top and body
// scroll independently, only regions without tabbable controls need a stop.
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { loadGallery, settleWorkspace } from "./map_studio_v4_gallery.mjs";

test.describe("Panel scrolling", () => {
  const LONG_TITLE = "Plans for every room, custom area and floor of this home, ".repeat(3).trim();
  const openScroller = async (page, scenario, width, height, longTitle = null, longEmptyDescription = null) => {
    const gallery = await loadGallery(page, { scenario, narrow: true, viewport: { width, height } });
    if (longTitle || longEmptyDescription) await gallery.evaluate((element, values) => {
      element.localize = (key) => key.endsWith(".v4_space_plans") ? values.title
        : key.endsWith(".v4_no_rooms_plans") ? values.emptyDescription : key;
    }, { title: longTitle, emptyDescription: longEmptyDescription });
    await settleWorkspace(gallery);
    await gallery.locator(".stage").evaluate((stage) => {
      Object.assign(stage.style, { blockSize: "100dvh", minBlockSize: "0", maxInlineSize: "none" });
    });
    await settleWorkspace(gallery);
    const heading = gallery.getByRole("heading", { level: 2 }).first();
    const title = (await heading.textContent()).trim();
    return { gallery, heading, body: gallery.getByRole("region", { name: title, exact: true }).last() };
  };
  const scrollerState = (element, top) => element.evaluate((node, pinned) => {
    const target = pinned ? node.closest(".panel-top") : node;
    const tabbable = "a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])";
    // Workflow bodies can contain another custom element (for example the
    // plan picker). Inspect the whole composed subtree, not just one host.
    const containsTabbable = (root) => Boolean(root.querySelector(tabbable))
      || [...root.querySelectorAll("*")].some((child) => child.shadowRoot && containsTabbable(child.shadowRoot));
    return {
      overflows: target.scrollHeight > target.clientHeight,
      focusableChild: containsTabbable(target),
      tabindex: target.getAttribute("tabindex"),
      role: target.getAttribute("role"),
      named: target.getAttribute("aria-labelledby") === "workspace-title",
    };
  }, top);

  test("the short panel scrolls from the keyboard without extra tab stops @mobile", async ({ page }) => {
    const longCopy = "This floor has no rooms yet. Name rooms in the Matic app to see them here. ".repeat(12);
    const { gallery, body } = await openScroller(page, "rooms-empty", 360, 480, null, longCopy);
    const panel = gallery.getByRole("complementary", { name: "Cleaning panel" });
    await expect.poll(() => scrollerState(body, false)).toMatchObject({ overflows: false, focusableChild: false, tabindex: null });
    await expect.poll(() => panel.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
    const expand = panel.getByRole("button", { name: "Expand panel", exact: true });
    await expand.focus();
    await expect(expand).toBeFocused();
    await page.keyboard.press("End");
    await expect.poll(() => panel.evaluate(element =>
      element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThanOrEqual(1);
    await page.keyboard.press("Home");
    await expect.poll(() => panel.evaluate(element => element.scrollTop)).toBe(0);
  });

  test("a scroller is a tab stop only while it overflows without a focusable child @mobile", async ({ page }) => {
    const scroller = async (scenario, width, height, which) => {
      const { heading, body } = await openScroller(page, scenario, width, height);
      return scrollerState(which === "body" ? body : heading, which === "top");
    };
    // A long localized empty description makes the text-only body overflow
    // without adding controls that would already make it keyboard reachable.
    const longEmptyDescription = "This floor has no rooms yet. Name rooms in the Matic app to see them here. "
      .repeat(8);
    const empty = await openScroller(page, "rooms-empty", 360, 512, null, longEmptyDescription);
    expect(await scrollerState(empty.body, false), "rooms-empty body with long localized copy").toEqual({ overflows: true, focusableChild: false, tabindex: "0", role: "region", named: true });
    expect(await scroller("plans", 360, 512, "body"), "plans body on a small phone").toEqual({ overflows: true, focusableChild: true, tabindex: null, role: "region", named: true });
    const { heading } = await openScroller(page, "plans", 360, 512, LONG_TITLE);
    expect(await scrollerState(heading, true), "a long root title on a small phone").toEqual({ overflows: true, focusableChild: false, tabindex: "0", role: "group", named: true });
    expect(await scroller("ready", 360, 512, "top"), "ready pinned top on a small phone").toEqual({ overflows: false, focusableChild: false, tabindex: null, role: null, named: false });
  });

  test("a focused tab-stop scroller shows a 2 px ring inset 2 px and stays a tab stop until it loses focus @mobile", async ({ page }) => {
    const longEmptyDescription = "This floor has no rooms yet. Name rooms in the Matic app to see them here. "
      .repeat(8);
    const { gallery, body } = await openScroller(page, "rooms-empty", 360, 512, null, longEmptyDescription);
    await expect(body).toHaveAttribute("tabindex", "0");
    await body.focus();
    expect(await body.evaluate((element) => {
      const style = getComputedStyle(element);
      return [style.outlineStyle, style.outlineWidth, style.outlineOffset, style.outlineColor];
    })).toEqual(["solid", "2px", "-2px", "rgb(6, 120, 206)"]);
    // A taller phone keeps the narrow layout (and so this body) but stops it
    // overflowing.
    await page.setViewportSize({ width: 390, height: 844 });
    await settleWorkspace(gallery);
    await expect.poll(() => scrollerState(body, false), "no longer overflowing, but focused").toMatchObject({ overflows: false, tabindex: "0" });
    await gallery.getByRole("heading", { level: 2 }).first().focus();
    await expect.poll(() => scrollerState(body, false), "after blur").toMatchObject({ overflows: false, tabindex: null });
  });

  // The pinned top is re-checked when its content changes: a notice brings a
  // Close button, so it stops being a tab stop until the notice goes.
  test("the pinned top is a tab stop only while no notice gives it a control @mobile", async ({ page }) => {
    const { gallery, heading } = await openScroller(page, "plans", 360, 512, LONG_TITLE);
    const notice = (value) => gallery.locator("matic-map-shell-v4").evaluate((shell, next) => shell.dispatchEvent(new CustomEvent("matic-workspace-intent", {
      detail: { type: "set-notice", notice: next }, bubbles: true, composed: true,
    })), value);
    await expect.poll(() => scrollerState(heading, true)).toMatchObject({ focusableChild: false, tabindex: "0", role: "group", named: true });
    const { violations } = await new AxeBuilder({ page }).withRules(["landmark-unique", "aria-allowed-role"]).analyze();
    expect(violations, "the body stays the only region named by the h2").toEqual([]);
    await notice({ tone: "warning", key: "v4_notice_sample", fallback: "Sample notice text" });
    await expect(gallery.locator("[data-notice-slot]")).toBeVisible();
    await expect.poll(() => scrollerState(heading, true), "with a notice").toMatchObject({ focusableChild: true, tabindex: null, role: null, named: false });
    await notice(null);
    await expect.poll(() => scrollerState(heading, true), "after the notice").toMatchObject({ focusableChild: false, tabindex: "0", role: "group", named: true });
  });
});
